// Includes the MIT-licensed upstream path/INI/registry regression cases; see vendor/wsl/LICENSE.
// The default suite has no dependency on WSL, never starts a distro, and isolates all state.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const sandbox = await mkdtemp(join(tmpdir(), 'dsh-ssh-wsl-test-'))
const previousData = process.env.DSH_SSH_DATA_DIR
process.env.DSH_SSH_DATA_DIR = join(sandbox, 'bindings')
const plugin = await import('../vendor/wsl/index.mjs')
after(async () => {
  if (previousData === undefined) delete process.env.DSH_SSH_DATA_DIR
  else process.env.DSH_SSH_DATA_DIR = previousData
  await rm(sandbox, { recursive: true, force: true })
})

test('parseWslUnc accepts both share spellings and normalizes the path', () => {
  assert.deepEqual(plugin.parseWslUnc('\\\\wsl.localhost\\Ubuntu-24.04-E\\home\\me\\proj'), { distro: 'Ubuntu-24.04-E', path: '/home/me/proj' })
  assert.deepEqual(plugin.parseWslUnc('//wsl$/Debian/'), { distro: 'Debian', path: '/' })
  assert.deepEqual(plugin.parseWslUnc('\\\\WSL.LOCALHOST\\Debian'), { distro: 'Debian', path: '/' })
  assert.deepEqual(plugin.parseWslUnc('//wsl.localhost/Debian/home'), { distro: 'Debian', path: '/home' })
  assert.deepEqual(plugin.parseWslUnc('\\\\wsl.localhost\\Debian\\home\\'), { distro: 'Debian', path: '/home' })
  // Namespaced spelling of the same share.
  assert.deepEqual(plugin.parseWslUnc('\\\\?\\UNC\\wsl.localhost\\Debian\\home'), { distro: 'Debian', path: '/home' })
  // `.` / `..` / duplicate separators collapse so a UNC cwd and a Linux path agree.
  assert.deepEqual(plugin.parseWslUnc('\\\\wsl.localhost\\D\\a\\..\\b'), { distro: 'D', path: '/b' })
  assert.deepEqual(plugin.parseWslUnc('\\\\wsl.localhost\\D\\\\a//b'), { distro: 'D', path: '/a/b' })
  assert.deepEqual(plugin.parseWslUnc('\\\\wsl.localhost\\D\\..'), { distro: 'D', path: '/' })
})

test('parseWslUnc rejects anything that is not a valid WSL share path', () => {
  for (const value of [undefined, null, 42, {}, '', 'C:\\Users\\me', '\\\\server\\share\\x', '\\\\wsl.localhost', '\\\\wsl.localhost\\', '\\\\wsl.localhost\\bad!name\\x', '\\\\wsl.localhost\\D!\\x']) {
    assert.equal(plugin.parseWslUnc(value), undefined, `expected undefined for ${String(value)}`)
  }
  // `.`/`..` are legal filename characters but can never name a distribution (path traversal).
  assert.equal(plugin.parseWslUnc('\\\\wsl.localhost\\..\\Windows'), undefined)
  assert.equal(plugin.parseWslUnc('\\\\wsl.localhost\\.\\x'), undefined)
})

test('toUnc builds the share spelling', () => {
  assert.equal(plugin.toUnc('D', '/'), '\\\\wsl.localhost\\D\\')
  assert.equal(plugin.toUnc('D', '/a/b'), '\\\\wsl.localhost\\D\\a\\b')
  assert.equal(plugin.toUnc('D', '/a/b/'), '\\\\wsl.localhost\\D\\a\\b\\')
})

test('decode accepts UTF-8, BOMs and UTF-16LE', () => {
  assert.equal(plugin.decode(Buffer.alloc(0)), '')
  assert.equal(plugin.decode(Buffer.from('plain', 'utf8')), 'plain')
  assert.equal(plugin.decode(Buffer.from('\ufeffplain', 'utf8')), 'plain')
  assert.equal(plugin.decode(Buffer.from('\ufeffplain', 'utf16le')), 'plain')
  // UTF-16LE text with no ASCII has no NUL byte; the BOM still identifies it.
  assert.equal(plugin.decode(Buffer.from('\ufeff中文', 'utf16le')), '中文')
  assert.equal(plugin.decode(undefined), '')
})

// ── /etc/wsl.conf helpers ─────────────────────────────────────────────────────

