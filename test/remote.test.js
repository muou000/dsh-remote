import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createRemoteClient } from '../lib/remote.js'

const exec = promisify(execFile)
const binding = { mode: 'remote', host: 'test-host', remoteRoot: '/' }

function fake(script, inspect = () => {}) {
  return createRemoteClient((file, args, options) => {
    inspect(file, args, options)
    return spawn(process.execPath, ['--input-type=module', '-e', script], options)
  })
}

test('frames path as data, pins SSH target, and returns a decoded object', async () => {
  const target = "sub/' $(whoami) 🐈"
  const client = fake(`
    const parts = []; for await (const part of process.stdin) parts.push(part);
    const raw = Buffer.concat(parts).toString();
    console.log(raw.trimEnd().split('\\n').at(-1));`, (file, args, options) => {
    assert.equal(file, 'ssh')
    assert.equal(options.shell, false)
    assert.notEqual(options.cwd, process.cwd())
    assert.deepEqual(args.slice(-3, -1), ['--', 'test-host'])
    assert(args.includes('StrictHostKeyChecking=yes'))
    assert(args.includes('BatchMode=yes'))
    assert(!args.join(' ').includes(target))
  })
  assert.deepEqual(await client.operateRemote(binding, { action: 'read', path: target }), {
    action: 'read', path: target, binding: { mode: 'remote', remoteRoot: '/' },
  })
})

test('rejects invalid scopes, service overrides, commands, bounds and publication in remote mode locally', async () => {
  let spawns = 0
  const client = createRemoteClient(() => { spawns++; throw new Error('unexpected spawn') })
  const scoped = { ...binding, remoteRoot: '/app' }
  for (const operation of [
    { action: 'list', path: '../app2' }, { action: 'read', path: '/app2/sibling' },
    { action: 'read' }, { action: 'logs' }, { action: 'restart' },
    { action: 'command', command: 'true' }, { action: 'list', lines: 201 }, { action: 'list', lines: 0 },
  ]) await assert.rejects(client.operateRemote(scoped, operation))
  await assert.rejects(client.operateRemote({ ...scoped, service: 'api' }, { action: 'logs', service: 'other' }))
  await assert.rejects(client.publishRemote(binding, {}), /deployment binding/)
  await assert.rejects(client.inspectRemote({ ...binding, host: '-x' }))
  await assert.rejects(client.inspectRemote(binding, { signal: AbortSignal.abort() }))
  assert.equal(spawns, 0)
})

test('rejects failed exits, excessive output, malformed responses and cancellation', async () => {
  const run = script => fake(script).inspectRemote(binding)
  await assert.rejects(run("process.stdin.resume(); console.error('denied'); process.exitCode = 7"), /failed \(7\): denied/)
  await assert.rejects(run("process.stdin.resume(); process.exitCode = 127"), /Python 3\.8\+/)
  const missing = createRemoteClient((_file, _argv, options) => spawn('dsh-ssh-test-no-such-executable-x9', [], options))
  await assert.rejects(missing.inspectRemote(binding), /OpenSSH Client/)
  await assert.rejects(run("process.stdin.resume(); console.log('x'.repeat(530000))"), /output exceeded/)
  await assert.rejects(run("process.stdin.resume(); console.log('null')"), /Invalid remote response/)
  await assert.rejects(run("process.stdin.resume(); console.log('invalid json')"), SyntaxError)
  await assert.rejects(fake('process.stdin.resume(); setInterval(() => {}, 60000)').inspectRemote(binding, { signal: AbortSignal.timeout(100) }), { name: 'TimeoutError' })
})

// Linux CI runs this by default. DSH_SSH_TEST_WSL selects an explicit local
// WSL distro on Windows. No SSH server, credentials or real service required.
const wsl = process.platform === 'win32' && process.env.DSH_SSH_TEST_WSL
const linux = process.platform === 'linux' || wsl
function linuxCommand(program, args) {
  return wsl ? ['wsl.exe', ['-d', wsl, '--exec', program, ...args]] : [program, args]
}
function python(code, ...args) {
  return exec(...linuxCommand('python3', ['-I', '-B', '-c', code, ...args]), { windowsHide: true })
}

