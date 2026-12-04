// Run through the installed DSH's shared Fetch carrier, in a separate Node/Electron process.
// The child has private workspace storage, session history, plugin data, and DSH home.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const http = require('node:http')
const { buffer } = require('node:stream/consumers')
const { mkdir, mkdtemp, readdir, realpath, rm } = require('node:fs/promises')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const prefix = '/api/dsh-ssh/manage/'

// The OS may assign a port on Fetch's browser blocklist. Use Node's HTTP client
// for this fixture's loopback socket, while the Host runs its normal Fetch bridge.
function localHttp(url, { method = 'GET', headers = {}, body } = {}) {
  assert.equal(new URL(url).hostname, '127.0.0.1')
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, signal: AbortSignal.timeout(5000) }, async res => {
      try { resolve(new Response(await buffer(res), { status: res.statusCode, headers: res.headers })) }
      catch (error) { reject(error) }
    })
    req.once('error', reject)
    req.end(body)
  })
}

async function openHost(root, load) {
  const { Context } = load('@deepseek-ai/cordis')
  const ctx = new Context()
  try {
    await ctx.plugin(load('@deepseek-ai/dsh-storage').default)
    await ctx.plugin(load('@deepseek-ai/dsh-storage-json'), { root: path.join(root, 'storage') })
    await ctx.plugin(load('@deepseek-ai/dsh-storage-domain'), { backend: 'json' })
    await ctx.plugin(load('@deepseek-ai/dsh-session-persistence-jsonl'), { root: path.join(root, 'sessions'), compression: 'none' })
    await ctx.plugin(load('@deepseek-ai/dsh-workspace').WorkspaceRegistry)
    await ctx.plugin(load('@deepseek-ai/dsh-system-prompt').default, {})
    await ctx.plugin(load('@deepseek-ai/dsh-tools').default, {})
    // Management does not execute an agent tool. An unexpected permission lookup fails the test.
    ctx.provide('sandboxPolicy', { resolve: () => assert.fail('unexpected agent sandbox lookup') })
    // Isolate the real DSH record backend, including the browser's own credential.
    await ctx.plugin(load('@deepseek-ai/dsh-credentials-local').default, { path: path.join(root, 'private', 'credentials.yaml'), watch: false })
    await ctx.plugin(load('@deepseek-ai/dsh-host-webserver').default, { host: '127.0.0.1', port: 0 })
    await ctx.plugin(load('@deepseek-ai/dsh-client-connection'), {})
    const connection = ctx.connection
    const origin = ctx.webServer.getOrigin()
    ctx.webServer.register({ kind: 'exact', path: '/', handler: (req, res) => {
      if (connection.authorizeIndex(req, res)) res.end()
    } })
    const login = await localHttp(connection.authenticatedUrl(origin))
    assert.equal(login.status, 303)
    const cookie = login.headers.get('set-cookie').split(';')[0]
    await login.arrayBuffer()
    await ctx.plugin(await import('../index.js'))
    const handler = ctx.connection.createSharedFetchHandler('/api')
    assert.equal(handler.requestBodyMode({ method: 'GET', url: new URL(prefix + 'workspaces', origin) }), 'buffered')
    for (const endpoint of ['bind', 'remote', 'unbind']) {
      assert.equal(handler.requestBodyMode({ method: 'POST', url: new URL(prefix + endpoint, origin) }), 'streaming')
    }
    const anonymous = await localHttp(new URL(prefix + 'workspaces', origin))
    assert.equal(anonymous.status, 401)
    await anonymous.arrayBuffer()
    const guest = connection.createPeer({ principal: { kind: 'test-viewer' }, interactions: 'none' })
    function request(endpoint, body, peer) {
      const init = body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }
      init.headers = { 'content-type': 'application/json', cookie, origin, 'sec-fetch-site': 'same-origin' }
      const url = new URL(prefix + endpoint, origin)
      // Non-owner peers use the Desktop's shared Fetch carrier. Owner requests go
      // over loopback HTTP and through the production buffered GET / streaming POST bridge.
      if (peer) return handler.fetch(new Request(url, init), peer)
      return localHttp(url, init)
    }
    async function ok(endpoint, body) {
      const response = await request(endpoint, body)
      const result = await response.json()
      assert.ok(response.ok, `${endpoint}: ${response.status} ${JSON.stringify(result)}`)
      return result
    }
    return { registry: ctx.workspaceRegistry, credentials: ctx.credentials, ok, request, guest, close: () => ctx.fiber.dispose() }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

async function probe() {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-manage-runtime-'))
  let host
  try {
    process.env.DSH_HOME = path.join(root, 'dsh-home')
    process.env.DSH_PROFILE_DIR = path.join(root, 'disposable-profile')
    process.env.DSH_SSH_DATA_DIR = path.join(root, 'bindings')
    const load = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
    const { getBinding } = await import('../lib/binding.js')
    host = await openHost(root, load)
    assert.deepEqual((await host.ok('workspaces')).workspaces, [])
    const project = path.join(root, 'project')
    await mkdir(project)
    const local = await host.registry.create(project, 'Local project')
    const oldBinding = { mode: 'deploy', host: 'build-target', remoteRoot: '/srv/app', source: 'dist' }
    const newBinding = { ...oldBinding, host: 'staging.example.invalid', connection: { user: 'deploy', port: 2222 } }
    const remoteBinding = { mode: 'remote', host: 'ops-target', remoteRoot: '/', service: 'api.service' }
    const bind = { id: local.id, expected: null, binding: oldBinding }
    const remote = { name: 'ops', binding: remoteBinding }

    const [row] = (await host.ok('workspaces')).workspaces
    assert.deepEqual(row, { id: local.id, name: 'Local project', directory: await realpath(project), binding: null })
    for (const [endpoint, body] of [['workspaces'], ['bind', bind], ['remote', remote], ['unbind', { id: local.id, expected: null }]]) {
      assert.equal((await host.request(endpoint, body, host.guest)).status, 403, endpoint)
    }
    assert.equal(host.registry.list().length, 1)
    assert.equal(await getBinding(local.path), null)
    assert.deepEqual((await host.ok('bind', bind)).workspace.binding, oldBinding)
    assert.deepEqual(await getBinding(local.path), oldBinding)
    assert.equal((await host.request('bind', { ...bind, binding: newBinding })).status, 409)
    assert.deepEqual((await host.ok('bind', { id: local.id, expected: oldBinding, binding: newBinding })).workspace.binding, newBinding)
    assert.equal((await host.request('unbind', { id: local.id, expected: oldBinding })).status, 409)
    assert.deepEqual(await getBinding(local.path), newBinding)

    const { workspace: anchor } = await host.ok('remote', remote)
    const expectedAnchor = await realpath(path.join(process.env.DSH_SSH_DATA_DIR, 'workspaces', remote.name))
    assert.equal(anchor.directory, expectedAnchor)
    assert.equal(host.registry.get(anchor.id).path, expectedAnchor)
    assert.equal((await host.ok('remote', remote)).workspace.id, anchor.id)
    assert.deepEqual(await getBinding(anchor.directory), remoteBinding)
    assert.deepEqual(await readdir(anchor.directory), [])

    const { readWorkspacePassword } = await import('../lib/passwords.js')
    const passwordBinding = { ...newBinding, connection: { auth: 'password', port: 2222, user: 'deploy' } }
    const secret = `temporary-${require('node:crypto').randomUUID()}`
    const credentialForm = { id: local.id, expected: newBinding, binding: passwordBinding, password: secret }
    assert.equal((await host.request('bind', credentialForm, host.guest)).status, 403)
    const result = await host.ok('bind', credentialForm)
    assert.ok(!JSON.stringify(result).includes(secret))
    assert.deepEqual(result.workspace.binding, passwordBinding)
    assert.ok((await readWorkspacePassword(host.credentials, local.path, passwordBinding)) === secret)

    // Re-open the same temporary JSON storage in a fresh Cordis tree, as on Host restart.
    await host.close()
    host = undefined
    host = await openHost(root, load)
    const rows = (await host.ok('workspaces')).workspaces
    assert.equal(rows.length, 2)
    assert.deepEqual(rows.find(item => item.id === local.id)?.binding, passwordBinding)
    assert.ok(!JSON.stringify(rows).includes(secret), 'catalog must not return the stored password')
    assert.ok((await readWorkspacePassword(host.credentials, local.path, passwordBinding)) === secret)
    assert.deepEqual(rows.find(item => item.id === anchor.id), anchor)
    assert.equal((await host.ok('unbind', { id: local.id, expected: passwordBinding })).workspace.binding, null)
    assert.ok(!(await host.credentials.listRecords()).some(record => record.key.startsWith('dsh-ssh/')))
    assert.equal(await getBinding(local.path), null)
    assert.ok(host.registry.get(local.id))
    assert.deepEqual(await getBinding(expectedAnchor), remoteBinding)
    console.log(`DSH ${load('./package.json').version}: authenticated HTTP bind/update/unbind and remote registration survived registry restart. Anonymous HTTP returned 401, four non-owner Fetch requests returned 403.`)
  } finally {
    try { await host?.close() } finally { await rm(root, { recursive: true, force: true }) }
  }
}

if (process.argv[2] === '--probe') {
  probe().catch(error => { console.error(error); process.exitCode = 1 })
} else {
  test('DSH shared Fetch manages bindings through the persistent WorkspaceRegistry', {
    skip: !(process.env.DSH_INSTALL_DIR && process.env.DSH_NODE_EXECUTABLE) && 'needs installed DSH runtime',
  }, t => {
    const child = spawnSync(process.env.DSH_NODE_EXECUTABLE, [__filename, '--probe'], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 40_000, windowsHide: true,
    })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stdout + child.stderr)
    assert.match(child.stdout, /survived registry restart/)
    t.diagnostic(child.stdout.trim())
  })
}