test('wslConfValue reads one INI key with comments, quotes and case-insensitivity', () => {
  const conf = [
    '# comment',
    '[boot]',
    'systemd=true',
    'command = "echo ; not a comment"',
    '',
    '[User]',
    'Default = "lvyuxin"',
    '[automount]',
    'root = /win/',
  ].join('\r\n')
  assert.equal(plugin.wslConfValue(conf, 'user', 'default'), 'lvyuxin')
  assert.equal(plugin.wslConfValue(conf, 'User', 'Default'), 'lvyuxin')
  assert.equal(plugin.wslConfValue(conf, 'boot', 'command'), 'echo ; not a comment')
  assert.equal(plugin.wslConfValue(conf, 'automount', 'root'), '/win/')
  assert.equal(plugin.wslConfValue(conf, 'boot', 'missing'), undefined)
  assert.equal(plugin.wslConfValue(conf, 'other', 'root'), undefined)
  assert.equal(plugin.wslConfValue('', 'user', 'default'), undefined)
  assert.equal(plugin.wslConfValue(undefined, 'user', 'default'), undefined)
  // The first value of a repeated key within its section is returned.
  assert.equal(plugin.wslConfValue('[user]\ndefault=a\ndefault=b\n', 'user', 'default'), 'a')
})

test('wslConfDefaultUser only reports a non-empty [user] default', () => {
  assert.equal(plugin.wslConfDefaultUser('[boot]\nsystemd=true\n[user]\ndefault=lvyuxin\n'), 'lvyuxin')
  assert.equal(plugin.wslConfDefaultUser('[boot]\ndefault=x\n'), undefined)
  assert.equal(plugin.wslConfDefaultUser('[user]\ndefault=\n'), undefined)
  assert.equal(plugin.wslConfDefaultUser('[user]\ndefault=""\n'), undefined)
  assert.equal(plugin.wslConfDefaultUser(''), undefined)
})

test('wslConfAutomountRoot normalizes to /x/', () => {
  assert.equal(plugin.wslConfAutomountRoot(''), '/mnt/')
  assert.equal(plugin.wslConfAutomountRoot('[automount]\noptions="metadata"\n'), '/mnt/')
  assert.equal(plugin.wslConfAutomountRoot('[automount]\nroot = /\n'), '/')
  assert.equal(plugin.wslConfAutomountRoot('[automount]\nroot=/win\n'), '/win/')
  assert.equal(plugin.wslConfAutomountRoot('[automount]\nroot=/win//\n'), '/win/')
  assert.equal(plugin.wslConfAutomountRoot('[automount]\nroot=mnt\n'), '/mnt/')
})

test('drvfsWindowsPath honors the default and a custom automount root', () => {
  assert.equal(plugin.drvfsWindowsPath('/mnt/d'), 'D:\\')
  assert.equal(plugin.drvfsWindowsPath('/mnt/d/DSHworkarea/x'), 'D:\\DSHworkarea\\x')
  assert.equal(plugin.drvfsWindowsPath('/mnt/d/'), 'D:\\')
  assert.equal(plugin.drvfsWindowsPath('/mnt'), undefined)
  assert.equal(plugin.drvfsWindowsPath('/mntx/c'), undefined)
  assert.equal(plugin.drvfsWindowsPath('/mnt/wsl'), undefined)
  assert.equal(plugin.drvfsWindowsPath('/home/me'), undefined)
  // Custom roots are accepted with or without a trailing/leading separator, and are not prefixes.
  assert.equal(plugin.drvfsWindowsPath('/win/c/Users', '/win'), 'C:\\Users')
  assert.equal(plugin.drvfsWindowsPath('/win/c/Users', '/win//'), 'C:\\Users')
  assert.equal(plugin.drvfsWindowsPath('/win/c', 'win/'), 'C:\\')
  assert.equal(plugin.drvfsWindowsPath('/winner/c', '/win'), undefined)
  assert.equal(plugin.drvfsWindowsPath('/c/Users', '/'), 'C:\\Users')
  assert.equal(plugin.drvfsWindowsPath('/mnt/c/Users', '/'), undefined)
  assert.equal(plugin.drvfsWindowsPath('/win/c/Users', ''), undefined, 'an empty root defaults to /mnt/')
  assert.equal(plugin.drvfsWindowsPath('/mnt/c/Users', undefined), 'C:\\Users')
})

test('passwdHome looks up a user by name or uid', () => {
  const passwd = 'root:x:0:0::/root:/bin/bash\nme:x:1000:1000::/home/me:/bin/bash\nshort:x:1\n'
  assert.equal(plugin.passwdHome(passwd, 'me'), '/home/me')
  assert.equal(plugin.passwdHome(passwd, 0), '/root')
  assert.equal(plugin.passwdHome(passwd, 1000), '/home/me')
  assert.equal(plugin.passwdHome(passwd, 'root'), '/root')
  assert.equal(plugin.passwdHome(passwd, 'nobody'), undefined)
  assert.equal(plugin.passwdHome(passwd, 4242), undefined)
  // A malformed line with fewer than seven fields is ignored.
  assert.equal(plugin.passwdHome(passwd, 'short'), undefined)
  assert.equal(plugin.passwdHome('', 'me'), undefined)
})