test('Linux worker publishes atomically, preserves old release on errors, confines file and service operations', { skip: !linux }, async t => {
  const remoteTmp = (await python("import tempfile; print(tempfile.mkdtemp(prefix='dsh-ssh-test-'))")).stdout.trim()
  assert.match(remoteTmp, /^\/[^\n]*\/dsh-ssh-test-[\w-]+$/)
  t.after(() => python('import shutil,sys;shutil.rmtree(sys.argv[1])', remoteTmp))
  const localTmp = await mkdtemp(join(tmpdir(), 'dsh-ssh-test-'))
  t.after(() => rm(localTmp, { recursive: true, force: true }))
  await python(`
import os,sys
p = sys.argv[1]
for tool in ('systemctl','journalctl'):
    path = p + '/' + tool
    with open(path,'w') as f:
        f.write("#!/usr/bin/python3\\nimport sys,json,os\\n")
        f.write("with open(os.path.join(os.path.dirname(__file__),'calls'),'a') as out: print(json.dumps(sys.argv[1:]),file=out)\\n")
        f.write("print('ActiveState=active' if 'show' in sys.argv else 'ok')\\n")
    os.chmod(path,0o700)
`, remoteTmp)
  const client = createRemoteClient((_file, argv, options) => spawn(...linuxCommand('env', [`PATH=${remoteTmp}:/usr/bin:/bin`, 'sh', '-c', argv.at(-1)]), options))
  const deploy = { mode: 'deploy', host: 'test-host', remoteRoot: remoteTmp + "/service '🐈", source: 'dist' }
  const scoped = { ...binding, remoteRoot: deploy.remoteRoot }
  const archive = join(localTmp, 'archive.tar'), source = join(localTmp, 'dist')
  await mkdir(source)
  await writeFile(join(source, 'entry.txt'), 'first\nsecond\n')
  await writeFile(join(source, 'large.txt'), 'a'.repeat(40000))
  await writeFile(join(source, 'binary'), Buffer.from([0, 1]))
  const pack = () => exec('tar', ['-cf', archive, '-C', source, '.'])
  await pack()
  assert.equal((await client.inspectRemote(deploy)).exists, false)
  const first = await client.publishRemote(deploy, { path: archive })
  assert.equal(first.previous, null)
  assert.match(first.current, /^releases\/[a-f0-9]{32}$/)
  assert.deepEqual(await client.operateRemote(scoped, { action: 'read', path: 'current/entry.txt', lines: 1 }), {
    path: 'current/entry.txt', text: 'first\n', truncated: true,
  })
  const listing = await client.operateRemote(scoped, { action: 'list', path: 'current', lines: 1 })
  assert.equal(listing.entries.length, 1)
  assert.equal(listing.truncated, true)
  const large = await client.operateRemote(scoped, { action: 'read', path: 'current/large.txt' })
  assert.equal(large.text.length, 32768)
  assert(large.truncated)
  await assert.rejects(client.operateRemote(scoped, { action: 'read', path: 'current/binary' }), /binary/)
  await python("import os,sys;os.symlink(sys.argv[1],sys.argv[2]+'/outside')", remoteTmp, deploy.remoteRoot)
  await assert.rejects(client.operateRemote(scoped, { action: 'list', path: 'outside' }), /outside binding root/)
  await assert.rejects(client.operateRemote(scoped, { action: 'read', path: 'outside/calls' }), /outside binding root/)
  await assert.rejects(client.publishRemote(deploy, { path: archive, archiveSha256: '0'.repeat(64) }), /digest mismatch/)
  await writeFile(archive, 'broken tar')
  await assert.rejects(client.publishRemote(deploy, { path: archive }), /failed/)
  for (const [name, kind, expected] of [['../escape', 'file', /unsafe archive path/], ['pointer', 'link', /special file/]]) {
    const encoded = await python(`
import base64,io,sys,tarfile
buf = io.BytesIO()
with tarfile.open(fileobj=buf,mode='w') as archive:
    entry = tarfile.TarInfo(sys.argv[1])
    if sys.argv[2] == 'link':
        entry.type, entry.linkname = tarfile.SYMTYPE, '/'
    archive.addfile(entry)
print(base64.b64encode(buf.getvalue()).decode())`, name, kind)
    await writeFile(archive, Buffer.from(encoded.stdout.trim(), 'base64'))
    await assert.rejects(client.publishRemote(deploy, { path: archive }), expected)
  }
  assert.equal((await client.inspectRemote(deploy)).current, first.current)
  await writeFile(join(source, 'entry.txt'), 'updated')
  await pack()
  const second = await client.publishRemote(deploy, { path: archive })
  assert.equal(second.previous, first.current)
  assert.notEqual(first.current, second.current)
  assert.equal((await client.operateRemote(scoped, { action: 'read', path: 'current/entry.txt' })).text, 'updated')
  assert.equal((await client.operateRemote(scoped, { action: 'read', path: first.current + '/entry.txt' })).text, 'first\nsecond\n')
  await assert.rejects(client.publishRemote({ ...deploy, remoteRoot: remoteTmp }, { path: archive }), /nonempty unmanaged/)
  const serviceBinding = { ...scoped, service: 'app' }
  const status = await client.inspectRemote(serviceBinding)
  assert.equal(status.service.ActiveState, 'active')
  assert(status.hostname && status.disk.totalBytes > 0 && status.uptimeSeconds >= 0)
  assert.equal((await client.operateRemote(serviceBinding, { action: 'logs', lines: 3 })).text, 'ok\n')
  assert.equal((await client.operateRemote(serviceBinding, { action: 'restart' })).restarted, true)
  const calls = (await python("import pathlib,sys;print(pathlib.Path(sys.argv[1],'calls').read_text(),end='')", remoteTmp)).stdout.trim().split(/\r?\n/).map(JSON.parse)
  assert.deepEqual(calls.map(args => [args[0], args.at(-1)]), [['--user', 'app.service'], ['--user', '--lines=3'], ['--user', 'app.service']])
  assert(calls[1].includes('--user-unit=app.service'))
  assert(calls[2].includes('restart'))
  await python("import pathlib,sys;pathlib.Path(sys.argv[1], 'systemctl').write_text('#!/bin/sh\\necho no-user-bus >&2\\nexit 1\\n')", remoteTmp)
  const degraded = await client.inspectRemote(serviceBinding)
  assert.match(degraded.service.error, /no-user-bus/)
  assert.equal(degraded.current, second.current)
  assert.equal(degraded.loadAverage.length, 3)
  assert(degraded.memoryAvailableBytes > 0)
  await assert.rejects(client.operateRemote(serviceBinding, { action: 'restart' }), /no-user-bus/)
  const root = await client.operateRemote(binding, { action: 'list', lines: 1 })
  assert.equal(root.entries.length, 1)
})
