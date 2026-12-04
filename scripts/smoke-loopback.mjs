// Run with: node scripts/smoke-loopback.mjs <directory containing node_modules/ssh2> [WSL distro]
// The dependency is test-only. See docs/testing.md for setup.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { registerSsh } from '../index.js'
import { registerWorkspaceUi } from '../lib/workspace-ui.js'
import { createSshClient } from '../client/ssh.js'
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
// This account rejects public-key logins. Generate its secret per run, including
// characters and whitespace that must reach the server exactly as entered.
const testPassword = ` test-$ %'\" 密 ${randomBytes(18).toString('hex')} `
let passwordLogins = 0
const clients = new Set()
const children = new Set()
const server = new Server({ hostKeys: [hostKey.private] }, connection => {
  clients.add(connection)
  connection.on('close', () => clients.delete(connection))
  connection.on('error', () => { /* client may reject the host key */ })
  connection.on('authentication', request => {
    if (request.username === 'password-smoke') {
      if (request.method === 'password' && request.password === testPassword) { passwordLogins++; request.accept() }
      else request.reject(['password'])
      return
    }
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
  // Drive the actual management form actions through their Fetch handlers. SSH
  // uses its own GUI-created pin, username, port and identity, with no SSH config.
  const routes = new Map(), entries = new Map(), owners = []
  const records = new Map()
  const credentials = {
    readRecord: async key => records.get(key),
    describeRecord: async key => ({ configured: records.has(key), writable: true }),
    async modifyRecord(key, mutate) {
      const value = await mutate(records.get(key))
      if (value !== undefined) records.set(key, value)
      return records.get(key)
    },
    deleteRecord: async key => { records.delete(key) },
  }
  const registry = {
    list: () => [...entries.values()], get: id => entries.get(id),
    async create(directory, title) {
      const existing = this.list().find(item => item.path === directory)
      if (existing) return existing
      const row = { id: String(entries.size + 1), title, path: directory }
      entries.set(row.id, row)
      return row
    },
  }
  registerWorkspaceUi({ workspaceRegistry: registry, credentials, effect: setup => owners.push(setup()),
    connection: { fetch: { register: route => routes.set(route.path, route) } } })
  const send = async (name, body, signal) => {
    const route = routes.get(`/api/dsh-ssh/manage/${name}`)
    const request = new Request(`http://localhost${route.path}`, { signal, method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }, body: body && JSON.stringify(body) })
    const response = await route.fetch(request)
    const result = await response.json()
    assert.ok(response.ok, JSON.stringify(result))
    return result
  }
  const sessionIds = []
  const form = createSshClient(() => ({})).createModel(send, async id => sessionIds.push(id))
  try {
    await form.load(); form.begin('remote')
    const settings = { name: 'gui-ops', host: '127.0.0.1', port: String(port), user: 'smoke', key: identity, root: deployTarget }
    for (const [key, value] of Object.entries(settings)) form.field(key, value)
    await form.submit('test')
    const expectedFingerprint = 'SHA256:' + createHash('sha256').update(utils.parseKey(hostKey.public).getPublicSSH()).digest('base64').replace(/=+$/, '')
    assert.equal(form.snapshot().pending?.probe.fingerprint, expectedFingerprint, JSON.stringify(form.snapshot().notice))
    await form.confirm()
    assert.equal(form.snapshot().result?.status.current, previous, JSON.stringify(form.snapshot().notice))
    await form.submit('save')
    const row = form.snapshot().result?.row
    assert.equal(row?.binding.connection.port, port, JSON.stringify(form.snapshot().notice))
    await form.open(row); assert.deepEqual(sessionIds, [row.id])
    assert.equal((await send('test', { binding: row.binding }, AbortSignal.timeout(60000))).status.current, previous)
    const agentBinding = await call(row.directory, 'ssh_binding')
    assert.equal(agentBinding.connection.user, 'smoke'); assert.equal(agentBinding.connection.identityFile, undefined)
    form.askRemove(row); await form.unbind()
    assert.equal((await call(row.directory, 'ssh_binding')).bound, false)

    const guiProject = path.join(local, 'gui-project')
    await mkdir(path.join(guiProject, 'dist'), { recursive: true })
    await writeFile(path.join(guiProject, 'dist', 'gui.txt'), 'published from the workspace form')
    const project = await registry.create(guiProject, 'GUI site')
    await form.load(); form.begin('local'); await form.choose(project.id)
    for (const [key, value] of Object.entries({ host: settings.host, user: settings.user, port: settings.port, key: identity, root: `${remoteTemp}/gui-site`, source: 'dist' })) form.field(key, value)
    await form.submit('save')
    assert.equal(form.snapshot().result?.row.id, project.id, JSON.stringify(form.snapshot().notice))
    // The direct connection here uses just the information from the visual form.
    const directTools = new Map()
    registerSsh({ credentials, tools: { register: def => directTools.set(def.name, def) }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } })
    const directCall = (name, args) => directTools.get(name).execute(args, { agent: { session: { header: { cwd: guiProject } } }, signal: AbortSignal.timeout(60_000) })
    const guiPlan = await directCall('ssh_deploy', { action: 'preview' })
    assert.ok((await directCall('ssh_deploy', { action: 'apply', digest: guiPlan.digest })).release)
    assert.equal((await directCall('ssh_ops', { action: 'read', path: 'current/gui.txt' })).text, 'published from the workspace form')

    // Test the password-only account. The same form is used for both workspace types.
    const passwordFields = { host: settings.host, port: settings.port, user: 'password-smoke', root: deployTarget, auth: 'password' }
    await form.load(); form.begin('remote')
    for (const [key, value] of Object.entries({ ...passwordFields, name: 'password-ops' })) form.field(key, value)
    form.password('wrong-test-password')
    await form.submit('test')
    assert.equal(form.snapshot().notice?.kind, 'error', 'a wrong password must fail')
    assert.equal(records.size, 0, 'testing does not persist credentials')
    form.password(testPassword)
    assert.ok(!JSON.stringify(form.snapshot()).includes(testPassword), 'password must stay out of snapshots')
    await form.submit('test')
    assert.equal(form.snapshot().result?.status.current, previous, JSON.stringify(form.snapshot().notice))
    assert.equal(records.size, 0)
    await form.submit('save')
    const opsRow = form.snapshot().result?.row
    assert.equal(opsRow?.binding.connection.auth, 'password', JSON.stringify(form.snapshot().notice))
    const opsCall = (name, args) => directTools.get(name).execute(args, { agent: { session: { header: { cwd: opsRow.directory } } }, signal: AbortSignal.timeout(60000) })
    assert.equal((await opsCall('ssh_status', {})).current, previous)
    assert.ok(!JSON.stringify(await opsCall('ssh_binding', {})).includes(testPassword))
    form.askRemove(opsRow); await form.unbind(); assert.equal(records.size, 0)

    const existing = form.snapshot().rows.find(row => row.id === project.id)
    form.begin('edit', existing)
    for (const [key, value] of Object.entries({ ...passwordFields, root: `${remoteTemp}/password-site` })) form.field(key, value)
    form.password(testPassword); await form.submit('save')
    const pwProject = form.snapshot().result?.row
    assert.equal(pwProject?.binding.connection.auth, 'password', JSON.stringify(form.snapshot().notice))
    const passwordPlan = await directCall('ssh_deploy', { action: 'preview' })
    assert.ok((await directCall('ssh_deploy', { action: 'apply', digest: passwordPlan.digest })).release)
    assert.equal((await directCall('ssh_ops', { action: 'read', path: 'current/gui.txt' })).text, 'published from the workspace form')
    assert.ok(passwordLogins >= 4, 'status, deployment and read each need a password login')
    form.askRemove(pwProject); await form.unbind(); assert.equal(records.size, 0)
  } finally { form.stop(); for (const stop of owners.reverse()) stop?.() }

  await writeFile(known, hostRecord(utils.generateKeyPairSync('ed25519').public))
  await assert.rejects(call(anchor, 'ssh_status'), /host key verification failed|remote host identification has changed/i)
  console.log('PASS: key and password-only SSH accounts, application credential save and cleanup, password-based Agent status/deploy/read, verified host keys and GUI workspace lifecycle.')
} finally {
  for (const client of clients) client.end()
  for (const child of children) child.kill()
  if (server.address()) await new Promise(resolve => server.close(resolve))
  if (remoteTemp && /^\/tmp\/dsh-ssh-loopback-[A-Za-z0-9_-]+$/.test(remoteTemp)) {
    await execPython('import shutil,sys; shutil.rmtree(sys.argv[1])', remoteTemp)
  }
  await rm(local, { recursive: true, force: true })
}
