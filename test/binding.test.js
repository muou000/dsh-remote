import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { bindRemoteAnchor, bindWorkspace, getBinding, unbindWorkspace, validateBinding } from '../lib/binding.js'

const deploy = { mode: 'deploy', host: 'production', remoteRoot: '/srv/app', source: 'dist' }
const remote = { mode: 'remote', host: 'production', remoteRoot: '/' }
const exec = promisify(execFile)
const cliFile = fileURLToPath(new URL('../bin/dsh-ssh.js', import.meta.url))

async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-binding-'))
  const prior = process.env.DSH_SSH_DATA_DIR
  const data = path.join(root, 'data')
  process.env.DSH_SSH_DATA_DIR = data
  t.after(async () => {
    if (prior === undefined) delete process.env.DSH_SSH_DATA_DIR
    else process.env.DSH_SSH_DATA_DIR = prior
    await rm(root, { recursive: true, force: true })
  })
  return { root, data, cli: (...args) => exec(process.execPath, [cliFile, ...args], { cwd: root }) }
}

test('explicit binding modes, normalized roots, sources and services', () => {
  assert.deepEqual(validateBinding({ ...deploy, source: '.\\out\\build/', remoteRoot: '/srv//app/./' }), {
    ...deploy, source: 'out/build', remoteRoot: '/srv/app',
  })
  assert.deepEqual(validateBinding({ ...remote, service: 'api@prod', remoteRoot: '//./' }), {
    ...remote, service: 'api@prod.service',
  })
  for (const mode of [undefined, 'both']) assert.throws(() => validateBinding({ ...deploy, mode }), /mode/)
  for (const source of [undefined, '.', './', '../private', '/etc', 'C:dist', './C:/dist', 'C:\\dist', '\\\\server\\build']) {
    assert.throws(() => validateBinding({ ...deploy, source }), /source/)
  }
  assert.throws(() => validateBinding({ ...remote, source: 'dist' }), /source/)
  for (const remoteRoot of ['/', '///', '/./', 'relative', '/a/../b', '/etc\nother', 'C:\\app']) {
    assert.throws(() => validateBinding({ ...deploy, remoteRoot }), /remoteRoot/)
  }
  for (const host of ['-p22', 'ssh://server', 'user@server', 'two words', 'server\n']) {
    assert.throws(() => validateBinding({ ...remote, host }), /host/)
  }
  assert.throws(() => validateBinding({ ...remote, service: '--all' }), /service/)
})

test('direct connection accepts one normalized endpoint and local key paths only', () => {
  const expected = { ...remote, host: 'test.example', connection: { port: 22 } }
  assert.deepEqual(validateBinding({ ...remote, host: 'Test.Example', connection: {} }), expected)
  assert.deepEqual(validateBinding({ ...remote, host: '[2001:0db8::1]', connection: {} }), { ...expected, host: '2001:db8::1' })
  assert.deepEqual(validateBinding({ ...remote, host: 'MyAlias' }), { ...remote, host: 'MyAlias' })
  assert.ok(path.isAbsolute(validateBinding({ ...remote, connection: { identityFile: '~/.ssh/test-key', user: 'build-user' } }).connection.identityFile))
  for (const host of ['-q', 'host1,host2', '172.18.0.0/16', 'user@host', 'h\nother', 'x;cmd', 'h $(date)', 'host:2222', '[::1]:2222', 'fe80::1%zone']) {
    assert.throws(() => validateBinding({ ...remote, host, connection: {} }), /host/)
  }
  for (const connection of [null, [], { port: 0 }, { port: 65536 }, { port: '22' }, { port: 2.1 }, { user: '-o' }, { user: 'name\n' },
    { identityFile: 'relative' }, { identityFile: 'secret\nkey' }, { identityFile: '~/.ssh/%h' }, { password: 'disallowed' }, { args: ['-o', 'TrustAll=yes'] }]) {
    assert.throws(() => validateBinding({ ...remote, connection }))
  }
})

test('password bindings store the login method and account only', () => {
  const binding = { ...remote, connection: { auth: 'password', user: 'deploy' } }
  assert.deepEqual(validateBinding(binding), { ...remote, connection: { port: 22, auth: 'password', user: 'deploy' } })
  for (const connection of [{ auth: 'password' }, { auth: 'password', user: 'deploy', identityFile: '~/.ssh/test' },
    { auth: 'password', user: 'deploy', password: 'fixture' }, { auth: 'unknown' }]) {
    assert.throws(() => validateBinding({ ...remote, connection }))
  }
})

test('CLI defers changes to a saved-password binding to the DSH owner UI', async t => {
  const { root, cli } = await setup(t)
  await bindWorkspace(root, { ...remote, connection: { auth: 'password', user: 'demo' } })
  await assert.rejects(cli('unbind', '--workspace', root), /SSH 工作区/)
  await assert.rejects(cli('bind', '--workspace', root, '--mode', 'remote', '--remote-root', '/', '--host', 'other', '--replace'), /SSH 工作区/)
  assert.equal((await getBinding(root)).connection.auth, 'password')
})

