// Adapted from dsh-wsl-folder v1.1.1 (MIT, copyright 2026 lvyuxin).
// See UPSTREAM.md for the pinned revision and DSH 0.2.2-rc.5 integration notes.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isIPv4 } from 'node:net'
import { dataDirectory } from '../../lib/binding.js'
import { dirname, join, posix, win32 } from 'node:path'

export const name = 'dsh-ssh-wsl'

export const ROUTE = '/api/dsh-ssh/wsl'
const UNC_HOST = 'wsl.localhost'
const MAX_ENTRIES = 2000
// A distribution name is one path segment of a UNC share and one argv of `wsl.exe`; `.`/`..` are
// legal characters but can never name a distribution, and would turn the path into traversal.
const DISTRO_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/
const DISTRO_TTL_MS = 30_000
const LXSS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'

export class RouteError extends Error {
  constructor(code, message, status = 200) {
    super(message)
    this.code = code
    this.status = status
  }
}

// ── WSL path helpers ───────────────────────────────────────────────────────────

/** `\\wsl.localhost\D\a\b` or `\\wsl$\D\a\b` (either slash) -> { distro, path: '/a/b' }. */
export function parseWslUnc(value) {
  if (typeof value !== 'string') return undefined
  // Namespaced spellings (`\\?\UNC\wsl.localhost\...`) name the same share.
  const plain = value.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, '\\\\')
  const match = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(?:[\\/](.*))?$/i.exec(plain)
  if (match === null || !DISTRO_NAME.test(match[1])) return undefined
  const rest = (match[2] ?? '').split(/[\\/]+/).filter(Boolean)
  // Collapse `.`/`..`/duplicate separators: a UNC cwd and a Linux path must agree segment for segment.
  return { distro: match[1], path: rest.length === 0 ? '/' : posix.normalize(`/${rest.join('/')}`) }
}

export function toUnc(distro, linuxPath) {
  const rest = linuxPath === '/' ? '' : linuxPath.slice(1).split('/').join('\\')
  return `\\\\${UNC_HOST}\\${distro}\\${rest}`
}

function requireDistro(value) {
  if (typeof value !== 'string' || !DISTRO_NAME.test(value)) {
    throw new RouteError('bad-distro', `invalid distribution name: ${String(value)}`, 400)
  }
  return value
}

function requireLinuxPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || value.includes('\\')) {
    throw new RouteError('bad-path', `invalid Linux path: ${String(value)}`, 400)
  }
  const normalized = posix.normalize(value)
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : '/'
}

function wslExe() {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe')
}

// ── process helpers ────────────────────────────────────────────────────────────

/** wsl.exe prints UTF-16LE unless WSL_UTF8 is honoured; accept both. */
export function decode(buffer) {
  if (!buffer || buffer.length === 0) return ''
  // A UTF-16LE BOM is decisive; text without ASCII (a Chinese-only message, say) has no NUL byte
  // to detect, so the BOM check has to come before the zero-byte heuristic.
  const text = buffer.length >= 2 && buffer[0] === 0xFF && buffer[1] === 0xFE
    ? buffer.toString('utf16le')
    : buffer.includes(0) ? buffer.toString('utf16le') : buffer.toString('utf8')
  return text.replace(/^\uFEFF/, '')
}

function run(file, args, timeout, { raw = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      encoding: 'buffer',
      timeout,
      windowsHide: true,
      env: { ...process.env, WSL_UTF8: '1' },
    }, (error, stdout, stderr) => {
      if (error) {
        const failure = new RouteError('wsl-failed', (decode(stderr) || decode(stdout) || error.message).trim())
        failure.exitCode = typeof error.code === 'number' ? error.code : undefined
        reject(failure)
        return
      }
      resolve(raw ? stdout : decode(stdout))
    })
  })
}

// ── distributions ──────────────────────────────────────────────────────────────

