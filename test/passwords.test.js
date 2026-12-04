import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { deleteWorkspacePassword, readWorkspacePassword, saveWorkspacePassword, workspacePasswordKey } from '../lib/passwords.js'

const passwordBinding = { mode: 'remote', host: 'Example.test', remoteRoot: '/', connection: { auth: 'password', user: 'deploy', port: 2222 } }
const keyBinding = { mode: 'remote', host: 'alias', remoteRoot: '/' }

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-password-'))
  const workspace = path.join(root, 'workspace')
  await mkdir(workspace)
  const records = new Map()
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const value = await mutate(records.get(key))
      if (value !== undefined) records.set(key, value)
      return records.get(key)
    },
    async deleteRecord(key) { records.delete(key) },
  }
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, workspace, records, credentials }
}

test('password records are scoped to canonical workspace and exact endpoint', async t => {
  const { workspace, records, credentials } = await fixture(t)
  const key = await workspacePasswordKey(workspace, passwordBinding)
  assert.match(key, /^dsh-ssh\/password-[a-f0-9]{64}$/)
  assert.equal(key.includes('Example'), false)
  assert.equal(await readWorkspacePassword(credentials, workspace, passwordBinding), undefined)
  assert.equal(await saveWorkspacePassword(credentials, workspace, passwordBinding, 's3cret'), true)
  assert.equal(await readWorkspacePassword(credentials, workspace, passwordBinding), 's3cret')
  assert.equal(await readWorkspacePassword(credentials, workspace, { ...passwordBinding, host: 'other.test' }), undefined)
  assert.equal(await readWorkspacePassword(credentials, workspace, { ...passwordBinding, connection: { ...passwordBinding.connection, port: 2223 } }), undefined)
  assert.equal(await readWorkspacePassword(credentials, workspace, { ...passwordBinding, connection: { ...passwordBinding.connection, user: 'other' } }), undefined)
  const sibling = path.join(path.dirname(workspace), 'sibling')
  await mkdir(sibling)
  assert.equal(await readWorkspacePassword(credentials, sibling, passwordBinding), undefined)
  assert.equal(records.size, 1)
  assert.equal(JSON.stringify([...records.values()]).includes('Example'), false)
  assert.equal(JSON.stringify([...records.values()]).includes('s3cret'), true)
  assert.equal(await deleteWorkspacePassword(credentials, workspace, passwordBinding), true)
  assert.equal(await readWorkspacePassword(credentials, workspace, passwordBinding), undefined)
})

test('key bindings and unavailable or malformed credentials never resolve a password', async t => {
  const { workspace, credentials, records } = await fixture(t)
  assert.equal(await readWorkspacePassword(undefined, path.join(workspace, 'missing'), keyBinding), undefined)
  assert.equal(await readWorkspacePassword(credentials, workspace, keyBinding), undefined)
  const key = await workspacePasswordKey(workspace, passwordBinding)
  records.set(key, { kind: 'grant', payload: { password: 'wrong-kind' } })
  assert.equal(await readWorkspacePassword(credentials, workspace, passwordBinding), undefined)
  records.set(key, { kind: 'api-key', key: '' })
  assert.equal(await readWorkspacePassword(credentials, workspace, passwordBinding), undefined)
})

test('password writes are bounded, non-empty and reject another record kind', async t => {
  const { workspace, credentials, records } = await fixture(t)
  await assert.rejects(saveWorkspacePassword(credentials, workspace, passwordBinding, ''), /non-empty/)
  await assert.rejects(saveWorkspacePassword(credentials, workspace, passwordBinding, 'x'.repeat(1023)), /1022/)
  const key = await workspacePasswordKey(workspace, passwordBinding)
  records.set(key, { kind: 'grant', payload: {} })
  await assert.rejects(saveWorkspacePassword(credentials, workspace, passwordBinding, 'secret'), /another credential kind/)
  await assert.rejects(saveWorkspacePassword(undefined, workspace, passwordBinding, 'secret'), /unavailable/)
})

test('password bindings reject missing users, key files and invalid auth values before reading records', async t => {
  const { workspace, credentials } = await fixture(t)
  await assert.rejects(readWorkspacePassword(credentials, workspace, { ...passwordBinding, connection: { auth: 'password', port: 2222 } }))
  await assert.rejects(readWorkspacePassword(credentials, workspace, { ...passwordBinding, connection: { auth: 'password', user: 'deploy', identityFile: 'C:/key' } }))
  assert.equal(await readWorkspacePassword(credentials, workspace, { ...passwordBinding, connection: { auth: 'key', user: 'deploy', port: 2222 } }), undefined)
  await assert.rejects(readWorkspacePassword(credentials, workspace, { ...passwordBinding, connection: { auth: 'kerberos', user: 'deploy', port: 2222 } }), /unsupported/)
})
