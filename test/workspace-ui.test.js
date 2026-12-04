import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { getBinding } from '../lib/binding.js'
import { registerWorkspaceUi } from '../lib/workspace-ui.js'

const deploy = { mode: 'deploy', host: 'staging', remoteRoot: '/srv/site', source: 'dist' }
const ops = { mode: 'remote', host: 'staging', remoteRoot: '/srv' }
const base = 'http://localhost/api/dsh-ssh/manage/'

async function fixture(t, overrides, credentials) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-gui-'))
  const previous = process.env.DSH_SSH_DATA_DIR
  process.env.DSH_SSH_DATA_DIR = path.join(root, 'store')
  const disposers = []
  t.after(async () => {
    for (const stop of disposers.reverse()) await stop()
    if (previous === undefined) delete process.env.DSH_SSH_DATA_DIR
    else process.env.DSH_SSH_DATA_DIR = previous
    await rm(root, { recursive: true, force: true })
  })
  const records = new Map()
  const registry = {
    list: () => [...records.values()], get: id => records.get(id),
    async create(folder, title) {
      const canonical = await realpath(folder)
      const existing = this.list().find(ws => ws.path === canonical)
      if (existing) return existing
      const item = { id: String(records.size + 1), title, path: canonical }
      records.set(item.id, item)
      return item
    },
  }
  const local = path.join(root, 'project'); await mkdir(local)
  const workspace = await registry.create(local, 'Project')
  const routes = new Map()
  const ctx = {
    workspaceRegistry: registry, credentials,
    effect: setup => disposers.push(setup()),
    connection: { fetch: { register(rule) { routes.set(rule.path.split('/').at(-1), rule) } } },
  }
  registerWorkspaceUi(ctx, overrides)
  function call(key, body, init = {}) {
    const request = new Request(base + key, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...init,
    })
    return routes.get(key).fetch(request)
  }
  return { root, local, workspace, call, routes, registry }
}

async function failed(pending, status, code) {
  const res = await pending
  assert.equal(res.status, status)
  const error = await res.json()
  assert.equal(error.error, code)
  assert.ok(error.message)
}

test('registered workspace binding is optimistic, serialized, scoped by id and shared with the CLI', async t => {
  const { call, routes, local, workspace, root, registry } = await fixture(t)
  const id = workspace.id
  const view = { id, name: 'Project', directory: await realpath(local), binding: null }
  assert.deepEqual(await (await call('workspaces')).json(), { workspaces: [view] })
  assert.equal(routes.get('workspaces').requestBody, 'buffered')
  assert.equal(routes.get('bind').requestBody, 'streaming')
  await failed(call('bind', { id: local, binding: deploy, expected: null }), 404, 'unknown-workspace')
  await failed(call('bind', { id, binding: deploy }), 400, 'missing-expected')
  const both = await Promise.all(['alpha', 'beta'].map(host => call('bind', { id, binding: { ...deploy, host }, expected: null })))
  assert.deepEqual(both.map(r => r.status).sort(), [200, 409])
  const current = await getBinding(local)
  assert.deepEqual(await both.find(r => r.ok).json(), { workspace: { ...view, binding: current } })
  await failed(call('unbind', { id, expected: null }), 409, 'conflict')
  const direct = { ...ops, connection: { user: 'deploy', port: 2222 } }
  assert.deepEqual(await (await call('bind', { id, binding: direct, expected: current })).json(), { workspace: { ...view, binding: direct } })
  await failed(call('unbind', { id, expected: ops }), 409, 'conflict')
  assert.deepEqual(await (await call('unbind', { id, expected: direct })).json(), { workspace: view })
  assert.equal(await getBinding(local), null)
  const missing = path.join(root, 'missing'); await mkdir(missing)
  const other = await registry.create(missing, 'Moved'); await rm(missing, { recursive: true })
  const list = await (await call('workspaces')).json()
  assert.deepEqual(list.workspaces[0], view)
  assert.ok(list.workspaces[1].error)
  await failed(call('bind', { id: other.id, binding: ops, expected: null }), 409, 'workspace-unavailable')
  await symlink(local, missing, process.platform === 'win32' ? 'junction' : 'dir')
  await failed(call('bind', { id: other.id, binding: ops, expected: null }), 409, 'workspace-unavailable')
  assert.equal(await getBinding(local), null)
})

test('a local workspace can reuse a remote workspace binding and its saved password', async t => {
  const records = new Map()
  const store = {
    readRecord: async key => records.get(key),
    modifyRecord: async (key, fn) => { const value = await fn(records.get(key)); records.set(key, value); return value },
    deleteRecord: async key => { records.delete(key) },
  }
  let inspectedPassword
  const { call, local, workspace, root, registry } = await fixture(t, {
    inspect: async (_binding, { password }) => { inspectedPassword = password; return { ok: true } },
  }, store)
  const remoteDirectory = path.join(root, 'remote')
  await mkdir(remoteDirectory)
  const remote = await registry.create(remoteDirectory, 'Remote')
  const binding = { mode: 'remote', host: 'staging', remoteRoot: '/srv', connection: { auth: 'password', user: 'ops', port: 22 } }
  assert.equal((await call('bind', { id: remote.id, expected: null, binding, password: 'shared-secret' })).status, 200)
  const reused = await call('bind', { id: workspace.id, expected: null, binding, reuseFrom: remote.id })
  assert.equal(reused.status, 200, JSON.stringify(await reused.clone().json()))
  assert.equal((await call('test', { binding, reuseFrom: remote.id })).status, 200)
  assert.equal(inspectedPassword, 'shared-secret')
  assert.deepEqual(await getBinding(local), binding)
})

