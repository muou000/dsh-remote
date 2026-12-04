// Run with the installed DSH runtime when present. The main probe creates only an isolated
// Cordis context and temp binding directory. Set DSH_SSH_WSL_TEST_DISTRO to opt into the
// additional read-only distro checks and a unique directory on verified /dev/shm tmpfs.
const assert = require('node:assert/strict')
const { execFileSync, spawnSync } = require('node:child_process')
const { mkdtemp, readdir, rm } = require('node:fs/promises')
const { createRequire } = require('node:module')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

async function probe() {
  const load = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const { Context } = load('@deepseek-ai/cordis')
  const { HostConnectionService } = load('@deepseek-ai/dsh-client-connection')
  const { TerminalController } = load('@deepseek-ai/dsh-api-terminal-controller')
  const { LocalFileSystem } = load('@deepseek-ai/dsh-fs-local')
  const { SandboxedFileSystem } = load('@deepseek-ai/dsh-fs-sandbox')
  const wsl = await import('../vendor/wsl/index.mjs')
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-wsl-rc5-'))
  process.env.DSH_SSH_DATA_DIR = path.join(root, 'binding-data')
  process.env.DSH_HOME = path.join(root, 'disposable-home')
  const disposers = []
  try {
    const ctx = new Context()
    const connection = new HostConnectionService(ctx, [], {})
    // Register the production routes on the actual owner-only Connection registry. The connection's
    // browserPeer is this isolated test tree's owner, independent of all running DSH sessions.
    let guard
    wsl.apply({ connection, on(_event, listener) { guard = listener }, inject(names, run) {
      if (names[0] === 'directoryPicker') run({ directoryPicker: { capability: () => ({ kind: 'native' }) }, effect: fn => disposers.push(fn()) })
    } }, { terminal: false, paths: false, write: false })
    assert.equal(typeof guard, 'function')
    const handler = connection.createSharedFetchHandler('/api')
    const request = (key, init = {}) => new Request(`http://localhost${wsl.ROUTE}/${key}`, init)
    assert.deepEqual(await (await handler.fetch(request('capabilities'), connection.browserPeer)).json(), { wsl: true, picker: 'native' })
    assert.equal((await handler.fetch(request('capabilities'), { principal: { kind: 'test-viewer' } })).status, 403)

    // Use rc.5's real create/openForAgent allocation paths. Capture the final PTY specification at
    // its provider boundary, before any shell can load the user's profile or history.
    const distro = process.env.DSH_SSH_WSL_TEST_DISTRO || 'Unit-Test'
    const guestPath = '/dev/shm'
    const cwd = wsl.toUnc(distro, guestPath)
    let spec
    const captured = new Error('test PTY boundary')
    const executable = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    const subprocess = { terminalEnvironment: async () => ({ platform: 'windows', defaultShell: executable }),
      resolveExecutable: async name => name, spawnTerminal: async value => { spec = value; throw captured } }
    const providers = { subprocess, workingDirectory: { ensure: async () => cwd }, sandboxPolicy: {}, sandbox: {
      wrap: async () => ({ argv: ['sandbox', 'pwsh'] }),
    } }
    const agent = { id: 'dsh-ssh-wsl-test', ctx: { effect() {}, get(name) { return providers[name] } } }
    const signal = AbortSignal.timeout(10_000)
    const config = { maxCols: 160, maxRows: 100, maxTerminals: 5, maxAgentTerminals: 4, disposeGraceMs: 100,
      shellCandidates: [], shell: { path: executable, name: 'pwsh', args: ['-NoLogo'] } }
    const terminal = new TerminalController(ctx, config)
    const oldAgentLaunch = terminal.agentLaunch
    disposers.push(wsl.installTerminalRedirect(ctx, ctx.get('terminalController')))
    await assert.rejects(terminal.create(agent, { id: 'user', cols: 80, rows: 24 }, signal), error => error === captured)
    assert.equal(spec.cwd, cwd)
    const userSpec = spec
    const userArgv = spec.argv
    assert.deepEqual(userArgv.slice(1), ['-d', distro, '--cd', guestPath])
    assert.equal((await terminal.userLaunch(agent, { id: 's' }, signal)).info.title, `WSL · ${distro}`)
    assert.equal(terminal.agentLaunch, oldAgentLaunch)
    await assert.rejects(terminal.openForAgent(agent, { title: 'agent', cols: 80, rows: 24, cwd,
      preferredShells: [], policy: { mode: 'danger-full-access' } }, signal), error => error === captured)
    assert.deepEqual(spec.argv, [executable, '-NoLogo'])

    const fsCtx = new Context()
    fsCtx.provide('sandboxPolicy', { defaultMode: 'read-only' })
    const provider = new SandboxedFileSystem(fsCtx, { cwd: root, diffBasisMaxBytes: 64 * 1024 })
    assert.equal(wsl.findLocalFileSystemProto(provider), LocalFileSystem.prototype)
    disposers.push(wsl.installWslWriteSupport(fsCtx, provider), wsl.installWslPathRepair(fsCtx, provider))
    const protectedTarget = { displayPath: cwd, targetKey: cwd }
    await assert.rejects(provider.writeText(protectedTarget, 'x', undefined, undefined, { mode: 'read-only' }), { code: 'FS_SANDBOX_DENIED' })

    const live = process.env.DSH_SSH_WSL_TEST_DISTRO
    if (live) {
      assert.match(live, /^[a-zA-Z0-9._-]{1,128}$/)
      const run = args => execFileSync(userArgv[0], args, {
        encoding: 'utf8', windowsHide: true, timeout: 10_000, env: { ...process.env, WSL_UTF8: '1' },
      }).trim()
      // Run pwd through the actual redirected argv without starting an interactive login shell.
      const { default: LocalSubprocessRuntime } = load('@deepseek-ai/dsh-subprocess-local')
      const localSubprocess = new LocalSubprocessRuntime(new Context())
      const pty = await localSubprocess.spawnTerminal({ ...userSpec, argv: [...userArgv, '--exec', 'pwd'] })
      let output = ''
      pty.output.on('data', data => { output += data.toString('utf8') })
      const timeout = setTimeout(() => { void pty.terminate() }, 8000)
      try {
        assert.equal((await pty.done).exitCode, 0)
        assert.match(output, /\/dev\/shm/)
      } finally { clearTimeout(timeout); await pty.terminate() }
      const mountType = run(['-d', live, '--exec', 'stat', '-f', '-c', '%T', guestPath])
      assert.equal(mountType, 'tmpfs', 'refuse guest writes unless /dev/shm is RAM-backed')
      assert.equal(run(['-d', live, '--exec', 'readlink', '-f', guestPath]), guestPath)
      const get = (key, args = {}) => handler.fetch(request(`${key}?${new URLSearchParams(args)}`), connection.browserPeer).then(r => r.json())
      const pick = (guest) => handler.fetch(request('pick', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ distro: live, path: guest }) }), connection.browserPeer).then(r => r.json())
      assert.ok((await get('distros')).distros.some(d => d.name === live))
      assert.ok((await get('home', { distro: live })).home.startsWith('/'))
      assert.equal((await get('list', { distro: live, path: guestPath })).target, cwd)
      assert.equal((await pick(guestPath)).target, cwd)
      const mounted = run(['-d', live, '--exec', 'wslpath', '-u', root])
      assert.equal((await get('list', { distro: live, path: mounted })).target.toLowerCase(), root.toLowerCase())
      assert.equal((await pick(mounted)).target.toLowerCase(), root.toLowerCase())

      const shareDir = await mkdtemp(path.join(cwd, 'dsh-ssh-wsl-'))
      try {
        const file = await provider.resolve('live.txt', { cwd: shareDir })
        const policy = { mode: 'workspace-write', workspaceRoot: shareDir }
        const created = await provider.writeText(file, 'first\n', { kind: 'createIfAbsent' }, undefined, policy)
        assert.equal(created.operation, 'create')
        await assert.rejects(provider.writeText(file, 'bad\n', { kind: 'createIfAbsent' }, undefined, policy), { code: 'FS_NOT_OBSERVED' })
        const edited = await provider.editText(file, { oldString: 'first', newString: 'second', replaceAll: false }, { version: created.version }, undefined, policy)
        assert.equal(edited.after, 'second\n')
        await assert.rejects(provider.editText(file, { oldString: 'second', newString: 'bad' }, { version: created.version }, undefined, policy), { code: 'FS_STALE_VERSION' })
        assert.equal(await provider.readText(file), 'second\n')
        assert.deepEqual(await readdir(shareDir), ['live.txt'])
      } finally { await rm(shareDir, { recursive: true, force: true }) }
      console.log('Live WSL pwd, distro/home/UNC/drive picker, real DSH workspace-write guarded create/edit/stale check on tmpfs passed')
    }
    console.log(`DSH ${load('./package.json').version}: real Connection owner gate, TerminalController user/agent PTY plans, SandboxedFileSystem passed`)
  } finally {
    for (const dispose of disposers.reverse()) await dispose?.()
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv[2] === '--probe') {
  // The packaged ConPTY module retains a process handle even after its PTY is terminated.
  // At this point every owned effect and temporary directory has already been joined/removed.
  probe().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
} else {
  test('installed DSH Connection, TerminalController and SandboxedFileSystem in an isolated runtime', {
    skip: (process.platform !== 'win32' || !process.env.DSH_NODE_EXECUTABLE || !process.env.DSH_INSTALL_DIR) && 'needs a Windows DSH runtime',
  }, (t) => {
    const child = spawnSync(process.env.DSH_NODE_EXECUTABLE, [__filename, '--probe'], {
      timeout: 50_000, windowsHide: true, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    assert.ifError(child.error)
    assert.equal(child.status, 0, child.stdout + child.stderr)
    t.diagnostic(child.stdout.trim())
  })
}
