// Run with: node scripts/smoke-loopback.mjs <directory containing node_modules/ssh2> [WSL distro]
// The dependency is test-only. See docs/testing.md for setup.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { registerSsh } from '../index.js'
import { bindRemoteAnchor, bindWorkspace } from '../lib/binding.js'
import { createRemoteClient } from '../lib/remote.js'

const [dependencies, distro] = process.argv.slice(2)
if (!dependencies || (process.platform === 'win32' && !distro)) {
  throw new Error('Usage: node scripts/smoke-loopback.mjs <directory containing node_modules/ssh2> [WSL distro (required on Windows)]')
}
const { Server, utils } = createRequire(path.resolve(dependencies, 'package.json'))('ssh2')
const requireWindows = process.platform === 'win32'
const python = requireWindows ? 'wsl.exe' : 'python3'
const pythonArgs = requireWindows ? ['--distribution', distro, '--exec', 'python3'] : []
const execPython = (...args) => promisify(execFile)(python, [...pythonArgs, '-I', '-c', ...args], { timeout: 15000, windowsHide: true })
const worker = await readFile(new URL('../lib/remote.py', import.meta.url))
const workerHash = createHash('sha256').update(worker).digest('hex')
const local = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-loopback-'))
const privateKey = utils.generateKeyPairSync('ed25519')
const hostKey = utils.generateKeyPairSync('ed25519')
const publicKey = utils.parseKey(privateKey.public)
const clients = new Set()
const children = new Set()
const server = new Server({ hostKeys: [hostKey.private] }, connection => {
  clients.add(connection)
  connection.on('close', () => clients.delete(connection))
  connection.on('error', () => { /* client may reject the host key */ })
  connection.on('authentication', request => {
    const allowed = request.username === 'smoke' && request.method === 'publickey' &&
      request.key.data.equals(publicKey.getPublicSSH()) &&
      (!request.signature || publicKey.verify(request.blob, request.signature, request.hashAlgo) === true)
    if (allowed) request.accept()
    else request.reject(['publickey'])
  })
  connection.on('ready', () => connection.on('session', accept => {
    const session = accept()
    session.on('exec', (acceptExec, reject, info) => {
      const bootstrap = `exec python3 -I -B -c 'import sys;exec(compile(sys.stdin.buffer.read(${worker.length}),"<dsh-ssh>","exec"))'`
      if (info.command !== bootstrap) return reject()
      const channel = acceptExec()
      // The fixture runs only the packaged worker. The client still transports its
      // actual bytes, request header and release archive over the SSH channel.
      const verifiedBootstrap = `import hashlib,sys; s=sys.stdin.buffer.read(${worker.length}); assert hashlib.sha256(s).hexdigest() == '${workerHash}'; exec(compile(s,'<smoke-worker>','exec'))`
      const child = spawn(python, [...pythonArgs, '-I', '-B', '-c', verifiedBootstrap], { windowsHide: true })
      children.add(child)
      child.stdin.on('error', () => {})
      channel.pipe(child.stdin)
      child.stdout.pipe(channel, { end: false })
      child.stderr.pipe(channel.stderr, { end: false })
      child.on('error', error => channel.stderr.write(error.message))
      child.once('close', code => { children.delete(child); channel.exit(code ?? 1); channel.end() })
      channel.once('close', () => { if (child.exitCode === null) child.kill() })
    })
  }))
})

let remoteTemp
try {
  remoteTemp = (await execPython('import tempfile; print(tempfile.mkdtemp(dir="/tmp",prefix="dsh-ssh-loopback-"))')).stdout.trim()
  assert.match(remoteTemp, /^\/tmp\/dsh-ssh-loopback-[A-Za-z0-9_-]+$/)
  const port = await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
  const config = path.join(local, 'config')
  const known = path.join(local, 'known_hosts')
  const identity = path.join(local, 'client-key')
  // Forward slashes also work in OpenSSH configuration on Windows.
  const quoted = file => `"${file.replaceAll('\\', '/')}"`
  const alias = 'dsh-ssh-loopback'
  await writeFile(identity, privateKey.private, { mode: 0o600 })
  const hostRecord = key => `[127.0.0.1]:${port} ${key.trim()}\n`
  await writeFile(known, hostRecord(hostKey.public))
  await writeFile(config, `Host ${alias}\n HostName 127.0.0.1\n Port ${port}\n User smoke\n IdentitiesOnly yes\n IdentityAgent none\n IdentityFile ${quoted(identity)}\n UserKnownHostsFile ${quoted(known)}\n GlobalKnownHostsFile none\n`)
  const remote = createRemoteClient((cmd, args, opts) => spawn(cmd, ['-F', config, ...args], opts))
  const tools = new Map()
  registerSsh({ tools: { register: def => tools.set(def.name, def) }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } }, {
    inspect: remote.inspectRemote, operate: remote.operateRemote, publish: remote.publishRemote,
  })
  const call = (cwd, name, args = {}) => tools.get(name).execute(args, { agent: { session: { header: { cwd } } }, signal: AbortSignal.timeout(60_000) })
  process.env.DSH_SSH_DATA_DIR = path.join(local, 'store')
  const workspace = path.join(local, 'project')
  const build = path.join(workspace, 'dist')
  await mkdir(build, { recursive: true })
  const deployTarget = `${remoteTemp}/site`
  await bindWorkspace(workspace, { host: alias, mode: 'deploy', source: 'dist', remoteRoot: deployTarget })
  const anchor = await bindRemoteAnchor('ops', { host: alias, remoteRoot: deployTarget })
  assert.equal((await call(anchor, 'ssh_binding')).mode, 'remote')
  assert.equal((await call(workspace, 'ssh_status')).exists, false)
  let previous = null
  for (const content of ['first release\n', 'second release\n']) {
    await writeFile(path.join(build, 'index.txt'), content)
    const preview = await call(workspace, 'ssh_deploy', { action: 'preview' })
    assert.equal(preview.files, 1)
    const applied = await call(workspace, 'ssh_deploy', { action: 'apply', digest: preview.digest })
    assert.equal(applied.previous, previous)
    assert.notEqual(applied.current, previous)
    previous = applied.current
    const status = await call(anchor, 'ssh_status')
    assert.ok(status.hostname && status.disk.totalBytes > 0)
    assert.equal(status.current, applied.current)
    const listing = await call(anchor, 'ssh_ops', { action: 'list', path: 'current' })
    assert.ok(listing.entries.some(entry => entry.name === 'index.txt'))
    const read = await call(anchor, 'ssh_ops', { action: 'read', path: 'current/index.txt' })
    assert.equal(read.text, content)
  }
  await assert.rejects(call(anchor, 'ssh_deploy', { action: 'preview' }), /纯远程/)
  await writeFile(known, hostRecord(utils.generateKeyPairSync('ed25519').public))
  await assert.rejects(call(anchor, 'ssh_status'), /host key verification failed|remote host identification has changed/i)
  console.log('PASS: OpenSSH key authentication, two releases, current switch, disk status, remote folder listing and file read, remote-only scope, changed host key rejection.')
} finally {
  for (const client of clients) client.end()
  for (const child of children) child.kill()
  if (server.address()) await new Promise(resolve => server.close(resolve))
  if (remoteTemp && /^\/tmp\/dsh-ssh-loopback-[A-Za-z0-9_-]+$/.test(remoteTemp)) {
    await execPython('import shutil,sys; shutil.rmtree(sys.argv[1])', remoteTemp)
  }
  await rm(local, { recursive: true, force: true })
}
