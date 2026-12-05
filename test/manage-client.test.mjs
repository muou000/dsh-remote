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

test('a local binding can copy an existing remote workspace connection', async () => {
  const source = { ...anchor, binding: { mode: 'remote', host: 'edge.example', remoteRoot: '/srv', connection: { auth: 'password', user: 'ops', port: 2222 } } }
  const { model, calls } = await scenario({
    workspaces: () => ({ workspaces: [local, source] }),
    probe: () => ({ status: 'trusted' }),
    test: () => ({ status: { hostname: 'edge.example' } }),
    bind: args => ({ workspace: { ...local, binding: args.binding } }),
  })
  model.begin('local')
  await model.choose(local.id)
  model.reuse(source.id)
  assert.equal(model.snapshot().form.mode, 'remote')
  assert.equal(model.snapshot().form.host, 'edge.example')
  await model.submit('test')
  assert.deepEqual(calls.at(-1), { action: 'test', body: { binding: source.binding, reuseFrom: source.id } })
  await model.submit('save')
  assert.deepEqual(calls.at(-1), { action: 'bind', body: { id: local.id, expected: null, binding: source.binding, reuseFrom: source.id } })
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

test('SSH terminal model loads bindings, appends incremental output and closes the session', async () => {
  const calls = []
  const workspaceCall = async action => {
    calls.push(['workspace', action])
    return { workspaces: [anchor] }
  }
  const terminalCall = async (action, body) => {
    calls.push([action, body])
    if (action === 'open') return { sessionId: 'terminal-1', output: 'login\\n', cursor: 1, status: 'running' }
    if (action === 'input') return { sessionId: 'terminal-1', output: 'ok\\n', cursor: 2, status: 'running' }
    if (action === 'read') return { sessionId: 'terminal-1', output: '', cursor: body.after, status: 'running' }
    if (action === 'close') return { closed: true }
    throw new Error(`unexpected terminal action ${action}`)
  }
  const model = plugin().createTerminalModel(workspaceCall, terminalCall)
  await model.load()
  model.select(anchor.id)
  await model.open()
  assert.equal(model.snapshot().output, 'login\\n')
  await model.send('pwd\\r')
  assert.equal(model.snapshot().output, 'login\\nok\\n')
  await model.close()
  assert.equal(model.snapshot().session, null)
  assert.deepEqual(calls.map(([action]) => action), ['workspace', 'open', 'input', 'close'])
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

for (const kind of ['local', 'remote']) {
  test(`${kind} password login keeps the secret out of snapshots and sends it only after confirming the host`, async () => {
    const secret = '  opaque secret  '
    let trusted = false
    const { calls, model } = await scenario({
      probe: () => trusted ? { ...observed, status: 'trusted' } : observed,
      trust() { trusted = true; return { ...observed, status: 'trusted' } },
      test: () => ({ status: { hostname: 'web01', exists: true } }),
      bind: bindReply, remote: args => ({ workspace: { ...anchor, binding: args.binding } }),
    })
    model.subscribe(() => assert.ok(!JSON.stringify(model.snapshot()).includes(secret)))
    model.begin(kind)
    if (kind === 'local') await model.choose(local.id)
    fill(model, { host: 'edge.example', port: '2222', name: 'edge', root: '/srv/app', auth: 'password', key: 'unused' })
    await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordUserRequired')
    model.field('user', 'ops')
    await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
    model.password(secret)
    await model.submit('test')
    assert.equal(model.snapshot().pending.probe.fingerprint, fingerprint)
    assert.ok(calls.every(c => !JSON.stringify(c).includes(secret)))
    await model.confirm()
    const tested = model.snapshot().result
    assert.equal(tested.kind, 'test')
    assert.equal(calls.at(-1).action, 'test')
    await model.submit('save')
    const action = kind === 'local' ? 'bind' : 'remote'
    assert.equal(calls.at(-1).action, action)
    assert.equal(model.snapshot().result.tested, 'web01')
    assert.deepEqual(calls.filter(c => c.body?.password !== undefined).map(c => c.action), ['test', action])
    for (const { action: verb, body } of calls) {
      if (verb === action || verb === 'test') assert.equal(body.password, secret)
      assert.ok(!JSON.stringify(body?.binding ?? {}).includes(secret))
      assert.ok(!JSON.stringify(body?.expected ?? {}).includes(secret))
    }
    assert.deepEqual(calls.at(-1).body.binding.connection, { user: 'ops', port: 2222, auth: 'password' })
    model.begin('remote'); fill(model, { host: 'edge.example', root: '/srv', user: 'ops', auth: 'password' })
    await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  })
}

test('blank password edits can reuse only the original workspace and SSH account, with an expected snapshot', async () => {
  const conn = { auth: 'password', user: 'ops', port: 2222 }
  const original = { mode: 'remote', remoteRoot: '/', host: 'edge.example', connection: conn }
  const row = { ...anchor, binding: original }
  const { model, calls } = await scenario({ workspaces: () => ({ workspaces: [row] }), probe: () => ({ status: 'trusted' }),
    test: () => ({ status: { hostname: 'server' } }), bind: args => ({ workspace: { ...row, binding: args.binding } }) })
  model.begin('edit', row); model.field('root', '/new')
  await model.submit('test')
  assert.deepEqual(calls.at(-1).body, { binding: { ...original, remoteRoot: '/new' }, id: row.id, expected: original })
  model.field('user', 'different')
  await model.submit('save'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  model.field('user', 'ops')
  await model.submit('save')
  assert.equal(calls.at(-1).action, 'bind'); assert.equal(calls.at(-1).body.expected, original)
  assert.equal(Object.hasOwn(calls.at(-1).body, 'password'), false)
})

test('changing deployment settings invalidates verification but preserves credentials for that account', async () => {
  let pinned = false
  const { model, calls } = await scenario({ probe: () => pinned ? { status: 'trusted' } : observed,
    test: () => ({ status: { hostname: 'server' } }), bind: bindReply })
  model.begin('local'); await model.choose(local.id)
  fill(model, { host: 'edge.example', auth: 'password', user: 'ops', root: '/app' }); model.password('fixture-value')
  await model.submit('test'); assert.ok(model.snapshot().pending)
  const mark = model.passwordInputKey()
  model.field('root', '/next'); assert.equal(model.snapshot().pending, null)
  pinned = true; await model.submit('test'); assert.ok(model.snapshot().tested)
  fill(model, { source: 'build', service: 'site.service' }); assert.equal(model.snapshot().tested, null)
  assert.equal(model.passwordInputKey(), mark)
  await model.submit('save'); assert.equal(calls.at(-1).body.password, 'fixture-value')
  assert.equal(model.snapshot().result.tested, null)
})

test('an insecure browser context cannot submit a password or request host trust', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext')
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: false })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'isSecureContext', previous); else delete globalThis.isSecureContext })
  const { model, calls } = await scenario()
  model.begin('remote'); fill(model, { host: 'edge.example', name: 'edge', root: '/ops', auth: 'password', user: 'ops' })
  model.password('password-only-fixture')
  await model.submit('save')
  assert.equal(model.snapshot().notice.key, 'securePassword')
  assert.deepEqual(calls.map(c => c.action), ['workspaces'])
})