/** Parse `reg query <Lxss> /s`: one subkey per distribution, plus the default's GUID. */
export function parseLxss(text) {
  const defaultGuid = /DefaultDistribution\s+REG_SZ\s+(\{[^}]+\})/i.exec(text)?.[1]?.toLowerCase()
  const distros = []
  for (const block of text.split(/\r?\n(?=HKEY_)/)) {
    const guid = /\\Lxss\\(\{[^}]+\})/i.exec(block)?.[1]?.toLowerCase()
    const distroName = /DistributionName\s+REG_SZ\s+([^\r\n]+)/i.exec(block)?.[1]?.trim()
    if (guid === undefined || distroName === undefined || !DISTRO_NAME.test(distroName)) continue
    const version = Number.parseInt(/\bVersion\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(block)?.[1] ?? '0x2', 16)
    const uid = Number.parseInt(/DefaultUid\s+REG_DWORD\s+(0x[0-9a-f]+)/i.exec(block)?.[1] ?? '0x0', 16)
    distros.push({ name: distroName, default: guid === defaultGuid, version, uid })
  }
  return distros
}

async function distrosFromWslExe() {
  const text = await run(wslExe(), ['-l', '-v'], 20_000)
  const distros = []
  for (const raw of text.split(/\r?\n/)) {
    const match = /^\s*(\*)?\s*(\S+)\s+(\S+)\s+(\d+)\s*$/.exec(raw)
    if (match === null || !DISTRO_NAME.test(match[2])) continue
    distros.push({ name: match[2], default: match[1] === '*', version: Number(match[4]), uid: undefined })
  }
  return distros
}

let distroCache // { at, value: Promise<distro[]> }

function listDistros() {
  if (distroCache !== undefined && Date.now() - distroCache.at < DISTRO_TTL_MS) return distroCache.value
  const value = run(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), ['query', LXSS_KEY, '/s'], 10_000)
    .then(parseLxss)
    .catch(() => [])
    .then((found) => (found.length > 0 ? found : distrosFromWslExe()))
  distroCache = { at: Date.now(), value }
  value.catch(() => { distroCache = undefined })
  return value
}

// ── home directory ─────────────────────────────────────────────────────────────

const homeCache = new Map()

/** INI comment stripping that respects quoted values (`command = "a; b"` keeps the semicolon). */
function stripIniComment(line) {
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char === '"') quoted = !quoted
    else if (!quoted && (char === '#' || char === ';')) return line.slice(0, index)
  }
  return line
}

/** One `key = value` from an INI-style /etc/wsl.conf section, when present. */
export function wslConfValue(text, wantedSection, wantedKey) {
  const sectionWanted = String(wantedSection ?? '').trim().toLowerCase()
  const keyWanted = String(wantedKey ?? '').trim().toLowerCase()
  let section = ''
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = stripIniComment(raw).trim()
    const header = /^\[(.+)\]$/.exec(line)
    if (header !== null) { section = header[1].trim().toLowerCase(); continue }
    const pair = /^([\w.-]+)\s*=\s*"?([^"]*?)"?\s*$/.exec(line)
    if (section === sectionWanted && pair !== null && pair[1].toLowerCase() === keyWanted) return pair[2]
  }
  return undefined
}

/** `[user] default=<name>` from /etc/wsl.conf, when present. */
export function wslConfDefaultUser(text) {
  const user = wslConfValue(text, 'user', 'default')
  return user === undefined || user === '' ? undefined : user
}

/** Normalize an automount root to `/x/`; WSL's default (an empty setting) is `/mnt/`. */
function normalizeAutomountRoot(value) {
  const raw = String(value ?? '').trim()
  if (raw === '') return '/mnt/'
  const trimmed = raw.replace(/\/+$/, '')
  return `${trimmed.startsWith('/') ? '' : '/'}${trimmed}/`.replace(/\/+/g, '/')
}

/** `[automount] root=` from /etc/wsl.conf, normalized to `/x/`; WSL's default is `/mnt/`. */
export function wslConfAutomountRoot(text) {
  const root = wslConfValue(text, 'automount', 'root')
  return normalizeAutomountRoot(root)
}

/**
 * The Windows path behind a drvfs mount: `/mnt/d/a/b` -> `D:\a\b` (with the distribution's
 * automount root). Returns undefined for any other Linux path.
 */
