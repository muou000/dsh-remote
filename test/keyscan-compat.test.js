import assert from 'node:assert/strict'
import { access, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { createHostScanner } from '../lib/host-trust.js'

const target = { host: 'example.test', port: 2222, address: '[example.test]:2222' }
const kex = 'kex_gen_client: unsupported KEX method sntrup761x25519-sha512@openssh.com'
// OpenSSH binary representation of an Ed25519 public key (algorithm + 32-byte field).
const key = Buffer.concat([Buffer.from('\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20', 'binary'), Buffer.alloc(32, 1)]).toString('base64')
const keyLine = `${target.address} ssh-ed25519 ${key}\n`
const exit = (code, stderr, extra) => Object.assign(new Error(stderr), { code, stderr, ...extra })
const captureArg = args => args.find(value => value.startsWith('KnownHostsCommand='))
const captureSyntax = /^KnownHostsCommand="([^"]+)" "([^"]+)" "([^"]+)" %I %t %K$/

for (const firstFailure of ['exit with diagnostic', 'successful exit with banner and diagnostic', 'missing keyscan']) {
  test(`Win32 captures a candidate under strict verification after ${firstFailure}`, async () => {
    const calls = []
    let keyFile
    const run = async (command, args, options) => {
      calls.push({ command, args, options })
      if (command === 'ssh-keyscan') {
        if (firstFailure === 'missing keyscan') throw exit('ENOENT', 'ssh-keyscan missing')
        if (firstFailure === 'exit with diagnostic') throw exit(1, kex)
        return { stdout: '# example.test:2222 SSH-2.0-OpenSSH\r\n', stderr: kex }
      }
      keyFile = captureSyntax.exec(captureArg(args))?.[3]
      if (keyFile) await writeFile(keyFile, `ssh-ed25519 ${key}`, { flag: 'wx' })
      throw exit(255, 'Host key verification failed.')
    }
    const scan = createHostScanner({ platform: 'win32', run })
    const pinned = firstFailure === 'exit with diagnostic'
    const output = await scan(target, pinned ? { algorithm: 'ssh-ed25519' } : {})
    assert.deepEqual(calls.map(call => call.command), ['ssh-keyscan', 'ssh'])
    const { args, options } = calls[1]
    const [, runtime, helper] = captureSyntax.exec(captureArg(args))
    assert.equal(runtime, process.execPath.replaceAll('\\', '/').replaceAll('%', '%%'))
    assert.match(helper, /probe-host-key\.cjs$/)
    for (const flag of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'PreferredAuthentications=none', 'IdentityAgent=none', 'UserKnownHostsFile=none', 'GlobalKnownHostsFile=none']) assert.ok(args.includes(flag), flag)
    assert.ok(args.includes('-nNT'))
    assert.deepEqual(args.slice(-4), ['-p', '2222', '--', target.host])
    const algorithms = args.find(value => value.startsWith('HostKeyAlgorithms='))
    if (pinned) assert.equal(algorithms, 'HostKeyAlgorithms=ssh-ed25519')
    else assert.match(algorithms, /^HostKeyAlgorithms=ssh-ed25519,/)
    assert.equal(options.shell, false)
    assert.equal(options.env.SSH_ASKPASS_REQUIRE, 'never')
    assert.equal(output, keyLine)
    await assert.rejects(access(keyFile), { code: 'ENOENT' })
  })
}

test('ordinary network errors, timeouts and non-Windows KEX errors propagate after a single attempt', async () => {
  for (const [platform, failure] of [['win32', exit(1, 'Connection refused')], ['win32', exit(1, kex, { killed: true })], ['linux', exit(1, kex)]]) {
    const calls = []
    const scan = createHostScanner({ platform, run: async cmd => { calls.push(cmd); throw failure } })
    await assert.rejects(scan(target), { code: 'scan-failed' })
    assert.deepEqual(calls, ['ssh-keyscan'])
  }
})

test('successful primary scan returns its candidate even with unrelated KEX diagnostics', async () => {
  const calls = []
  const scan = createHostScanner({ platform: 'win32', run: async cmd => { calls.push(cmd); return { stdout: keyLine, stderr: kex } } })
  assert.equal(await scan(target), keyLine)
  assert.deepEqual(calls, ['ssh-keyscan'])
})

test('fallback rejects missing captures, unexpected success and killed probes', async () => {
  for (const mode of ['missing key', 'unexpected success', 'killed']) {
    let file
    const scan = createHostScanner({ platform: 'win32', run: async (cmd, args) => {
      if (cmd === 'ssh-keyscan') throw exit(1, kex)
      file = captureSyntax.exec(captureArg(args))[3]
      if (mode !== 'missing key') await writeFile(file, `ssh-ed25519 ${key}`)
      if (mode === 'unexpected success') return { stdout: '', stderr: '' }
      throw exit(255, 'Host key verification failed.', { killed: mode === 'killed' })
    } })
    await assert.rejects(scan(target), { code: 'incompatible-keyscan' })
    await assert.rejects(access(file), { code: 'ENOENT' })
  }
})

test('cancellation during fallback discards even a captured key', async () => {
  const controller = new AbortController()
  let file
  const scan = createHostScanner({ platform: 'win32', run: async (cmd, args, { signal }) => {
    if (cmd === 'ssh-keyscan') throw exit(1, kex)
    file = captureSyntax.exec(captureArg(args))[3]
    await writeFile(file, `ssh-ed25519 ${key}`)
    assert.equal(signal, controller.signal)
    controller.abort()
    throw exit(255, 'Host key verification failed.')
  } })
  await assert.rejects(scan(target, { signal: controller.signal }), { name: 'AbortError' })
  await assert.rejects(access(file), { code: 'ENOENT' })
})