test('cancelling trust, changing endpoint, switching auth and unmount clear both password buffers', async () => {
  const { model, calls } = await scenario({ probe: () => observed })
  model.begin('remote'); fill(model, { host: 'edge.example', name: 'first', root: '/ops', auth: 'password', user: 'ops' })
  for (const [field, replacement] of [['host', 'edge2.example'], ['port', '2223'], ['user', 'ops2'], ['name', 'second']]) {
    model.field('password', 'secret-sentinel')
    const previous = model.passwordInputKey()
    model.field(field, replacement)
    assert.notEqual(model.passwordInputKey(), previous)
    await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  }
  model.password('secret-sentinel'); model.field('auth', 'key'); model.field('auth', 'password')
  await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  model.password('secret-sentinel'); await model.submit('test'); assert.ok(model.snapshot().pending)
  model.reject(); await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  model.password('secret-sentinel'); model.stop(); await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  model.password('secret-sentinel'); model.back(); model.begin('local')
  fill(model, { host: 'edge.example', root: '/app', user: 'ops', auth: 'password' }); await model.choose(local.id)
  await model.submit('test'); assert.equal(model.snapshot().notice.key, 'passwordRequired')
  assert.ok(calls.every(c => !JSON.stringify(c).includes('secret-sentinel')))
})
