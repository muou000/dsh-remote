import assert from 'node:assert/strict'
import test from 'node:test'
import { createSshClient } from '../client/ssh.js'

const local = { id: 'local', name: 'Site', directory: 'D:\\work\\site', binding: null }
const anchor = { id: 'ops', name: 'site-ops', directory: '/anchor/site-ops', binding: { mode: 'remote', host: 'staging', remoteRoot: '/' } }
const fingerprint = 'SHA256:2yfZlrvzQFjk0ZDZs8SY6lPCXQ0X94TnzggigJ6Ci8w'
const observed = { status: 'needs-trust', host: 'edge.example', port: 2222, algorithm: 'ssh-ed25519', fingerprint, challenge: 'one-time' }
const bindReply = args => ({ workspace: { ...local, binding: args.binding } })

function plugin() { return createSshClient(name => { assert.equal(name, 'react'); return {} }) }
async function scenario(handlers = {}) {
  const calls = [], opened = []
  const model = plugin().createModel(async (action, body, signal) => {
    assert(!signal.aborted)
    calls.push({ action, body })
    if (action in handlers) return handlers[action](body)
    if (action === 'workspaces') return { workspaces: [local, anchor] }
    assert.fail('Unexpected route ' + action)
  }, async id => opened.push(id))
  await model.load()
  return { model, calls, opened }
}
function fill(model, data) { for (const [name, value] of Object.entries(data)) model.field(name, value) }

// The shell supplies the row button and navigation. Its main keyed registration must match the row id.
test('owner-gated sidebar entry and main panel register and dispose as a pair in both locales', async () => {
  const entries = new Map(), disposers = [], lang = {}, opened = []
  let access
  const ctx = {
    effect(fn) { disposers.push(fn()) },
    locale: { register(_ns, dictionaries) { Object.assign(lang, dictionaries); return () => {} }, bind: () => key => lang.zh[key] },
    remoteAccess: { whenAccess(endpoint, fn) { assert.equal(endpoint, 'workspace/create'); access = fn } },
    slots: { inject(_name, fn) { return fn() }, register(opts, view) { entries.set(opts.name, { opts, view }); return () => entries.delete(opts.name) } },
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ops' }] }) } },
    uiWorkspace: { openWorkspace: id => opened.push(id) },
  }
  plugin().apply(ctx)
  assert.equal(entries.size, 0)
  disposers.push(...access())
  assert.equal(entries.get('main').opts.key, entries.get('sidebar.panellist').opts.id)
  assert.equal(entries.get('sidebar.panellist').opts.label(), 'SSH 工作区')
  assert.deepEqual(Object.keys(lang.en).sort(), Object.keys(lang.zh).sort())
  await entries.get('main').opts.inject().openWorkspace('ops', new AbortController().signal)
  assert.deepEqual(opened, ['ops'])
  for (const stop of disposers.reverse()) stop()
  assert.equal(entries.size, 0)
})

test('the add form selects a registered project, tests an alias and saves a complete deployment binding', async () => {
  const { model, calls, opened } = await scenario({ bind: bindReply, test: () => ({ status: { hostname: 'web01' } }) })
  model.begin('local')
  fill(model, { host: 'staging', method: 'alias', root: '/srv/site', service: 'app.service', user: 'unused' })
  await model.submit('save')
  assert.equal(model.snapshot().notice.key, 'selectWorkspace')
  await model.choose(local.id)
  await model.submit('test')
  assert.equal(model.snapshot().notice.detail, 'web01')
  await model.submit('save')
  assert.deepEqual(calls.at(-1), { action: 'bind', body: { id: local.id, expected: null, binding: {
    mode: 'deploy', host: 'staging', remoteRoot: '/srv/site', source: 'dist', service: 'app.service',
  } } })
  assert.equal(model.snapshot().notice.key, 'saved')
  assert.equal(model.snapshot().result.tested, 'web01')
  assert.equal(model.snapshot().result.row.directory, local.directory)
  await model.open(model.snapshot().result.row)
  assert.deepEqual(opened, [local.id])
})

test('direct first use displays a challenge; targeted confirmation precedes creating a remote workspace', async () => {
  const { model, calls } = await scenario({ probe: () => observed, trust: () => ({ ...observed, status: 'trusted' }), remote: args => ({ workspace: { ...anchor, binding: args.binding } }) })
  model.begin('remote')
  fill(model, { host: 'edge.example', name: 'edge', root: '/srv/site', port: '2222', user: 'ops', key: '~/.ssh/edge' })
  await model.submit('save')
  assert.deepEqual(model.snapshot().pending.probe, observed)
  assert.deepEqual(calls.map(c => c.action), ['workspaces', 'probe'])
  await model.confirm()
  const binding = { mode: 'remote', host: 'edge.example', remoteRoot: '/srv/site', connection: { user: 'ops', port: 2222, identityFile: '~/.ssh/edge' } }
  assert.deepEqual(calls.at(-2), { action: 'trust', body: { binding, challenge: 'one-time', fingerprint } })
  assert.deepEqual(calls.at(-1), { action: 'remote', body: { name: 'edge', binding } })
  assert.equal(model.snapshot().notice.key, 'created')
  assert.equal(model.snapshot().result.tested, null)
})