export function drvfsWindowsPath(linuxPath, root = '/mnt/') {
  if (root === null) return undefined
  const escaped = normalizeAutomountRoot(root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`^${escaped}([a-zA-Z])(?:/(.*))?$`).exec(linuxPath)
  if (match === null) return undefined
  const rest = (match[2] ?? '').split('/').filter(Boolean).join('\\')
  return `${match[1].toUpperCase()}:\\${rest}`
}

const confCache = new Map() // distro -> { at, value: Promise<string> }

function wslConf(distro) {
  const cached = confCache.get(distro)
  if (cached !== undefined && Date.now() - cached.at < DISTRO_TTL_MS) return cached.value
  const value = readFile(`${toUnc(distro, '/')}etc\\wsl.conf`, 'utf8').catch(() => '')
  confCache.set(distro, { at: Date.now(), value })
  return value
}

async function automountRoot(distro) {
  const conf = await wslConf(distro)
  if (wslConfValue(conf, 'automount', 'enabled')?.toLowerCase() === 'false') return null
  return wslConfAutomountRoot(conf)
}

export function passwdHome(text, user) {
  for (const line of text.split(/\r?\n/)) {
    const fields = line.split(':')
    if (fields.length < 7) continue
    if (typeof user === 'string' ? fields[0] === user : Number(fields[2]) === user) return fields[5]
  }
  return undefined
}

async function homeFromFiles(distro) {
  const root = toUnc(distro, '/')
  const passwd = await readFile(`${root}etc\\passwd`, 'utf8')
  const conf = await wslConf(distro)
  const user = wslConfDefaultUser(conf)
  if (user !== undefined) return passwdHome(passwd, user)
  const uid = (await listDistros()).find((d) => d.name === distro)?.uid
  return uid === undefined ? undefined : passwdHome(passwd, uid)
}

async function resolveHome(distro) {
  let home
  try {
    home = await homeFromFiles(distro)
  } catch {
    home = undefined
  }
  if (typeof home !== 'string' || !home.startsWith('/')) {
    home = (await run(wslExe(), ['-d', distro, '-e', 'sh', '-c', 'printf %s "$HOME"'], 30_000)).trim()
  }
  return home.startsWith('/') ? requireLinuxPath(home) : '/'
}

function homeOf(distro) {
  let pending = homeCache.get(distro)
  if (pending === undefined) {
    pending = resolveHome(distro)
    homeCache.set(distro, pending)
    pending.catch(() => homeCache.delete(distro))
  }
  return pending
}

// ── listing ────────────────────────────────────────────────────────────────────

function errorCode(error) {
  return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? 'not-found'
    : error?.code === 'EACCES' || error?.code === 'EPERM' ? 'denied'
      : 'unreadable'
}

/** Subdirectory names read through a Windows-visible path (UNC share or drive letter). */
async function namesFromWindows(source) {
  const dirents = await readdir(source, { withFileTypes: true })
  const names = []
  const links = []
  for (const dirent of dirents) {
    if (dirent.isDirectory()) names.push(dirent.name)
    else if (dirent.isSymbolicLink()) links.push(dirent.name)
  }
  // A symlinked directory (or a junction on a Windows drive) counts when it resolves.
  const base = source.endsWith('\\') ? source : `${source}\\`
  const resolved = await Promise.all(links.slice(0, 200).map(async (entry) => {
    try {
      return (await stat(`${base}${entry}`)).isDirectory() ? entry : null
    } catch {
      return null
    }
  }))
  for (const entry of resolved) if (entry !== null) names.push(entry)
  return names
}

/** Subdirectory names read by `find` inside the distribution: slow, but it sees every mount. */
async function namesFromDistribution(distro, linuxPath) {
  const script = '[ -d "$1" ] || exit 3; [ -r "$1" ] && [ -x "$1" ] || exit 4; '
    + 'find -L "$1" -mindepth 1 -maxdepth 1 -type d -printf "%f\\0" 2>/dev/null; exit 0'
  let output
  try {
    output = await run(wslExe(), ['-d', distro, '-e', 'sh', '-c', script, 'sh', linuxPath], 30_000, { raw: true })
  } catch (error) {
    if (error?.exitCode === 3) throw new RouteError('not-found', `${linuxPath}: no such directory`)
    if (error?.exitCode === 4) throw new RouteError('denied', `${linuxPath}: permission denied for the distribution's default user`)
    throw error
  }
  return output.toString('utf8').split('\0').filter((entry) => entry !== '')
}

