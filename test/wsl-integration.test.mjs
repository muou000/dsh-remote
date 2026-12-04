import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { ROUTE, apply, createRoutes, isLoopbackAddress, localRequestGuard, rememberFolder, installTerminalRedirect, installWslWriteSupport, installWslPathRepair, repairWslSpelling, serve } from '../vendor/wsl/index.mjs'

const root = await mkdtemp(join(tmpdir(), 'dsh-ssh-wsl-integration-'))
const prior = process.env.DSH_SSH_DATA_DIR
process.env.DSH_SSH_DATA_DIR = join(root, 'bindings')
after(async () => {
  if (prior === undefined) delete process.env.DSH_SSH_DATA_DIR
  else process.env.DSH_SSH_DATA_DIR = prior
  await rm(root, { recursive: true, force: true })
})
const win = { skip: process.platform !== 'win32' && 'Windows Host only' }
const ubuntu = { name: 'Ubuntu', default: true, version: 2, uid: 1000 }
const fakeRoutes = createRoutes({ distributions: async () => [ubuntu], home: async () => '/home/me',
  listing: async (distro, path) => ({ distro, path }), select: async (distro, path) => ({ distro, path }) })
function req(key, { query = '', method = fakeRoutes[key].method, body, headers = {} } = {}) {
  return new Request(`http://localhost${ROUTE}/${key}${query}`, {
    method, headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
}
const call = (key, options) => serve(req(key, options), fakeRoutes[key])

test('capabilities has no WSL side effects; routes canonicalize a known distro and reject an absent one', async () => {
  assert.deepEqual(await (await call('capabilities')).json(), { wsl: true, picker: 'native' })
  assert.deepEqual(await (await call('distros')).json(), { distros: [{ name: 'Ubuntu', default: true, version: 2 }] })
  assert.deepEqual(await (await call('list', { query: '?distro=ubuntu&path=%2Fhome%2Fme%2F.' })).json(), { distro: 'Ubuntu', path: '/home/me' })
  assert.deepEqual(await (await call('home', { query: '?distro=ubuntu' })).json(), { home: '/home/me' })
  assert.deepEqual(await (await call('pick', { body: { distro: 'ubuntu', path: '/mnt/c' } })).json(), { distro: 'Ubuntu', path: '/mnt/c' })
  assert.equal((await call('pick', { body: { distro: 'Missing', path: '/mnt/c' } })).status, 404)
  for (const body of [{ distro: '..', path: '/' }, { distro: 'bad/name', path: '/' }, { distro: 'Ubuntu', path: '\\bad' }]) {
    assert.equal((await call('pick', { body })).status, 400)
  }
})

test('registration enforces JSON, same-origin requests and a 4 KiB streamed POST ceiling', async () => {
  assert.equal((await call('pick', { method: 'GET' })).status, 405)
  const body = { distro: 'Ubuntu', path: '/' }
  assert.equal((await call('pick', { body, headers: { 'content-type': 'text/plain' } })).status, 415)
  assert.equal((await call('pick', { body, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  for (const malformed of ['', '[]', 'null', 'not json']) assert.equal((await call('pick', { body: malformed })).status, 400)
  const prefix = JSON.stringify(body)
  assert.equal((await call('pick', { body: prefix.padEnd(4096, ' ') })).status, 200)
  assert.equal((await call('pick', { body: prefix.padEnd(4097, ' ') })).status, 413)
  assert.equal((await call('pick', { body })).headers.get('cache-control'), 'no-store')
})

test('the local-only HTTP guard delegates unrelated or loopback traffic and fails closed without a socket', () => {
  for (const ip of ['127.0.0.1', '::1', '127.2.3.4', '::ffff:127.0.0.1']) assert.ok(isLoopbackAddress(ip))
  for (const ip of ['192.168.1.3', '127.1.2.999', null, '::ffff:8.8.8.8']) assert.ok(!isLoopbackAddress(ip))
  const check = (url, remoteAddress) => {
    let result
    localRequestGuard({ url, socket: { remoteAddress } }, { writeHead: n => { result = n }, end() {} }, () => { result = 'next' })
    return result
  }
  assert.equal(check(`${ROUTE}/list?distro=ubuntu`, '127.0.0.1'), 'next')
  assert.equal(check(`${ROUTE}/list`, undefined), 403)
  assert.equal(check(`${ROUTE}/pick`, '192.168.1.3'), 403)
  assert.equal(check('/api/workspace/list', '192.168.1.3'), 'next')
})

test('Windows and non-Windows wiring; enabling remote retains owner-only exact Connection routes', () => {
  for (const remote of [false, true]) {
    const routes = new Map(), events = [], injected = []
    const ctx = {
      on: (event, fn) => events.push([event, fn]),
      get: name => name === 'directoryPicker' ? { capability: () => ({ kind: 'browse' }) } : undefined,
      connection: { fetch: { register: route => { routes.set(route.path, route) } } },
      inject: names => injected.push(names),
    }
    apply(ctx, { terminal: false, paths: false, write: false, remote })
    assert.deepEqual(injected, process.platform === 'win32' ? [['directoryPicker']] : [])
    assert.equal(routes.size, process.platform === 'win32' ? 5 : 0)
    assert.equal(events.length, process.platform === 'win32' && !remote ? 1 : 0)
    if (routes.size) {
      assert.deepEqual(routes.get(`${ROUTE}/pick`).methods, ['POST'])
      assert.equal(routes.get(`${ROUTE}/pick`).requestBody, 'streaming')
      assert.equal(routes.get(`${ROUTE}/capabilities`).methods[0], 'GET')
      assert.equal(routes.get(`${ROUTE}/capabilities`).requestBody, 'buffered')
    }
  }
})

class Controller {
  async userLaunch(cwd) { return { info: { cwd, origin: 'user', control: 'user', title: 'pwsh', shell: {} }, argv: ['pwsh'], env: { DSH_SESSION_ID: 's' } } }
  async agentLaunch(cwd) { return { info: { cwd, origin: 'agent', sandboxMode: 'read-only' }, argv: ['sandbox-runner', 'pwsh'] } }
}

test('remember concurrent drive picks in the isolated binding directory, and redirect only user launches', win, async () => {
  await Promise.all([
    rememberFolder({ distro: 'Ubuntu', path: '/drives/d/work', target: 'D:\\work' }),
    rememberFolder({ distro: 'Debian', path: '/mnt/e/other', target: 'E:\\other' }),
  ])
  const saved = JSON.parse(await readFile(join(process.env.DSH_SSH_DATA_DIR, 'wsl-folders.json'), 'utf8'))
  assert.deepEqual(saved.folders.map(item => item.target).sort(), ['D:\\work', 'E:\\other'])
  assert.deepEqual(await readdir(process.env.DSH_SSH_DATA_DIR), ['wsl-folders.json'])
  const instance = new Controller(), original = instance.userLaunch, originalAgent = instance.agentLaunch
  const dispose = installTerminalRedirect({}, instance)
  try {
    for (const [cwd, distro, path] of [['D:\\Work\\src', 'Ubuntu', '/drives/d/work/src'], [String.raw`\\wsl.localhost\Debian\src`, 'Debian', '/src']]) {
      const term = await instance.userLaunch(cwd)
      assert.match(term.argv[0], /wsl\.exe$/i)
      assert.deepEqual(term.argv.slice(1), ['-d', distro, '--cd', path])
      assert.equal(term.info.cwd, cwd, 'the PTY receives a Windows-valid cwd')
      assert.equal(term.info.title, `WSL · ${distro}`)
      assert.equal(term.info.shell.path, term.argv[0]); assert.equal(term.env.DSH_SESSION_ID, 's')
      assert.equal(instance.agentLaunch, originalAgent)
      assert.deepEqual((await instance.agentLaunch(cwd)).argv, ['sandbox-runner', 'pwsh'])
    }
    assert.deepEqual((await instance.userLaunch('D:\\unrelated')).argv, ['pwsh'])
  } finally { dispose() }
  assert.equal(instance.userLaunch, original)
  assert.equal(Object.hasOwn(instance, 'userLaunch'), false)
})

const share = String.raw`\\wsl.localhost\Ubuntu\project`
test('only address spellings under this WSL workspace can be repaired', () => {
  const broken = String.raw`\wsl.localhost\Ubuntu\project\doc.txt`
  assert.equal(repairWslSpelling(broken, share), '\\' + broken)
  assert.equal(repairWslSpelling(String.raw`C:\wsl$\Ubuntu\project`, share), String.raw`\\wsl$\Ubuntu\project`)
  for (const cwd of ['C:\\native', String.raw`\\wsl$\Debian\work`, undefined]) assert.equal(repairWslSpelling(broken, cwd), broken)
  assert.equal(repairWslSpelling('doc.txt', share), 'doc.txt')
})

class LocalFs {
  internals = { marker: true }
  withLock() {}
  resolve(path) { return path }
  lstat(path) { return path }
  writeText() { return this.internals }
  editText() { return this.internals }
  patchText() { return this.internals }
  moveFile() { return this.internals }
}
class RestrictedFs extends LocalFs {
  writeText(target, denied) { if (denied) throw new Error('denied'); return super.writeText(target) }
}

test('write/edit/patch and move destination select WSL publication after the sandbox fence, then dispose', win, () => {
  const fs = new RestrictedFs(), local = { targetKey: 'D:\\native' }, unc = { targetKey: share }
  const original = { write: fs.writeText, resolve: fs.resolve }
  const undoWrites = installWslWriteSupport({}, fs), undoPaths = installWslPathRepair({}, fs)
  try {
    assert.throws(() => fs.writeText(unc, true), /denied/)
    for (const key of ['writeText', 'editText', 'patchText']) {
      assert.equal(fs[key](local), fs.internals)
      assert.equal(fs[key](unc).platform, 'linux'); assert.equal(typeof fs[key](unc).linkFile, 'function')
    }
    assert.equal(fs.moveFile(unc, local), fs.internals)
    assert.equal(fs.moveFile(local, unc).platform, 'linux')
    const one = String.raw`\wsl$\Ubuntu\project`
    assert.equal(fs.resolve(one, { cwd: share }), '\\' + one)
    assert.equal(fs.lstat(one, { cwd: 'C:\\native' }), one)
  } finally { undoPaths(); undoWrites() }
  assert.equal(fs.writeText, original.write); assert.equal(fs.resolve, original.resolve)
  assert.equal(fs.writeText(unc), fs.internals)
})
