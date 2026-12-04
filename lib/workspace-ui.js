import { realpath } from 'node:fs/promises'
import { relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { bindRemoteAnchor, bindWorkspace, getBinding, unbindWorkspace, validateBinding } from './binding.js'
import { inspectRemote } from './remote.js'
import { probeHost, trustHost } from './host-trust.js'

const BASE = '/api/dsh-ssh/manage'
const MAX_BODY = 16 * 1024
const problem = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code })

function fields(value, allowed) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw problem(400, 'bad-request', '需要 JSON 对象。')
  }
  if (Object.keys(value).some(key => !allowed.includes(key))) {
    throw problem(400, 'bad-request', '请求中含有未支持的字段。')
  }
}

function bindingFrom(value) {
  fields(value, ['mode', 'host', 'remoteRoot', 'source', 'service', 'connection'])
  if (Object.hasOwn(value, 'connection')) fields(value.connection, ['user', 'port', 'identityFile'])
  try {
    return validateBinding(value)
  } catch (error) {
    throw problem(400, 'invalid-binding', error.message)
  }
}

function checkOrigin(request) {
  const site = request.headers.get('sec-fetch-site')
  const origin = request.headers.get('origin')
  if (site && site !== 'same-origin' && site !== 'none') throw problem(403, 'forbidden', '只接受同源请求。')
  if (origin === null) return
  // DSH authenticates the HTTP Host and Origin, then constructs a Request at
  // http://dsh.internal. Compare the admitted Host rather than that bridge URL.
  let matches = false
  try {
    const url = new URL(origin)
    const host = request.headers.get('host') ?? new URL(request.url).host
    matches = ['https:', 'http:'].includes(url.protocol) && origin === url.origin
      && new URL(`${url.protocol}//${host}`).host === url.host
  } catch { /* an opaque or malformed Origin is refused */ }
  if (!matches) throw problem(403, 'forbidden', '只接受同源请求。')
}

async function readJson(request, signal) {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw problem(415, 'media-type', '请使用 application/json。')
  }
  const tooLarge = () => problem(413, 'too-large', '请求正文超过 16 KiB。')
  if (Number(request.headers.get('content-length')) > MAX_BODY) throw tooLarge()
  const reader = request.body?.getReader()
  if (!reader) throw problem(400, 'bad-request', '缺少 JSON 正文。')
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const chunks = []
    let size = 0
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY) { cancel(); throw tooLarge() }
      chunks.push(value)
    }
    signal.throwIfAborted()
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }
    catch { throw problem(400, 'bad-json', '请求正文需要使用有效的 UTF-8 JSON。') }
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

function workspaceView(workspace, binding) {
  return { id: workspace.id, name: workspace.title, directory: workspace.path, binding }
}

async function readCurrent(workspace) {
  try {
    // Registry paths are canonical. Do not adopt a new symlink where the registered
    // physical directory used to be, even if its destination has a valid binding.
    if (relative(workspace.path, await realpath(workspace.path)) !== '') {
      throw problem(409, 'workspace-unavailable', '该工作区目录已迁移。请在 DSH 中重新添加工作区。')
    }
    return await getBinding(workspace.path)
  } catch (error) {
    if (error.statusCode) throw error
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) {
      throw problem(409, 'workspace-unavailable', '无法访问工作区目录或其绑定记录。')
    }
    throw problem(500, 'binding-unreadable', '读取工作区绑定失败。请检查本机绑定记录。')
  }
}