async function listDirectory(distro, linuxPath) {
  const windowsDrive = drvfsWindowsPath(linuxPath, await automountRoot(distro))
  const target = windowsDrive ?? toUnc(distro, linuxPath)
  let names
  try {
    names = await namesFromWindows(target)
  } catch (error) {
    // The UNC share refuses some mounts (EPERM); the distribution itself can still list them.
    if (windowsDrive !== undefined || errorCode(error) !== 'denied') throw new RouteError(errorCode(error), String(error?.message ?? error))
    names = await namesFromDistribution(distro, linuxPath)
  }
  names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }))
  const entries = names.slice(0, MAX_ENTRIES).map((entry) => ({
    name: entry,
    path: linuxPath === '/' ? `/${entry}` : `${linuxPath}/${entry}`,
    hidden: entry.startsWith('.'),
  }))
  return {
    distro,
    path: linuxPath,
    parent: linuxPath === '/' ? null : posix.dirname(linuxPath),
    target,
    entries,
    truncated: names.length > MAX_ENTRIES,
  }
}

// ── folders picked from WSL that live on a Windows drive ───────────────────────

/** Where the WSL origin of Windows-drive workspaces is remembered (survives restarts). */
function memoryFile() {
  return join(dataDirectory(), 'wsl-folders.json')
}

const folderKey = (windowsPath) => win32.normalize(windowsPath).replace(/\\+$/, '').toLowerCase()

let folders // Map<folderKey, { distro, path, target }>, loaded once
let foldersLoading

/**
 * A remembered Linux path, normalized; undefined when it cannot be trusted. The file lives in
 * <DSH home>, so a hand-edited or stale entry must not smuggle `..`/NUL/backslashes into a
 * terminal's `--cd` argument.
 */
function rememberedLinuxPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0') || value.includes('\\')) return undefined
  const segments = value.split('/').filter(Boolean)
  if (segments.includes('..')) return undefined
  const normalized = posix.normalize(`/${segments.join('/')}`)
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : '/'
}

/** A remembered entry is trusted only when every field has the shape the terminal redirect uses. */
function rememberedEntry(entry) {
  if (typeof entry?.target !== 'string' || !/^[a-zA-Z]:[\\/]/.test(entry.target) || entry.target === '') return undefined
  if (!DISTRO_NAME.test(entry?.distro ?? '')) return undefined
  const path = rememberedLinuxPath(entry?.path)
  return path === undefined ? undefined : { distro: entry.distro, path, target: entry.target }
}