test('creating a remote workspace registers a canonical anchor and a repeated request reuses it', async t => {
  const { root, call, registry } = await fixture(t)
  const input = { name: 'staging-ops', binding: ops }
  const registered = await (await call('remote', input)).json()
  assert.equal(registered.reused, false)
  assert.equal(registered.workspace.directory, await realpath(path.join(root, 'store', 'workspaces', 'staging-ops')))
  assert.deepEqual(registered.workspace.binding, await getBinding(registered.workspace.directory))
  assert.deepEqual(await (await call('remote', input)).json(), { ...registered, reused: true })
  assert.equal(registry.list().length, 2)
  await failed(call('remote', { ...input, binding: { ...ops, host: 'other' } }), 409, 'conflict')
  await failed(call('remote', { ...input, name: '../bad' }), 400, 'invalid-name')
  await failed(call('remote', { ...input, binding: deploy }), 400, 'invalid-binding')
  const create = registry.create
  registry.create = () => { throw new Error('simulated storage failure') }
  await failed(call('remote', { ...input, name: 'retry' }), 500, 'registration-failed')
  registry.create = create
  assert.equal((await (await call('remote', { ...input, name: 'retry' })).json()).workspace.name, 'retry')
})

test('form actions reject unexpected fields, malformed or oversized body and cross-origin requests', async t => {
  const { call, workspace } = await fixture(t)
  const valid = { id: workspace.id, binding: deploy, expected: null }
  await failed(call('bind', { ...valid, directory: '../elsewhere' }), 400, 'bad-request')
  await failed(call('bind', { ...valid, binding: { ...deploy, password: 'do-not-accept' } }), 400, 'bad-request')
  await failed(call('bind', valid, { body: '[' }), 400, 'bad-json')
  await failed(call('bind', valid, { headers: { 'content-type': 'text/plain' } }), 415, 'media-type')
  await failed(call('bind', { ...valid, id: 'x'.repeat(20 * 1024) }), 413, 'too-large')
  for (const headers of [{ origin: 'https://example.org' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }]) {
    await failed(call('bind', valid, { headers }), 403, 'forbidden')
  }
  const viaBridge = new Request('http://dsh.internal/api/dsh-ssh/manage/workspaces', { headers: { host: '127.0.0.1:5555', origin: 'http://127.0.0.1:5555' } })
  assert.equal((await call('workspaces', undefined, { headers: viaBridge.headers })).status, 200)
  await failed(call('bind', valid, { signal: AbortSignal.abort() }), 499, 'cancelled')
})

test('connection, probe, trust and cancellation use the same validated form binding', async t => {
  const calls = []
  const { call } = await fixture(t, {
    async inspect(binding, { signal }) {
      assert.ok(signal instanceof AbortSignal)
      calls.push(binding)
      return { hostname: binding.host, exists: true }
    },
    async probe(binding) { return { status: 'system', host: binding.host } },
    async trust(binding, token) {
      assert.deepEqual(token, { challenge: 'one', fingerprint: 'SHA256:one' })
      throw Object.assign(new Error('The remote host key changed'), { statusCode: 409, code: 'host-key-changed' })
    },
  })
  assert.deepEqual(await (await call('test', { binding: ops })).json(), { status: { hostname: 'staging', exists: true } })
  assert.deepEqual(await (await call('probe', { binding: ops })).json(), { status: 'system', host: 'staging' })
  await failed(call('trust', { binding: ops, challenge: 'one', fingerprint: 'SHA256:one' }), 409, 'host-key-changed')
  await failed(call('trust', { binding: ops }), 400, 'bad-request')
  await failed(call('test', { binding: { ...ops, host: '-p22' } }), 400, 'invalid-binding')
  assert.deepEqual(calls, [ops])
})

test('saved-password tests are bound to the current workspace and endpoint, and failed cleanup is retryable', async t => {
  const records = new Map()
  const store = { readRecord: async k => records.get(k), modifyRecord: async (k, fn) => { const v = await fn(records.get(k)); records.set(k, v); return v }, deleteRecord: async k => { records.delete(k) } }
  const { workspace, call, local } = await fixture(t, { inspect: async (_b, { password }) => ({ ok: password === 'demo-secret' }) }, store)
  const b = { ...ops, connection: { port: 22, user: 'ops', auth: 'password' } }, id = workspace.id
  await failed(call('bind', { id, expected: null, binding: b }), 400, 'password-required')
  assert.equal(await getBinding(local), null)
  assert.equal((await call('bind', { id, expected: null, binding: b, password: 'demo-secret' })).status, 200)
  const result = await (await call('test', { id, expected: b, binding: b })).json()
  assert.deepEqual(result, { status: { ok: true } })
  await failed(call('test', { id, expected: b, binding: { ...b, host: 'another' } }), 409, 'password-scope')
  const remove = store.deleteRecord
  store.deleteRecord = () => { throw new Error('store temporarily unavailable') }
  await failed(call('unbind', { id, expected: b }), 500, 'operation-failed')
  assert.deepEqual(await getBinding(local), b)
  store.deleteRecord = remove
  assert.equal((await call('unbind', { id, expected: b })).status, 200)
  assert.equal(records.size, 0)
})

test('disconnecting a test request cancels the active remote inspection', async t => {
  const started = Promise.withResolvers()
  const stop = new AbortController()
  const { call } = await fixture(t, {
    inspect: (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      started.resolve()
    }),
  })
  const request = call('test', { binding: ops }, { signal: stop.signal })
  await started.promise
  stop.abort()
  await failed(request, 499, 'cancelled')
})