test('edits, cancellation and validation never confirm an old or unrecognized host key', async () => {
  let answer = observed
  const { model, calls } = await scenario({ probe: () => answer })
  model.begin('remote'); fill(model, { host: 'edge.example', name: 'edge', root: '/srv/site', port: '0' })
  await model.submit('test'); assert.equal(model.snapshot().notice.key, 'invalidPort')
  model.field('port', '2222'); await model.submit('test'); assert(model.snapshot().pending)
  model.field('user', 'another'); assert.equal(model.snapshot().pending, null); await model.confirm()
  await model.submit('test'); model.reject(); assert.equal(model.snapshot().pending, null)
  await model.confirm(); answer = { ...observed, fingerprint: null }
  await model.submit('test'); assert.equal(model.snapshot().notice.key, 'invalidResponse')
  assert(!calls.some(c => ['trust', 'test', 'remote'].includes(c.action)))
})

test('editing and confirmed unbinding carry the record seen by the user; conflict is retained for correction', async () => {
  const { model, calls } = await scenario({ bind: () => { throw Object.assign(new Error('stale'), { uiKey: 'conflict' }) },
    unbind: () => ({ workspace: { ...anchor, binding: null } }) })
  model.begin('edit', anchor); model.field('root', '/srv/ops'); await model.submit('save')
  assert.deepEqual(calls.at(-1).body.expected, anchor.binding)
  assert.equal(model.snapshot().notice.key, 'conflict'); assert.equal(model.snapshot().form.root, '/srv/ops')
  model.back(); model.askRemove(anchor); model.askRemove(null); await model.unbind()
  assert(!calls.some(c => c.action === 'unbind'))
  model.askRemove(anchor); await model.unbind()
  assert.deepEqual(calls.at(-1).body, { id: anchor.id, expected: anchor.binding })
  assert.equal(model.snapshot().rows.find(r => r.id === anchor.id).binding, null)
})

test('a failed picker selection clears the previous local target', async () => {
  const { model } = await scenario()
  model.begin('local'); model.field('id', local.id)
  await model.choose(anchor.id)
  assert.equal(model.snapshot().notice.key, 'alreadyBound')
  assert.equal(model.snapshot().form.id, '')
})

test('a late probe after unmount cannot create a trust prompt or send a mutation', async () => {
  let finish
  const { model, calls } = await scenario({ probe: () => new Promise(resolve => { finish = resolve }) })
  model.begin('remote'); fill(model, { host: 'edge.example', name: 'edge', root: '/srv/site' })
  const pending = model.submit('save'); model.stop(); finish(observed); await pending
  assert.equal(model.snapshot().pending, null)
  assert.deepEqual(calls.map(c => c.action), ['workspaces', 'probe'])
})


test('a remote root is chosen explicitly and editing a tested binding invalidates that test', async () => {
  const { model } = await scenario({ test: () => ({ status: { hostname: 'web01' } }),
    remote: args => ({ workspace: { ...anchor, binding: args.binding } }) })
  model.begin('remote')
  assert.equal(model.snapshot().form.root, '')
  fill(model, { name: 'edge', method: 'alias', host: 'edge' })
  await model.submit('save'); assert.equal(model.snapshot().notice.key, 'invalidRoot')
  model.field('root', '/'); await model.submit('test')
  model.field('host', 'edge2'); await model.submit('save')
  assert.equal(model.snapshot().result.tested, null)
})

test('a refresh failure withdraws the stale snapshot and its actions until a successful retry', async () => {
  for (const denied of [true, false]) {
    let available = true
    const { model, opened } = await scenario({ workspaces() {
      if (available) return { workspaces: [local, anchor] }
      throw Object.assign(new Error('reload failed'), denied ? { uiKey: 'forbidden' } : {})
    } })
    available = false; await model.load()
    assert.deepEqual(model.snapshot().rows, []); assert.equal(model.snapshot().loaded, false)
    assert.equal(model.snapshot().notice.key, denied ? 'forbidden' : 'loadError')
    await model.open(anchor); model.askRemove(anchor); model.begin('remote')
    assert.deepEqual(opened, []); assert.equal(model.snapshot().remove, null); assert.equal(model.snapshot().form, null)
    available = true; await model.load(); assert.equal(model.snapshot().loaded, true)
  }
})