async function loadFolders() {
  if (folders !== undefined) return folders
  // Keep one shared load: assigning the empty map before the read let a second caller see an
  // empty map and overwrite the file with it before the first read finished.
  if (foldersLoading !== undefined) return foldersLoading
  foldersLoading = (async () => {
    const map = new Map()
    try {
      const saved = JSON.parse(await readFile(memoryFile(), 'utf8'))
      for (const raw of Array.isArray(saved?.folders) ? saved.folders : []) {
        const entry = rememberedEntry(raw)
        if (entry !== undefined) map.set(folderKey(entry.target), entry)
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    folders = map
    return map
  })()
  try {
    return await foldersLoading
  } finally {
    foldersLoading = undefined
  }
}

/** One serialized writer: concurrent picks would otherwise race on the temp name and the rename. */
let folderWrite = Promise.resolve()

/** Test seam: remember one Windows-drive folder (production callers reach it through `pick`). */
export async function rememberFolder(entry) {
  const remembered = rememberedEntry(entry)
  if (remembered === undefined) throw new RouteError('bad-path', 'invalid remembered folder', 400)
  const map = await loadFolders()
  const write = folderWrite.catch(() => {}).then(async () => {
    const next = new Map(map).set(folderKey(remembered.target), remembered)
    const file = memoryFile()
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(temp, `${JSON.stringify({ version: 1, folders: [...next.values()] }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await rename(temp, file)
      map.set(folderKey(remembered.target), remembered)
    } finally {
      await rm(temp, { force: true }).catch(() => {})
    }
  })
  folderWrite = write
  return write
}

/** The remembered WSL folder containing `cwd` (the workspace itself or a directory below it). */
export function findFolder(map, cwd) {
  if (typeof cwd !== 'string' || !/^[a-zA-Z]:[\\/]/.test(cwd)) return undefined
  let key = folderKey(cwd)
  for (;;) {
    const hit = map.get(key)
    if (hit !== undefined) return hit
    const parent = win32.dirname(key)
    if (parent === key || parent.length < 3) return map.get(parent.replace(/\\+$/, ''))
    key = parent.replace(/\\+$/, '')
  }
}

async function pick(distro, linuxPath) {
  const windowsDrive = drvfsWindowsPath(linuxPath, await automountRoot(distro))
  const target = windowsDrive ?? toUnc(distro, linuxPath)
  try {
    if (!(await stat(target)).isDirectory()) throw new RouteError('not-found', `${target} is not a directory`)
  } catch (error) {
    if (error instanceof RouteError) throw error
    throw new RouteError(errorCode(error), String(error?.message ?? error))
  }
  if (windowsDrive !== undefined) await rememberFolder({ distro, path: linuxPath, target })
  return { target }
}

// Exact Connection Fetch routes inherit DSH's browser trust, authentication and owner-only
// admission on every carrier. The HTTP waterfall additionally enforces this plugin's local default.
export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false
  const ip = address.toLowerCase().replace(/^::ffff:/, '')
  return ip === '::1' || (isIPv4(ip) && ip.startsWith('127.'))
}

export function localRequestGuard(request, response, next) {
  const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
  if (!pathname.startsWith(`${ROUTE}/`) || isLoopbackAddress(request.socket?.remoteAddress)) return next()
  response.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify({ error: 'forbidden', message: 'WSL browsing is limited to loopback clients' }))
}

const MAX_BODY_BYTES = 4096
async function jsonBody(request) {
  const reader = request.body?.getReader()
  if (!reader) throw new RouteError('bad-request', 'expected a JSON object', 400)
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {})
        throw new RouteError('bad-request', 'the JSON request exceeds 4096 bytes', 413)
      }
      chunks.push(value)
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('expected an object')
    return value
  } catch (error) {
    if (error instanceof RouteError) throw error
    throw new RouteError('bad-request', 'expected a JSON object', 400)
  } finally {
    reader.releaseLock()
  }
}

// Inputs such as /mnt/c must not fall through to the Windows drive if the named distro is absent.
export function createRoutes({ distributions = listDistros, listing = listDirectory, home = homeOf, select = pick, pickerKind = () => 'native' } = {}) {
  async function installed(value) {
    const name = requireDistro(value)
    const match = (await distributions()).find(d => d.name.toLowerCase() === name.toLowerCase())
    if (match === undefined) throw new RouteError('bad-distro', 'distribution is not installed', 404)
    return match.name
  }
  return {
    capabilities: { method: 'GET', handle: () => ({ wsl: true, picker: pickerKind() }) },
    distros: { method: 'GET', handle: async () => ({ distros: (await distributions()).map(({ name, default: preferred, version }) => ({ name, default: preferred, version })) }) },
    home: { method: 'GET', handle: async q => ({ home: await home(await installed(q.get('distro'))) }) },
    list: { method: 'GET', handle: async q => {
      const path = requireLinuxPath(q.get('path') ?? '/')
      return listing(await installed(q.get('distro')), path)
    } },
    pick: { method: 'POST', handle: async (_q, body) => {
      const path = requireLinuxPath(body.path)
      return select(await installed(body.distro), path)
    } },
  }
}

export async function serve(request, route) {
  const headers = { 'cache-control': 'no-store' }
  const json = (value, status = 200) => Response.json(value, { status, headers })
  if (request.method !== route.method) return new Response(null, { status: 405, headers: { ...headers, allow: route.method } })
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin' && site !== 'none') return json({ error: 'forbidden', message: 'cross-site request refused' }, 403)
  if (route.method === 'POST' && !/^application\/json\s*(?:;|$)/i.test(request.headers.get('content-type') ?? '')) {
    return json({ error: 'bad-request', message: 'expected application/json' }, 415)
  }
  try {
    const body = route.method === 'POST' ? await jsonBody(request) : undefined
    request.signal.throwIfAborted()
    return json(await route.handle(new URL(request.url).searchParams, body))
  } catch (error) {
    if (error instanceof RouteError) return json({ error: error.code, message: error.message }, error.status)
    return json({ error: 'internal', message: String(error?.message ?? error) }, 500)
  }
}

const WRAPPED = Symbol.for('dsh-ssh.wsl.wrapped')

/**
 * Replace `owner[key]` with `wrap(original)` and return the restoring disposer. The disposer
 * leaves a later replacement by someone else in place.
 */
export function patchMethod(owner, key, wrap) {
  const original = owner[key]
  if (typeof original !== 'function' || original[WRAPPED] === true) return () => {}
  const own = Object.getOwnPropertyDescriptor(owner, key)
  const replacement = wrap(original)
  replacement[WRAPPED] = true
  owner[key] = replacement
  return () => {
    if (owner[key] !== replacement) return
    if (own) Object.defineProperty(owner, key, own)
    else delete owner[key]
  }
}

/**
 * Where a sidebar terminal for `cwd` should start inside WSL, if anywhere: a `\\wsl.localhost`
 * workspace, or a Windows folder (or a directory below one) that was picked from WSL.
 * `path` is the Linux path passed to wsl.exe --cd, including for custom automount roots.
 */
export function wslTargetOf(cwd, remembered = folders) {
  const unc = parseWslUnc(cwd)
  if (unc !== undefined) return { distro: unc.distro, cd: unc.path, path: unc.path }
  const folder = remembered === undefined ? undefined : findFolder(remembered, cwd)
  if (folder === undefined) return undefined
  const below = win32.normalize(cwd).slice(win32.normalize(folder.target).replace(/\\+$/, '').length)
  const tail = below.split(/[\\/]+/).filter(Boolean).join('/')
  return { distro: folder.distro, cd: win32.normalize(cwd), path: tail ? `${folder.path.replace(/\/+$/, '')}/${tail}` : folder.path }
}

// rc.5 passes both user and sandboxed Agent terminals through spawn(). Only userLaunch()
// prepares a human terminal. Leave its Windows cwd in place: spawnTerminal uses it as process cwd.
export function installTerminalRedirect(ctx, controller) {
  if (process.platform !== 'win32') return () => {}
  if (typeof controller?.userLaunch !== 'function') {
    ctx.logger?.warn?.('dsh-ssh: WSL terminal integration requires TerminalController.userLaunch')
    return () => {}
  }
  return patchMethod(controller, 'userLaunch', original => async function (...args) {
    const launch = await original.apply(this, args)
    if (launch?.info?.origin !== 'user' || launch.info.control !== 'user') return launch
    const cwd = launch.info.cwd
    let target = wslTargetOf(cwd)
    if (!target && typeof cwd === 'string' && /^[a-z]:[\\/]/i.test(cwd)) {
      // Wait for a cold map only when resolving a Windows-drive workspace.
      try { target = wslTargetOf(cwd, await loadFolders()) }
      catch (error) { ctx.logger?.warn?.(`dsh-ssh: cannot read WSL folder origins: ${error.message}`) }
    }
    if (!target) return launch
    const path = wslExe()
    const argv = [path, '-d', target.distro, '--cd', target.path]
    const title = `WSL · ${target.distro}`
    return { ...launch, argv, info: { ...launch.info, title, shell: { name: title, path, args: argv.slice(1) } } }
  })
}

// ── agent writes on the WSL share ──────────────────────────────────────────────

/**
 * Publication primitives for one write whose target is on WSL's 9P share. `platform: 'linux'`
 * selects DSH's POSIX publication (rename over the file) instead of the Windows DACL copy and
 * ReplaceFileW, which the share rejects; an exclusive copy stands in for the hard link that
 * publishes a new file, keeping its no-clobber result (EEXIST when someone created the file first).
 */
export function wslWriteInternals(base = {}) {
  return {
    ...base,
    platform: 'linux',
    linkFile: (source, destination) => copyFile(source, destination, fsConstants.COPYFILE_EXCL),
  }
}

/**
 * The prototype that implements DSH's local filesystem writes: the nearest one on the chain that
 * owns `writeText`, `editText` and the per-target `withLock`. Subclasses (the sandboxed filesystem)
 * reach it through `super`, so one patch serves every instance in the process.
 */
export function findLocalFileSystemProto(fs) {
  for (let proto = Object.getPrototypeOf(fs ?? {}); proto !== null && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    const own = (key) => typeof Object.getOwnPropertyDescriptor(proto, key)?.value === 'function'
    if (own('writeText') && own('editText') && own('withLock')) return proto
  }
  return undefined
}

/** Only repair an address under the same WSL share as the operation's working directory.
 * A real Windows directory named C:\wsl.localhost on a native workspace remains a native path. */
export function repairWslSpelling(value, cwd) {
  const workspace = parseWslUnc(cwd)
  if (!workspace || typeof value !== 'string') return value
  const match = /^(?:[a-z]:)?[\\/](wsl\.localhost|wsl\$)[\\/]([^\\/]+)([\\/].*)?$/i.exec(value)
  if (!match || match[2].toLowerCase() !== workspace.distro.toLowerCase()) return value
  return `\\\\${match[1]}\\${match[2]}${match[3] ?? ''}`
}

export function installWslPathRepair(ctx, fs) {
  if (process.platform !== 'win32') return () => {}
  const proto = findLocalFileSystemProto(fs)
  if (!proto) return () => {}
  const restores = ['resolve', 'lstat'].map(key => patchMethod(proto, key, original => function (path, opts, ...rest) {
    return original.call(this, repairWslSpelling(path, opts?.cwd ?? this.config?.cwd), opts, ...rest)
  }))
  return () => { for (const restore of restores.reverse()) restore() }
}

export function installWslWriteSupport(ctx, fs) {
  if (process.platform !== 'win32') return () => {}
  const proto = findLocalFileSystemProto(fs)
  if (proto === undefined) {
    ctx.logger?.warn?.('dsh-ssh: the filesystem provider is not DSH\'s local filesystem; WSL write support is off')
    return () => {}
  }
  // A per-call view of the instance: only `internals` differs, and every other member (locks,
  // config) still resolves to the real instance through the prototype.
  const onShare = (self, target) => (parseWslUnc(target?.targetKey) === undefined
    ? self
    : Object.create(self, { internals: { value: wslWriteInternals(self.internals), configurable: true, writable: true } }))
  // moveFile publishes its destination. The sandbox subclass checks both paths before super.
  const restores = ['writeText', 'editText', 'patchText', 'moveFile'].map(key =>
    patchMethod(proto, key, original => function (...args) {
      return original.apply(onShare(this, args[key === 'moveFile' ? 1 : 0]), args)
    }))
  return () => { for (const restore of restores.reverse()) restore() }
}

// ── plugin ─────────────────────────────────────────────────────────────────────

export const inject = ['connection']

export function apply(ctx, config = {}) {
  if (process.platform !== 'win32') return
  if (config.remote !== true) ctx.on('connection/request', localRequestGuard)
  let picker = null
  ctx.inject(['directoryPicker'], inner => {
    inner.effect(() => {
      picker = inner.directoryPicker.capability().kind
      return () => { picker = null }
    }, 'dsh-ssh: picker capability')
  })
  const routes = createRoutes({ pickerKind: () => picker })
  for (const [key, route] of Object.entries(routes)) {
    ctx.connection.fetch.register({
      path: `${ROUTE}/${key}`, methods: [route.method], requestBody: route.method === 'GET' ? 'buffered' : 'streaming',
      fetch: request => serve(request, route),
    })
  }
  if (config.terminal !== false) {
    ctx.inject(['terminalController'], inner => {
      inner.effect(() => installTerminalRedirect(inner, inner.terminalController), 'dsh-ssh: WSL user terminals')
    })
  }
  if (config.write !== false || config.paths !== false) {
    ctx.inject(['fs'], inner => {
      if (config.write !== false) inner.effect(() => installWslWriteSupport(inner, inner.fs), 'dsh-ssh: WSL file publication')
      if (config.paths !== false) inner.effect(() => installWslPathRepair(inner, inner.fs), 'dsh-ssh: WSL workspace path resolution')
    })
  }
}