// Register on a context injected with connection + workspaceRegistry. Exact
// Connection Fetch routes admit only the owner Peer, including on Desktop.
export function registerWorkspaceUi(ctx, { inspect = inspectRemote, probe = probeHost, trust = trustHost } = {}) {
  const registry = ctx.workspaceRegistry
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())

  // Two GUI clients may submit a form based on the same snapshot. Put the
  // check and mutation in the same queue. No network probe runs in this queue.
  let tail = Promise.resolve()
  function mutate(signal, action) {
    const result = tail.then(() => { signal.throwIfAborted(); return action() })
    tail = result.catch(() => {})
    return result
  }

  async function workspaces(_body, signal) {
    const entries = registry.list()
    const rows = []
    for (let left = 0; left < entries.length; left += 8) {
      signal.throwIfAborted()
      rows.push(...await Promise.all(entries.slice(left, left + 8).map(async entry => {
        try { return workspaceView(entry, await readCurrent(entry)) }
        catch (error) { return { ...workspaceView(entry, null), error: error.message } }
      })))
    }
    return { workspaces: rows }
  }

  function change(body, signal, unbind) {
    fields(body, unbind ? ['id', 'expected'] : ['id', 'expected', 'binding'])
    if (typeof body.id !== 'string' || !body.id || body.id.length > 256) throw problem(400, 'bad-request', '请选择已登记的工作区。')
    if (!Object.hasOwn(body, 'expected')) throw problem(400, 'missing-expected', '缺少编辑前的绑定，请刷新工作区列表。')
    const expected = body.expected === null ? null : bindingFrom(body.expected)
    const next = unbind ? null : bindingFrom(body.binding)
    return mutate(signal, async () => {
      const workspace = registry.get(body.id)
      if (!workspace) throw problem(404, 'unknown-workspace', '此工作区已移除，请刷新列表。')
      const current = await readCurrent(workspace)
      signal.throwIfAborted()
      if (registry.get(body.id) !== workspace) throw problem(409, 'conflict', '工作区已更改，请刷新列表。')
      if (!isDeepStrictEqual(current, expected)) throw problem(409, 'conflict', '绑定在编辑期间发生变化，请刷新后重试。')
      if (!isDeepStrictEqual(current, next)) {
        if (unbind) await unbindWorkspace(workspace.path)
        else await bindWorkspace(workspace.path, next, { replace: current !== null })
      }
      return { workspace: workspaceView(workspace, next) }
    })
  }

  function createRemote(body, signal) {
    fields(body, ['name', 'binding'])
    const binding = bindingFrom(body.binding)
    if (binding.mode !== 'remote') throw problem(400, 'invalid-binding', '创建运维工作区时请选择纯远程模式。')
    return mutate(signal, async () => {
      let directory
      try { directory = await bindRemoteAnchor(body.name, binding) }
      catch (error) {
        if (error.message.startsWith('name must')) throw problem(400, 'invalid-name', error.message)
        if (error.message.includes('--replace') || error.message.includes('empty local directory')) {
          throw problem(409, 'conflict', '该名称已用于其他绑定或目录。请更换名称，或在已有工作区中编辑绑定。')
        }
        throw error
      }
      // Once the anchor has been bound, finish registration even if the caller
      // disconnects. The same name and binding can safely retry an interrupted call.
      const reused = registry.list().some(entry => entry.path === directory)
      try {
        const workspace = await registry.create(directory, body.name)
        return { workspace: workspaceView(workspace, binding), reused }
      } catch {
        throw problem(500, 'registration-failed', '绑定已保存，但 DSH 工作区登记失败。请用相同名称和绑定重试。')
      }
    })
  }

  const endpoints = {
    workspaces,
    bind: (body, signal) => change(body, signal, false),
    unbind: (body, signal) => change(body, signal, true),
    remote: createRemote,
    async test(body, signal) {
      fields(body, ['binding'])
      return { status: await inspect(bindingFrom(body.binding), { signal }) }
    },
    probe(body, signal) {
      fields(body, ['binding'])
      return probe(bindingFrom(body.binding), { signal })
    },
    trust(body, signal) {
      fields(body, ['binding', 'challenge', 'fingerprint'])
      if (typeof body.challenge !== 'string' || !body.challenge || typeof body.fingerprint !== 'string' || !body.fingerprint) {
        throw problem(400, 'bad-request', '请核对所显示的主机指纹后再确认。')
      }
      return trust(bindingFrom(body.binding), { challenge: body.challenge, fingerprint: body.fingerprint }, { signal })
    },
  }
  for (const [name, handle] of Object.entries(endpoints)) {
    const method = name === 'workspaces' ? 'GET' : 'POST'
    const response = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })
    ctx.connection.fetch.register({
      path: `${BASE}/${name}`, methods: [method], requestBody: method === 'GET' ? 'buffered' : 'streaming',
      async fetch(request) {
        const signal = AbortSignal.any([lifetime.signal, request.signal])
        try {
          signal.throwIfAborted()
          if (request.method !== method) throw problem(405, 'method', `此接口要求使用 ${method}。`)
          checkOrigin(request)
          const body = method === 'POST' ? await readJson(request, signal) : undefined
          signal.throwIfAborted()
          return response(await handle(body, signal))
        } catch (error) {
          if (signal.aborted) return response({ error: 'cancelled', message: '操作已取消。' }, 499)
          if (Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599) {
            return response({ error: error.code, message: error.message }, error.statusCode)
          }
          if (['test', 'probe', 'trust'].includes(name)) {
            return response({ error: 'connection-failed', message: String(error.message).slice(0, 2048) }, 502)
          }
          return response({ error: 'operation-failed', message: '工作区操作失败，请检查数据目录及注册状态。' }, 500)
        }
      },
    })
  }
}
