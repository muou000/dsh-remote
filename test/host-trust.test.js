import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { validateBinding } from '../lib/binding.js'
import { createHostTrust, sshConnectionArgs } from '../lib/host-trust.js'
import { createRemoteClient } from '../lib/remote.js'

const target = { mode: 'remote', host: 'Example.test', remoteRoot: '/', connection: { port: 2222, user: 'svc' } }
const digest = blob => `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
function field(bytes) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  return Buffer.concat([length, bytes])
}
function keyBlob() {
  const { publicKey } = generateKeyPairSync('ed25519')
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
  return Buffer.concat([field(Buffer.from('ssh-ed25519')), field(pub)])
}
const first = keyBlob(), other = keyBlob()
function line({ address }, blob) { return `${address} ssh-ed25519 ${blob.toString('base64')}\n` }
function matches(code) { return error => error.code === code && Number.isInteger(error.statusCode) }

async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'dsh ssh pin test-'))
  const previous = process.env.DSH_SSH_DATA_DIR
  process.env.DSH_SSH_DATA_DIR = dir
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_SSH_DATA_DIR
    else process.env.DSH_SSH_DATA_DIR = previous
    await rm(dir, { recursive: true, force: true })
  })
  return dir
}

test('only the offered fingerprint for this challenge authorizes this exact host and port', async t => {
  const dir = await setup(t)
  let offered = first
  const trust = createHostTrust({ scan: endpoint => line(endpoint, offered) })
  const direct = validateBinding(target)
  assert.deepEqual(await sshConnectionArgs({ host: 'alias' }), [])
  assert.deepEqual(await trust.probeHost({ mode: 'remote', host: 'alias', remoteRoot: '/' }), { status: 'system', host: 'alias' })
  await assert.rejects(sshConnectionArgs(direct), matches('host-not-trusted'))
  const probe = await trust.probeHost(target)
  assert.equal(probe.status, 'needs-trust')
  assert.equal(probe.fingerprint, digest(first))
  assert.deepEqual([probe.host, probe.port, probe.algorithm], ['example.test', 2222, 'ssh-ed25519'])
  assert.deepEqual(await readdir(dir), [])
  offered = other
  await assert.rejects(trust.trustHost(target, probe), matches('host-key-changed'))
  await assert.rejects(trust.trustHost(target, probe), matches('probe-expired'))
  assert.deepEqual(await readdir(dir), [])
  offered = first
  for (const p of [{ ...target, host: 'new.test' }, { ...target, connection: { port: 22 } }, { ...target, connection: { port: 2222, user: 'other' } }]) {
    const challenge = await trust.probeHost(target)
    await assert.rejects(trust.trustHost(p, challenge), matches('probe-mismatch'))
  }
  const forged = { ...await trust.probeHost(target), fingerprint: digest(other) }
  await assert.rejects(trust.trustHost(target, forged), matches('probe-mismatch'))
  const accepted = await trust.trustHost(target, await trust.probeHost(target))
  assert.deepEqual(accepted, { status: 'trusted', host: 'example.test', port: 2222, algorithm: 'ssh-ed25519', fingerprint: digest(first) })
  assert.deepEqual(await trust.probeHost(target), accepted)
  const [pin] = await readdir(path.join(dir, 'known-hosts'))
  const filename = path.join(dir, 'known-hosts', pin)
  assert.equal(await readFile(filename, 'utf8'), line({ address: '[example.test]:2222' }, first))
  const keyfile = path.join(dir, 'ssh key')
  await writeFile(keyfile, 'fixture')
  const args = await sshConnectionArgs(validateBinding({ ...target, connection: { ...target.connection, identityFile: keyfile } }))
  const option = `UserKnownHostsFile="${process.platform === 'win32' ? filename.replaceAll('\\', '/') : filename}"`
  for (const value of ['none', '2222', 'svc', 'HostKeyAlgorithms=ssh-ed25519', 'GlobalKnownHostsFile=none', option, 'IdentitiesOnly=yes', keyfile]) assert(args.includes(value))
  assert.deepEqual(args.slice(-4), ['-o', 'IdentitiesOnly=yes', '-i', keyfile])
  await assert.rejects(sshConnectionArgs(validateBinding({ ...target, connection: {} })), matches('host-not-trusted'))
  offered = other
  await assert.rejects(trust.probeHost(target), matches('host-key-changed'))
  assert.equal(await readFile(filename, 'utf8'), line({ address: '[example.test]:2222' }, first))
  await writeFile(filename, 'corrupt pin\n')
  await assert.rejects(trust.probeHost(target), matches('invalid-pin'))
  await assert.rejects(sshConnectionArgs(direct), matches('invalid-pin'))
})

test('expired, fake and cancelled challenges never write a pin; untrusted operations fail before ssh', async t => {
  const dir = await setup(t)
  let time = 0
  const trust = createHostTrust({ now: () => time, scan: endpoint => line(endpoint, first) })
  const probe = await trust.probeHost(target)
  time += 5 * 60_000
  await assert.rejects(trust.trustHost(target, probe), matches('probe-expired'))
  await assert.rejects(trust.trustHost(target, { challenge: 'fake', fingerprint: digest(first) }), matches('probe-expired'))
  await assert.rejects(trust.trustHost(target, await trust.probeHost(target), { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const client = createRemoteClient(() => assert.fail('no network before authorization'))
  await assert.rejects(client.inspectRemote(target), matches('host-not-trusted'))
  assert.deepEqual(await readdir(dir), [])
})

test('ambiguous, malformed and wrong-address scan results are rejected', async t => {
  await setup(t)
  for (const output of [line({ address: 'other.test' }, first), '[example.test]:2222 ssh-rsa ' + first.toString('base64'), 'garbage']) {
    const trust = createHostTrust({ scan: () => output })
    await assert.rejects(trust.probeHost(target), matches('invalid-scan'))
  }
  const duplicate = createHostTrust({ scan: endpoint => line(endpoint, first) + line(endpoint, other) })
  await assert.rejects(duplicate.probeHost(target), matches('host-key-changed'))
})

test('pins one displayed algorithm, keeps a prior ECDSA pin and requires SHA-2 signatures for RSA', async t => {
  await setup(t)
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' })
  const algorithm = 'ecdsa-sha2-nistp256'
  const point = Buffer.concat([Buffer.of(4), Buffer.from(ec.x, 'base64url'), Buffer.from(ec.y, 'base64url')])
  const ecdsa = Buffer.concat([field(Buffer.from(algorithm)), field(Buffer.from('nistp256')), field(point)])
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' })
  const integer = input => { const bytes = Buffer.from(input, 'base64url'); return field(bytes[0] >= 128 ? Buffer.concat([Buffer.of(0), bytes]) : bytes) }
  const rsaBlob = Buffer.concat([field(Buffer.from('ssh-rsa')), integer(rsa.e), integer(rsa.n)])
  let additional = false
  const trust = createHostTrust({ scan: end => `${end.address} ${algorithm} ${ecdsa.toString('base64')}\n` + (additional ? line(end, first) : '') })
  const firstProbe = await trust.probeHost(target)
  assert.equal(firstProbe.fingerprint, digest(ecdsa))
  await trust.trustHost(target, firstProbe)
  additional = true
  const existingPin = await trust.probeHost(target)
  assert.deepEqual([existingPin.status, existingPin.fingerprint], ['trusted', digest(ecdsa)])
  const defaultPort = validateBinding({ ...target, connection: {} })
  const fresh = await trust.probeHost(defaultPort)
  assert.equal(fresh.fingerprint, digest(first))
  const rsaOnly = createHostTrust({ scan: end => `${end.address} ssh-rsa ${rsaBlob.toString('base64')}\n` })
  await rsaOnly.trustHost(defaultPort, await rsaOnly.probeHost(defaultPort))
  assert((await sshConnectionArgs(defaultPort)).includes('HostKeyAlgorithms=rsa-sha2-512,rsa-sha2-256'))
})

test('concurrent first confirmations for different keys cannot replace the winning pin', async t => {
  await setup(t)
  const clients = [first, other].map(blob => createHostTrust({ scan: endpoint => line(endpoint, blob) }))
  const probes = await Promise.all(clients.map(client => client.probeHost(target)))
  const confirmations = await Promise.allSettled(clients.map((client, i) => client.trustHost(target, probes[i])))
  assert.equal(confirmations.filter(item => item.status === 'fulfilled').length, 1)
  assert.equal(confirmations.find(item => item.status === 'rejected').reason.code, 'host-key-changed')
})