test('findFolder matches the remembered folder and its descendants, case-insensitively', () => {
  const remembered = new Map([['d:\\work', { distro: 'Ubuntu', path: '/mnt/d/work', target: 'D:\\work' }]])
  assert.equal(plugin.findFolder(remembered, 'D:\\Work')?.distro, 'Ubuntu')
  assert.equal(plugin.findFolder(remembered, 'D:\\work\\sub\\dir')?.distro, 'Ubuntu')
  assert.equal(plugin.findFolder(remembered, 'D:/work/sub'), plugin.findFolder(remembered, 'D:\\work\\sub'))
  assert.equal(plugin.findFolder(remembered, 'D:\\workshop'), undefined)
  assert.equal(plugin.findFolder(remembered, 'C:\\work'), undefined)
  assert.equal(plugin.findFolder(remembered, 'work'), undefined)
  assert.equal(plugin.findFolder(remembered, undefined), undefined)
  assert.equal(plugin.findFolder(new Map(), 'D:\\work'), undefined)
  // A drive-root pick is remembered as `D:` and still covers everything below it.
  const root = new Map([['d:', { distro: 'Ubuntu', path: '/mnt/d', target: 'D:\\' }]])
  assert.equal(plugin.findFolder(root, 'D:\\anything')?.path, '/mnt/d')
  assert.equal(plugin.findFolder(remembered, 'D:\\'), undefined)
})

test('wslTargetOf resolves UNC workspaces and remembered Windows folders', () => {
  const remembered = new Map([['d:\\work', { distro: 'Ubuntu', path: '/mnt/d/work', target: 'D:\\work' }]])
  assert.deepEqual(plugin.wslTargetOf('D:\\work\\sub', remembered), { distro: 'Ubuntu', cd: 'D:\\work\\sub', path: '/mnt/d/work/sub' })
  assert.deepEqual(plugin.wslTargetOf('D:/work/sub/Deep', remembered), { distro: 'Ubuntu', cd: 'D:\\work\\sub\\Deep', path: '/mnt/d/work/sub/Deep' })
  assert.deepEqual(plugin.wslTargetOf('D:\\work', remembered), { distro: 'Ubuntu', cd: 'D:\\work', path: '/mnt/d/work' })
  assert.deepEqual(plugin.wslTargetOf('\\\\wsl.localhost\\U\\home\\me', remembered), { distro: 'U', cd: '/home/me', path: '/home/me' })
  assert.equal(plugin.wslTargetOf('E:\\other', remembered), undefined)
  assert.equal(plugin.wslTargetOf('D:\\work', new Map()), undefined)
  assert.equal(plugin.wslTargetOf('D:\\work', undefined), undefined)
})


test('parseLxss reads distributions, default flag, version and uid', () => {
  const text = '\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\r\n    DefaultDistribution    REG_SZ    {AAA}\r\n\r\n'
    + 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{aaa}\r\n    DistributionName    REG_SZ    Ubuntu\r\n    Version    REG_DWORD    0x2\r\n    DefaultUid    REG_DWORD    0x3e8\r\n\r\n'
    + 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{bbb}\r\n    DistributionName    REG_SZ    Debian\r\n'
  assert.deepEqual(plugin.parseLxss(text), [
    { name: 'Ubuntu', default: true, version: 2, uid: 1000 },
    { name: 'Debian', default: false, version: 2, uid: 0 },
  ])
  assert.deepEqual(plugin.parseLxss(''), [])
  assert.deepEqual(plugin.parseLxss(undefined ?? ''), [])
  // No default recorded, a bad name, and a default GUID in another case.
  const noDefault = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{ccc}\r\n    DistributionName    REG_SZ    Alpine\r\n    Version    REG_DWORD    0x1\r\n'
  assert.deepEqual(plugin.parseLxss(noDefault), [{ name: 'Alpine', default: false, version: 1, uid: 0 }])
  const badName = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{ddd}\r\n    DistributionName    REG_SZ    bad name\r\n'
  assert.deepEqual(plugin.parseLxss(badName), [])
  const lowerDefault = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\r\n    DefaultDistribution    REG_SZ    {ABC}\r\n\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss\\{abc}\r\n    DistributionName    REG_SZ    Ubuntu\r\n'
  assert.equal(plugin.parseLxss(lowerDefault)[0].default, true)
})

test('wslWriteInternals keeps DSH internals and publishes no-clobber', async () => {
  const base = { marker: 'own' }
  const internals = plugin.wslWriteInternals(base)
  assert.equal(internals.platform, 'linux')
  assert.equal(internals.marker, 'own')
  assert.equal(base.platform, undefined, 'the caller internals are not mutated')
  const directory = await mkdtemp(join(sandbox, 'dsh-wsl-folder-copy-'))
  try {
    const source = join(directory, 'source')
    const destination = join(directory, 'destination')
    await writeFile(source, 'content')
    assert.equal(typeof internals.linkFile, 'function')
    await internals.linkFile(source, destination)
    assert.equal(await readFile(destination, 'utf8'), 'content')
    await assert.rejects(internals.linkFile(source, destination), { code: 'EEXIST' })
    assert.equal(await readFile(destination, 'utf8'), 'content')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