test('canonical workspace isolation and atomic publish with explicit replacement', async t => {
  const { root, data } = await setup(t)
  const first = path.join(root, 'first')
  const second = path.join(root, 'second')
  const alias = path.join(root, 'alias')
  await Promise.all([mkdir(first), mkdir(second)])
  await symlink(first, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(await getBinding(first), null)
  assert.deepEqual(await bindWorkspace(first, deploy), deploy)
  assert.deepEqual(await getBinding(alias), deploy)
  assert.equal(await getBinding(second), null)
  await assert.rejects(bindWorkspace(alias, remote), /--replace/)
  await bindWorkspace(alias, remote, { replace: true })
  assert.deepEqual(await getBinding(first), remote)
  const race = await Promise.allSettled([bindWorkspace(second, deploy), bindWorkspace(second, remote)])
  assert.equal(race.filter(r => r.status === 'fulfilled').length, 1)
  assert.match(race.find(r => r.status === 'rejected').reason.message, /--replace/)
  const files = await readdir(path.join(data, 'bindings'))
  assert.equal(files.length, 2)
  assert.ok(files.every(file => /^[0-9a-f]{64}\.json$/.test(file)))
  await unbindWorkspace(first)
  assert.equal(await getBinding(alias), null)
  assert.deepEqual(await getBinding(second), race.find(r => r.status === 'fulfilled').value)
  await assert.rejects(bindWorkspace(path.join(root, 'missing'), deploy), { code: 'ENOENT' })
})

test('remote CLI returns an openable empty anchor and reuses it on repeat', async t => {
  const { data, cli } = await setup(t)
  const args = ['remote', 'prod', '--host', 'production', '--remote-root', '/', '--service', 'api']
  const anchor = (await cli(...args)).stdout.trim()
  assert.equal(anchor, await realpath(path.join(data, 'workspaces', 'prod')))
  assert.deepEqual(await readdir(anchor), [])
  assert.deepEqual(JSON.parse((await cli('show', '--workspace', anchor)).stdout), { ...remote, service: 'api.service' })
  assert.equal((await cli(...args)).stdout.trim(), anchor)
  const change = ['remote', 'prod', '--host', 'other', '--remote-root', '/app']
  await assert.rejects(cli(...change), /--replace/)
  assert.equal((await cli(...change, '--replace')).stdout.trim(), anchor)
  assert.deepEqual(await getBinding(anchor), { mode: 'remote', host: 'other', remoteRoot: '/app' })
  await cli('unbind', '--workspace', anchor)
  assert.equal(await getBinding(anchor), null)
  assert.deepEqual(await readdir(anchor), [])
})

test('anchor rejects unsafe names, linked directories, and occupied directories', async t => {
  const { root, data } = await setup(t)
  for (const name of ['..', '../other', 'D:\\abc', 'a/b', 'NUL', 'lpt1.txt', 'end.']) {
    await assert.rejects(bindRemoteAnchor(name, remote), /name/)
  }
  const parent = path.join(data, 'workspaces')
  await mkdir(parent, { recursive: true })
  await symlink(root, path.join(parent, 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(bindRemoteAnchor('alias', remote), /empty/)
  await mkdir(path.join(parent, 'occupied'))
  await writeFile(path.join(parent, 'occupied', 'keep'), 'data')
  await assert.rejects(bindRemoteAnchor('occupied', remote), /empty/)
})

test('bind CLI validates mode, source and root before writing', async t => {
  const { root, cli } = await setup(t)
  const args = ['bind', '--workspace', root, '--host', 'production', '--remote-root', '/']
  await assert.rejects(cli(...args), /mode/)
  await assert.rejects(cli(...args, '--mode', 'remote', '--source', 'dist'), /source/)
  await assert.rejects(cli(...args, '--mode', 'deploy', '--source', 'dist'), /remoteRoot/)
  assert.equal(await getBinding(root), null)
  assert.deepEqual(JSON.parse((await cli(...args, '--mode', 'remote')).stdout), remote)
  const deployArgs = ['bind', '--mode', 'deploy', '--host', 'production', '--remote-root', '/srv/app']
  await assert.rejects(cli(...deployArgs, '--workspace', root), /source/)
  await assert.rejects(cli(...deployArgs, '--source', 'dist'), /--workspace/)
  assert.deepEqual(JSON.parse((await cli(...deployArgs, '--workspace', root, '--source', 'dist', '--replace')).stdout), deploy)
  assert.deepEqual(JSON.parse((await cli('show')).stdout), deploy)
  await cli('unbind')
  assert.equal(JSON.parse((await cli('show')).stdout), null)
  assert.match((await cli('--help')).stdout, /DSH_SSH_DATA_DIR/)
})
