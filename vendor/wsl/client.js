// Adapted from dsh-wsl-folder v1.1.1, MIT (copyright 2026 lvyuxin).
// DSH loads exactly one browser factory, identified by the bundle's root package name.
window.__ModuleLoader__.load({
  id: 'dsh-ssh',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dshSshWsl'
    const ROUTE = 'api/dsh-ssh/wsl'
    const HOLES = ['sidebar.workspaces.directoryFlow', 'conversation.hero.workspace.directoryFlow', 'workspace.picker.directoryFlow']
    const RECENT_KEY = 'dsh-ssh.wsl.recent'
    const DISTRO_KEY = 'dsh-ssh.wsl.distro'

    const zh = {
      title: '添加工作区',
      chooseHint: '要添加的文件夹在哪里？',
      windows: 'Windows 文件夹',
      windowsDesc: '选择 Windows 主机上的目录',
      newFolder: '新建文件夹',
      folderName: '文件夹名称',
      wsl: 'WSL 文件夹',
      wslDesc: '浏览 WSL 发行版中的 Linux 目录',
      recent: '最近的 WSL 位置',
      wslTitle: '选择 WSL 目录',
      distro: '发行版',
      editPath: '编辑路径',
      back: '返回',
      showHidden: '显示隐藏文件',
      loading: '加载中…',
      empty: '没有子文件夹',
      truncated: '文件夹过多，仅显示前 {count} 个。',
      noDistro: '没有找到 WSL 发行版。请先在 Windows 中安装 WSL。',
      cancel: '取消',
      close: '关闭',
      open: '打开',
      adding: '正在添加…',
      tipTitle: '使用提示',
      tipTerminal: 'WSL 工作区里打开的侧栏终端会直接进入发行版，起始目录就是工作区。',
      tipAgent: 'agent 通过 \\\\wsl.localhost 共享读写文件；需要 Linux 命令时让它调用 wsl.exe。',
      browseHint: '点文件夹进入下一级，点铅笔可直接输入路径，选好后点「打开」。',
      'error.not-found': '目录不存在',
      'error.denied': '没有权限读取这个目录',
      'error.unreadable': '无法读取这个目录',
      'error.wsl-failed': '调用 wsl.exe 失败',
      'error.unsupported': 'Host 不是 Windows，无法使用 WSL',
      'error.network': '无法连接到插件的 Host 路由',
      'error.generic': '出错了',
    }
    const en = {
      title: 'Add workspace',
      chooseHint: 'Where is the folder you want to add?',
      windows: 'Windows folder',
      windowsDesc: 'Choose a directory on the Windows host',
      newFolder: 'New folder',
      folderName: 'Folder name',
      wsl: 'WSL folder',
      wslDesc: 'Browse Linux directories in a WSL distribution',
      recent: 'Recent WSL locations',
      wslTitle: 'Select WSL directory',
      distro: 'Distribution',
      editPath: 'Edit path',
      back: 'Back',
      showHidden: 'Show hidden files',
      loading: 'Loading…',
      empty: 'No subfolders',
      truncated: 'Too many folders; only the first {count} are shown.',
      noDistro: 'No WSL distribution found. Install WSL on Windows first.',
      cancel: 'Cancel',
      close: 'Close',
      open: 'Open',
      adding: 'Adding…',
      tipTitle: 'Tips',
      tipTerminal: 'Sidebar terminals in a WSL workspace open inside the distribution, starting in the workspace.',
      tipAgent: 'The agent reads and writes files through the \\\\wsl.localhost share; ask it to call wsl.exe for Linux commands.',
      browseHint: 'Click a folder to enter it, or the pencil to type a path, then click Open.',
      'error.not-found': 'The directory does not exist',
      'error.denied': 'Permission denied',
      'error.unreadable': 'The directory cannot be read',
      'error.wsl-failed': 'wsl.exe failed',
      'error.unsupported': 'The Host is not Windows; WSL is unavailable',
      'error.network': 'Cannot reach the plugin\'s Host routes',
      'error.generic': 'Something went wrong',
    }

    // Copied from DSH's Modal / Button / Menu primitives and its directory browser dialog.
    const CSS = `
.dwf-root{pointer-events:auto;position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:max(24px,var(--dsh-frame-overlay-top,24px)) 24px}
.dwf-mask{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;backdrop-filter:var(--dsw-mask-blur)}
.dwf-mask:after{content:"";position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);animation:dwf-enter var(--ds-transition-duration,.2s) var(--ds-ease-in-out,ease-in-out)}
.dwf-dialog{box-sizing:border-box;position:relative;z-index:1;display:flex;flex-direction:column;gap:0;width:min(380px,100%);padding:0;overflow:hidden;border:0;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);animation:dwf-enter var(--ds-transition-duration,.2s) var(--ds-ease-in-out,ease-in-out)}
.dwf-dialog:focus{outline:none}
@keyframes dwf-enter{0%{opacity:0}to{opacity:1}}
@media(prefers-reduced-motion:reduce){.dwf-mask:after,.dwf-dialog{animation:none}}
.dwf-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:22px 14px 4px 24px}
.dwf-title{flex:1;min-width:0;margin:0;font-size:16px;line-height:24px;font-weight:510;color:var(--dsw-alias-label-primary)}
.dwf-iconbtn{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;cursor:pointer;color:var(--dsw-alias-label-secondary)}
.dwf-iconbtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dwf-iconbtn:disabled{opacity:.4;cursor:not-allowed}
.dwf-iconbtn:focus-visible,.dwf-item:focus-visible,.dwf-row:focus-visible,.dwf-crumb:focus-visible,.dwf-btn:focus-visible,.dwf-select:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dwf-desc{margin:0;padding:0 24px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.dwf-menu{display:flex;flex-direction:column;padding:12px 16px 12px}
.dwf-item{display:flex;align-items:center;gap:10px;width:100%;min-height:34px;padding:8px;border:none;border-radius:var(--dsw-radius-md);background:transparent;cursor:pointer;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);text-align:left}
.dwf-item:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dwf-item:disabled{opacity:.4;cursor:not-allowed}
.dwf-item-icon{display:inline-flex;flex:none;width:20px;height:20px;align-items:center;justify-content:center;color:var(--dsw-alias-menu-icon,var(--dsw-alias-label-secondary))}
.dwf-item-text{display:flex;flex-direction:column;min-width:0;flex:1}
.dwf-item-title{font-size:14px;line-height:22px;font-weight:500}
.dwf-item-sub,.dwf-item-mono{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwf-item-mono{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dwf-item-tag{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.dwf-label{padding:6px 8px;margin-top:4px;font-size:11px;line-height:15px;color:var(--dsw-alias-label-tertiary)}
.dwf-sep{height:.5px;margin:3px 2px;background:var(--dsw-alias-border-l2)}
.dwf-tip{display:flex;gap:8px;margin:0 24px 20px;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.dwf-tip-icon{flex:none;display:inline-flex;margin-top:1px;color:var(--dsw-alias-label-tertiary)}
.dwf-tip-body{display:flex;flex-direction:column;gap:2px;min-width:0}
.dwf-tip-title{font-weight:500;color:var(--dsw-alias-label-primary)}
.dwf-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwf-error{padding:4px 8px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);word-break:break-word}
.dwf-browser{width:min(680px,100%);height:min(500px,100dvh - 32px);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}
.dwf-bhead{border-bottom:.5px solid var(--dsw-alias-border-l3);display:flex;flex-direction:column;flex:none;gap:8px;padding:16px 14px 8px 24px}
.dwf-titlerow{display:flex;align-items:center;gap:8px;min-height:28px}
.dwf-titlerow .dwf-iconbtn{margin-left:-8px}
.dwf-select{box-sizing:border-box;height:28px;max-width:220px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;cursor:pointer;outline:none}
.dwf-select option{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.dwf-crumbbar{box-sizing:border-box;border-radius:var(--dsw-radius-sm);border:1px solid transparent;display:flex;align-items:center;gap:4px;min-height:24px;margin-left:-9px;padding:0 8px}
.dwf-crumbbar:has(.dwf-editzone:enabled:hover),.dwf-crumbbar:has(.dwf-editzone:focus-visible),.dwf-crumbbar:has(.dwf-pathinput){border-color:var(--dsw-alias-border-l2)}
.dwf-trail{scrollbar-width:none;flex:0 1 auto;display:flex;align-items:center;gap:4px;min-width:0;overflow-x:auto}
.dwf-crumbseat{flex:none;display:inline-flex;align-items:center;gap:4px;min-width:0}
.dwf-crumb{text-overflow:ellipsis;white-space:nowrap;max-width:160px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:none;border:none;padding:0;font-size:13px;font-weight:500;line-height:20px;overflow:hidden}
.dwf-crumb:hover{color:var(--dsw-alias-label-primary)}
.dwf-crumb-last{color:var(--dsw-alias-label-primary)}
.dwf-chev{color:var(--dsw-alias-label-tertiary);flex:none}
.dwf-editzone{cursor:text;background:none;border:none;outline:none;flex:1 0 34px;display:flex;justify-content:flex-end;align-items:center;min-width:34px;height:22px;padding:0;color:var(--dsw-alias-label-tertiary)}
.dwf-editzone:enabled:hover,.dwf-editzone:focus-visible{color:var(--dsw-alias-label-primary)}
.dwf-editzone:disabled{cursor:default;color:var(--dsw-alias-label-caption)}
.dwf-pathinput{box-sizing:border-box;flex:1 1 0;min-width:0;height:22px;padding:0;border:none;outline:none;background:none;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.dwf-content{display:flex;flex-direction:column;flex:1 1 0;min-height:0;padding:16px 16px 16px 24px;position:relative}
.dwf-column{display:flex;flex-direction:column;flex:1 1 0;gap:2px;min-height:0;padding-right:8px;overflow-y:auto}
.dwf-row{border-radius:var(--dsw-radius-sm);text-align:left;cursor:pointer;background:none;border:none;flex:none;display:flex;align-items:center;gap:4px;width:100%;height:28px;padding:4px}
.dwf-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dwf-row:disabled{cursor:default}
.dwf-row-icon{color:var(--dsw-alias-label-secondary);flex:none}
.dwf-row-name{text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1 1 0;color:var(--dsw-alias-label-primary);font-size:13px;font-weight:500;line-height:20px;overflow:hidden}
.dwf-row-hidden .dwf-row-name{color:var(--dsw-alias-label-secondary)}
.dwf-status{padding:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dwf-content .dwf-error{padding:4px}
.dwf-float{position:absolute;bottom:8px;right:16px;padding:2px 8px;background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dwf-foot{border-top:.5px solid var(--dsw-alias-border-l3);flex:none;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:16px 24px}
.dwf-toggle{display:inline-flex;align-items:center;gap:4px;padding:0;border:none;background:none;cursor:pointer;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:13px;font-weight:500;line-height:20px}
.dwf-toggle:hover{color:var(--dsw-alias-label-primary)}
.dwf-toggle[aria-pressed=true]{color:var(--dsw-alias-label-primary)}
.dwf-gap{flex:1 1 0}
.dwf-unc{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dwf-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:36px;min-width:72px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);cursor:pointer;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);background:transparent}
.dwf-btn:disabled{cursor:not-allowed;opacity:.4}
.dwf-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.dwf-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.dwf-btn-outline{border:.5px solid var(--dsw-alias-border-l3)}
.dwf-btn-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
`

    // ── glyphs (original artwork, 16px grid, currentColor) ─────────────────────────
    const svg = (size, ...children) => h('svg', { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true }, ...children)
    const stroke = { stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round' }
    const IconFolder = (size = 16) => svg(size, h('path', { d: 'M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.4 1.5h4.8A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z', ...stroke }))
    const IconTerminal = (size = 16) => svg(size, h('rect', { x: 1.75, y: 2.75, width: 12.5, height: 10.5, rx: 2, ...stroke }), h('path', { d: 'M4.5 6.5 6.5 8l-2 1.5M8.5 10h3', ...stroke }))
    const IconWindows = (size = 16) => svg(size, h('path', { d: 'M2.5 3.8 7 3.2v4.3H2.5zM8.2 3 13.5 2.3v5.2H8.2zM2.5 8.5H7v4.3l-4.5-.6zM8.2 8.5h5.3v5.2L8.2 13z', fill: 'currentColor' }))
    const IconChevron = (size = 14) => svg(size, h('path', { d: 'm6 4 4 4-4 4', ...stroke }))
    const IconBack = (size = 16) => svg(size, h('path', { d: 'm10 4-4 4 4 4', ...stroke }))
    const IconClose = (size = 16) => svg(size, h('path', { d: 'm4 4 8 8M12 4l-8 8', ...stroke }))
    const IconEdit = (size = 14) => svg(size, h('path', { d: 'M10.5 3.2 12.8 5.5 6 12.3 3.3 12.7 3.7 10z', ...stroke }))
    const IconCheck = (size = 14) => svg(size, h('path', { d: 'm3.5 8.5 3 3 6-7', ...stroke }))
    const IconInfo = (size = 14) => svg(size, h('circle', { cx: 8, cy: 8, r: 6, ...stroke }), h('path', { d: 'M8 7.2v3.6M8 5.2v.1', ...stroke }))
    const IconClock = (size = 16) => svg(size, h('circle', { cx: 8, cy: 8, r: 5.75, ...stroke }), h('path', { d: 'M8 5v3.2l2 1.3', ...stroke }))

    // ── small helpers ──────────────────────────────────────────────────────────────
    function createStore() {
      let state = null
      const listeners = new Set()
      return {
        get: () => state,
        set(next) { state = next; for (const listener of [...listeners]) listener() },
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
      }
    }

    function readJson(key, fallback) {
      try {
        const raw = globalThis.localStorage?.getItem(key)
        return raw ? JSON.parse(raw) : fallback
      } catch { return fallback }
    }
    function writeJson(key, value) {
      try { globalThis.localStorage?.setItem(key, JSON.stringify(value)) } catch { /* storage unavailable */ }
    }
    function rememberRecent(entry) {
      const stored = readJson(RECENT_KEY, [])
      const list = (Array.isArray(stored) ? stored : [])
        .filter((item) => item && typeof item.distro === 'string' && typeof item.path === 'string')
        .filter((item) => !(item.distro === entry.distro && item.path === entry.path))
      list.unshift({ distro: entry.distro, path: entry.path })
      writeJson(RECENT_KEY, list.slice(0, 5))
      writeJson(DISTRO_KEY, entry.distro)
    }

    async function getJson(route, params, signal) {
      const query = new URLSearchParams(params || {}).toString()
      return requestJson(`${ROUTE}/${route}${query ? `?${query}` : ''}`, { headers: { accept: 'application/json' }, signal })
    }

    function postJson(route, body, signal) {
      return requestJson(`${ROUTE}/${route}`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body), signal,
      })
    }

    async function requestJson(url, init) {
      let response
      try {
        const send = globalThis.__DSH_TRANSPORT__?.fetch ?? ((url, init) => globalThis.fetch(url, init))
        response = await send(url, init)
      } catch (error) {
        if (error && error.name === 'AbortError') throw error
        throw Object.assign(new Error(String((error && error.message) || error)), { code: 'network' })
      }
      let body = null
      try { body = await response.json() } catch { /* not JSON */ }
      if (body === null || (!response.ok && !body.error)) throw Object.assign(new Error(`HTTP ${response.status}`), { code: 'network' })
      if (body.error) throw Object.assign(new Error(body.message || body.error), { code: body.error })
      return body
    }

    // Page-lifetime caches: reopening the dialog or stepping back lands instantly, and every
    // cached view is revalidated in the background.
    const cache = { distros: null, homes: new Map(), lists: new Map() }
    const listKey = (distro, path) => `${distro}\u0000${path}`
    function fetchDistros(signal) {
      return getJson('distros', {}, signal).then((r) => { signal?.throwIfAborted(); cache.distros = Array.isArray(r.distros) ? r.distros : []; return cache.distros })
    }
    function fetchHome(distro, signal) {
      // Always revalidate: a distribution's default user (and so its home) can change between runs.
      return getJson('home', { distro }, signal).then((r) => { signal?.throwIfAborted(); const home = r.home || '/'; cache.homes.set(distro, home); return home })
    }
    function fetchList(distro, path, signal) {
      return getJson('list', { distro, path }, signal).then((r) => { signal?.throwIfAborted(); cache.lists.set(listKey(distro, r.path), r); return r })
    }
    function preferredDistro(list) {
      const remembered = readJson(DISTRO_KEY, '')
      return (list.find((d) => d.name === remembered) || list.find((d) => d.default) || list[0])?.name ?? ''
    }
    function describeError(t, error) {
      if (!error) return ''
      const key = `error.${error.code || 'generic'}`
      const label = t(key)
      const head = label === key ? t('error.generic') : label
      return error.message && error.message !== head ? `${head} — ${error.message}` : head
    }

    /** Escape closes; Tab stays inside the dialog. */
    function useDialogKeys(ref, onEscape) {
      return (event) => {
        if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); onEscape(); return }
        if (event.key !== 'Tab' || ref.current === null) return
        const focusables = [...ref.current.querySelectorAll('button:not(:disabled),select:not(:disabled),input:not(:disabled),[tabindex="0"]')]
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = ref.current.ownerDocument.activeElement
        if (event.shiftKey && (active === first || active === ref.current)) { event.preventDefault(); last.focus() }
        else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
      }
    }

    function Frame({ className, label, onDismiss, children, cardRef, onKeyDown }) {
      return h('div', { className: 'dwf-root' },
        h('div', { className: 'dwf-mask', onMouseDown: onDismiss }),
        h('div', {
          ref: cardRef, className: `dwf-dialog ${className || ''}`, role: 'dialog', 'aria-modal': true,
          'aria-label': label, tabIndex: -1, onKeyDown,
        }, children))
    }

    // ── hole occupant: bridges the owner's flow conversation into the store ─────────
    let requestSeq = 0
    function FlowBridge(props) {
      const { open, busy, store, hole } = props
      const latest = React.useRef(props)
      latest.current = props
      const token = React.useRef(null)

      React.useEffect(() => {
        if (!open) {
          if (token.current !== null && store.get()?.token === token.current) store.set(null)
          token.current = null
          return
        }
        if (token.current !== null) return
        const mine = ++requestSeq
        token.current = mine
        // If the independently switchable Host row was disabled, drop this occupant. DSH's
        // ordinary picker receives the still-open request and handles it as usual.
        props.recheck().then(enabled => {
          if (enabled && token.current === mine) store.set({ token: mine, hole, busy: !!latest.current.busy, owner: latest })
        })
      }, [open])

      React.useEffect(() => {
        const current = store.get()
        if (current !== null && current.token === token.current && current.busy !== !!busy) store.set({ ...current, busy: !!busy })
      }, [busy])

      React.useEffect(() => () => {
        if (token.current !== null && store.get()?.token === token.current) store.set(null)
        token.current = null
      }, [])
      return null
    }

    // ── overlay ────────────────────────────────────────────────────────────────────
    function PickerOverlay(props) {
      const request = React.useSyncExternalStore(props.store.subscribe, props.store.get, props.store.get)
      if (request === null) return null
      return h(React.Fragment, null,
        h('style', null, CSS),
        h(PickerFlow, { key: request.token, request, t: props.tf, picker: props.picker }))
    }

    function PickerFlow({ request, t, picker }) {
      const [view, setView] = React.useState('choose')
      const [nativeError, setNativeError] = React.useState(null)
      const [picking, setPicking] = React.useState(false)
      const [pickError, setPickError] = React.useState(null)
      const lifetime = React.useRef(null)
      React.useEffect(() => {
        const controller = new AbortController()
        lifetime.current = controller
        return () => controller.abort()
      }, [])
      const owner = request.owner
      const busy = request.busy || picking

      const cancel = () => { if (!busy) owner.current.onCancel() }
      const pickWindows = () => {
        if (picker.kind === 'browse') { setView('windows'); return }
        const signal = lifetime.current.signal
        setView('native')
        setNativeError(null)
        Promise.resolve().then(() => picker.pick()).then((path) => {
          if (signal.aborted) return
          if (path === null || path === undefined) owner.current.onCancel()
          else owner.current.onPicked(path)
        }, (reason) => {
          if (signal.aborted) return
          setView('choose')
          setNativeError(reason instanceof Error ? reason.message : String(reason))
        })
      }
      // The Host decides what to register: a \\wsl.localhost path, or the real Windows path of a
      // folder on a Windows drive mounted into the distribution (/mnt/<drive>/...).
      const pickWsl = (distro, path) => {
        setPicking(true)
        setPickError(null)
        const signal = lifetime.current.signal
        postJson('pick', { distro, path }, signal).then((result) => {
          if (signal.aborted) return
          rememberRecent({ distro, path })
          setPicking(false)
          owner.current.onPicked(result.target)
        }, (reason) => {
          if (signal.aborted) return
          setPicking(false)
          setPickError(reason)
        })
      }
      const errorText = pickError ? describeError(t, pickError) : nativeError

      // The native chooser is a separate window, exactly as with DSH's own button.
      if (view === 'native') return null
      if (view === 'windows') return h(WslBrowser, { t, busy, hostPicker: picker, onBack: () => setView('choose'), onCancel: cancel, onPick: (_, path) => owner.current.onPicked(path) })
      if (view === 'wsl') return h(WslBrowser, { t, busy, pickError: pickError ? describeError(t, pickError) : null, onBack: () => { setPickError(null); setView('choose') }, onCancel: cancel, onPick: pickWsl })
      return h(ChooseDialog, { t, busy, nativeError: errorText, onWindows: pickWindows, onWsl: () => { setPickError(null); setView('wsl') }, onRecent: pickWsl, onCancel: cancel })
    }

    function ChooseDialog({ t, busy, nativeError, onWindows, onWsl, onRecent, onCancel }) {
      const cardRef = React.useRef(null)
      const firstRef = React.useRef(null)
      const recents = React.useMemo(() => {
        const stored = readJson(RECENT_KEY, [])
        return (Array.isArray(stored) ? stored : [])
          .filter((item) => item && typeof item.distro === 'string' && typeof item.path === 'string')
      }, [])
      React.useEffect(() => { (firstRef.current || cardRef.current)?.focus() }, [])
      const item = (key, icon, title, sub, onClick, ref) => h('button', {
        key, ref, type: 'button', className: 'dwf-item', onClick, disabled: busy,
      },
      h('span', { className: 'dwf-item-icon' }, icon),
      h('span', { className: 'dwf-item-text' },
        h('span', { className: 'dwf-item-title' }, title),
        h('span', { className: 'dwf-item-sub' }, sub)))
      return h(Frame, {
        cardRef, label: t('title'), onDismiss: onCancel, onKeyDown: useDialogKeys(cardRef, onCancel),
      },
      h('div', { className: 'dwf-head' },
        h('h2', { className: 'dwf-title' }, t('title')),
        h('button', { type: 'button', className: 'dwf-iconbtn', 'aria-label': t('close'), title: t('close'), onClick: onCancel, disabled: busy }, IconClose())),
      h('p', { className: 'dwf-desc' }, busy ? t('adding') : t('chooseHint')),
      h('div', { className: 'dwf-menu' },
        item('windows', IconWindows(16), t('windows'), t('windowsDesc'), onWindows),
        item('wsl', IconTerminal(18), t('wsl'), t('wslDesc'), onWsl, firstRef),
        nativeError ? h('div', { className: 'dwf-error', role: 'alert' }, nativeError) : null,
        recents.length > 0 ? h('div', { className: 'dwf-sep' }) : null,
        recents.length > 0 ? h('div', { className: 'dwf-label' }, t('recent')) : null,
        recents.map((entry) => h('button', {
          key: `${entry.distro}:${entry.path}`, type: 'button', className: 'dwf-item', disabled: busy,
          title: `${entry.distro}: ${entry.path}`, onClick: () => onRecent(entry.distro, entry.path),
        },
        h('span', { className: 'dwf-item-icon' }, IconClock(14)),
        h('span', { className: 'dwf-item-mono' }, entry.path),
        h('span', { className: 'dwf-item-tag' }, entry.distro)))),
      h('div', { className: 'dwf-tip', role: 'note' },
        h('span', { className: 'dwf-tip-icon' }, IconInfo(14)),
        h('span', { className: 'dwf-tip-body' },
          h('span', { className: 'dwf-tip-title' }, t('tipTitle')),
          h('span', null, t('tipTerminal')),
          h('span', null, t('tipAgent')))))
    }

    // A previous successful listing may stay visible while its replacement is pending or fails.
    // Only confirmed rows can be adopted. Keeping drafts active across blur avoids a stale click.
    function selectionToOpen({ listing, distro, busy, loading, error, editing, folderName }) {
      return listing && listing.distro === distro && !busy && !loading && !error && editing === null && folderName === null
        ? listing : null
    }

    function WslBrowser({ t, busy, pickError, onBack, onCancel, onPick, hostPicker }) {
      const cardRef = React.useRef(null)
      const listRef = React.useRef(null)
      const [folderName, setFolderName] = React.useState(null)
      const [distros, setDistros] = React.useState(hostPicker ? [{ name: 'Windows' }] : cache.distros)
      const [distro, setDistro] = React.useState(() => (hostPicker ? 'Windows' : (cache.distros ? preferredDistro(cache.distros) : '')))
      const [listing, setListing] = React.useState(() => {
        if (hostPicker || !cache.distros) return null
        const d = preferredDistro(cache.distros)
        const home = cache.homes.get(d)
        return home === undefined ? null : cache.lists.get(listKey(d, home)) ?? null
      })
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [showHidden, setShowHidden] = React.useState(false)
      const [editing, setEditing] = React.useState(null) // draft path while the path editor is open
      const inflight = React.useRef(null)

      const begin = () => {
        inflight.current?.abort()
        const controller = new AbortController()
        inflight.current = controller
        setLoading(true)
        setError(null)
        return controller
      }
      const settle = (controller, reason) => {
        if (controller.signal.aborted) return
        setLoading(false)
        if (reason !== undefined) setError(reason)
      }

      const navigate = (name, target) => {
        if (!name) return
        setEditing(null)
        const cached = !hostPicker && cache.lists.get(listKey(name, target))
        if (cached) { setListing(cached); listRef.current?.scrollTo?.(0, 0) }
        const controller = begin()
        const pending = hostPicker
          ? hostPicker.list(target, controller.signal).then(result => ({ ...result, distro: name, target: result.path }))
          : fetchList(name, target, controller.signal)
        pending.then((result) => {
          if (controller.signal.aborted) return
          setListing(result)
          if (!cached) listRef.current?.scrollTo?.(0, 0)
          settle(controller)
        }, (reason) => settle(controller, reason))
      }
      const goHome = (name) => {
        const controller = begin()
        fetchHome(name, controller.signal).then((home) => {
          if (!controller.signal.aborted) navigate(name, home)
        }, (reason) => { if (!controller.signal.aborted) navigate(name, '/'); else settle(controller, reason) })
      }

      React.useEffect(() => {
        cardRef.current?.focus()
        if (hostPicker) {
          navigate('Windows', undefined)
          return () => inflight.current?.abort()
        }
        const controller = begin()
        fetchDistros(controller.signal).then((list) => {
          if (controller.signal.aborted) return
          setDistros(list)
          if (list.length === 0) { settle(controller); return }
          const initial = preferredDistro(list)
          setDistro(initial)
          if (listing !== null && listing.distro === initial) navigate(initial, listing.path)
          else goHome(initial)
        }, (reason) => { setDistros((current) => current ?? []); settle(controller, reason) })
        return () => inflight.current?.abort()
      }, [])

      const changeDistro = (name) => {
        setDistro(name)
        setListing(null)
        setEditing(null)
        goHome(name)
      }

      const entries = listing ? listing.entries.filter((entry) => showHidden || !entry.hidden) : []
      const current = listing !== null && listing.distro === distro ? listing : null
      const selected = selectionToOpen({ listing, distro, busy, loading, error, editing, folderName })
      const segments = current === null ? [] : current.path.split('/').filter(Boolean)

      const submitPath = () => {
        const target = (editing ?? '').trim()
        setEditing(null)
        if (target) navigate(distro, hostPicker || target.startsWith('/') ? target : `/${target}`)
      }

      const createFolder = async () => {
        if (folderName === null || !folderName.trim() || !current || busy || loading) return
        const controller = begin()
        try {
          const path = await hostPicker.create(current.path, folderName.trim())
          if (!controller.signal.aborted) { setFolderName(null); navigate(distro, path) }
        } catch (error) { settle(controller, error) }
      }

      let body
      if (distros === null || (loading && current === null)) body = h('div', { className: 'dwf-status' }, t('loading'))
      else if (distros.length === 0 && !error) body = h('div', { className: 'dwf-status' }, t('noDistro'))
      else if (current === null) body = null
      else if (entries.length === 0) body = h('div', { className: 'dwf-status' }, t('empty'))
      else {
        body = entries.map((entry) => h('button', {
          key: entry.path, type: 'button', disabled: busy, title: entry.name,
          className: `dwf-row${entry.hidden ? ' dwf-row-hidden' : ''}`,
          onClick: () => navigate(distro, entry.path),
        },
        h('span', { className: 'dwf-row-icon' }, IconFolder(16)),
        h('span', { className: 'dwf-row-name' }, entry.name),
        h('span', { className: 'dwf-chev' }, IconChevron(14))))
      }

      const crumbEntries = current?.crumbs ?? [{ name: '/', path: '/' }, ...segments.map((name, i) => ({ name, path: `/${segments.slice(0, i + 1).join('/')}` }))]
      const crumbs = current === null ? null : h('div', { className: 'dwf-trail' },
        crumbEntries.map((crumb, i) => h('span', { key: crumb.path, className: 'dwf-crumbseat' },
          i ? h('span', { className: 'dwf-chev' }, IconChevron(12)) : null,
          h('button', { type: 'button', className: `dwf-crumb${i === crumbEntries.length - 1 ? ' dwf-crumb-last' : ''}`,
            onClick: () => navigate(distro, crumb.path), disabled: busy }, crumb.name))))

      const onKeyDown = useDialogKeys(cardRef, () => {
        if (folderName !== null) { setFolderName(null); cardRef.current?.focus() }
        else if (editing !== null) { setEditing(null); cardRef.current?.focus() } else onCancel()
      })

      return h(Frame, { className: 'dwf-browser', cardRef, label: t(hostPicker ? 'windows' : 'wslTitle'), onDismiss: onCancel, onKeyDown },
        h('div', { className: 'dwf-bhead' },
          h('div', { className: 'dwf-titlerow' },
            h('button', { type: 'button', className: 'dwf-iconbtn', 'aria-label': t('back'), title: t('back'), onClick: onBack, disabled: busy }, IconBack()),
            h('h2', { className: 'dwf-title' }, t(hostPicker ? 'windows' : 'wslTitle')),
            hostPicker ? null : h('select', {
              className: 'dwf-select', value: distro, 'aria-label': t('distro'), title: t('distro'),
              disabled: busy || !distros || distros.length === 0,
              onChange: (event) => changeDistro(event.target.value),
            }, (distros || []).map((d) => h('option', { key: d.name, value: d.name }, d.name))),
            h('button', { type: 'button', className: 'dwf-iconbtn', 'aria-label': t('close'), title: t('close'), onClick: onCancel, disabled: busy }, IconClose())),
          h('div', { className: 'dwf-crumbbar' },
            editing !== null
              ? h('input', {
                className: 'dwf-pathinput', value: editing, spellCheck: false, autoFocus: true, 'aria-label': t('editPath'),
                onChange: (event) => setEditing(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') { event.preventDefault(); submitPath() } },
              })
              : h(React.Fragment, null,
                crumbs,
                h('button', {
                  type: 'button', className: 'dwf-editzone', 'aria-label': t('editPath'), title: t('editPath'),
                  disabled: busy || !distro,
                  onClick: () => setEditing(hostPicker ? (current?.path ?? '') : (current === null || current.path === '/' ? '/' : `${current.path}/`)),
                }, IconEdit(14)))),
          h('p', { className: 'dwf-hint' }, t('browseHint'))),
        h('div', { className: 'dwf-content' },
          error ? h('div', { className: 'dwf-error', role: 'alert' }, describeError(t, error)) : null,
          pickError ? h('div', { className: 'dwf-error', role: 'alert' }, pickError) : null,
          h('div', { ref: listRef, className: 'dwf-column', role: 'list', 'aria-busy': loading }, body),
          current && current.truncated ? h('div', { className: 'dwf-status' }, t('truncated', { count: current.entries.length })) : null,
          loading && current !== null ? h('div', { className: 'dwf-float', role: 'status' }, t('loading')) : null),
        h('div', { className: 'dwf-foot' },
          h('button', {
            type: 'button', className: 'dwf-toggle', 'aria-pressed': showHidden,
            onClick: () => setShowHidden((value) => !value),
          }, showHidden ? IconCheck(14) : null, t('showHidden')),
          hostPicker && current ? (folderName === null
            ? h('button', { type: 'button', className: 'dwf-btn dwf-btn-outline', disabled: busy || loading, onClick: () => setFolderName('') }, t('newFolder'))
            : h('form', { onSubmit: event => { event.preventDefault(); createFolder() } },
              h('input', { autoFocus: true, 'aria-label': t('folderName'), value: folderName, onChange: event => setFolderName(event.target.value) }),
              h('button', { type: 'submit', className: 'dwf-btn dwf-btn-outline', disabled: busy || loading || !folderName.trim() }, t('newFolder')))) : null,
          h('span', { className: 'dwf-gap' }),
          current ? h('span', { className: 'dwf-unc', title: current.target ?? current.unc }, busy ? t('adding') : (current.target ?? current.unc)) : null,
          h('button', { type: 'button', className: 'dwf-btn dwf-btn-outline', onClick: onCancel, disabled: busy }, t('cancel')),
          h('button', {
            type: 'button', className: 'dwf-btn dwf-btn-primary', disabled: !selected,
            onClick: () => selected && onPick(selected.distro, selected.path),
          }, t('open'))))
    }

    return {
      selectionToOpen,
      inject: ['slots', 'locale', 'uiWorkspace', 'remoteAccess'],
      apply(ctx) {
        const tf = ctx.locale.bind(NS)
        ctx.effect(() => {
          const zhDispose = ctx.locale.register(NS, 'zh', zh)
          try {
            const enDispose = ctx.locale.register(NS, 'en', en)
            return () => { enDispose(); zhDispose() }
          } catch (error) { zhDispose(); throw error }
        }, 'dsh-ssh: WSL dictionaries')
        ctx.remoteAccess.whenAccess('directoryPicker/pick', () => {
          const store = createStore()
          const life = new AbortController()
          let activeMode
          let registrations = []
          let checking
          const clear = () => {
            for (const dispose of registrations.reverse()) dispose()
            registrations = []
            activeMode = undefined
            store.set(null)
            cache.distros = null; cache.homes.clear(); cache.lists.clear()
          }
          const mount = (kind) => {
            const picker = {
              kind,
              pick: () => globalThis.__DSH_DIRECTORY_PICKER__ === undefined
                ? ctx.uiWorkspace.pickDirectory() : globalThis.__DSH_DIRECTORY_PICKER__.pick(),
              list: (path, signal) => ctx.uiWorkspace.listDirectory(path, signal),
              create: (path, name) => ctx.uiWorkspace.createDirectory(path, name),
            }
            registrations.push(ctx.slots.inject('shell.overlay', () => ctx.slots.register({
              name: 'shell.overlay', id: 'dsh-ssh.wsl.dialog', inject: () => ({ store, tf, picker }),
            }, PickerOverlay)))
            for (const hole of HOLES) registrations.push(ctx.slots.inject(hole, () => ctx.slots.register({
              name: hole, priority: -10, inject: () => ({ store, hole, recheck }),
            }, FlowBridge)))
            activeMode = kind
          }
          // HTTP, Desktop and mounts behind a prefix use the same document-relative address.
          // The Host may be Linux, disabled, an older version, or unavailable to this Peer.
          const recheck = () => {
            if (life.signal.aborted) return Promise.resolve(false)
            if (checking) return checking
            checking = getJson('capabilities', {}, AbortSignal.any([life.signal, AbortSignal.timeout(5000)])).then(value =>
              value.wsl === true && ['native', 'browse'].includes(value.picker) ? value.picker : undefined,
              () => undefined).then(mode => {
                if (life.signal.aborted) return false
                if (mode !== activeMode) {
                  clear()
                  if (mode) mount(mode)
                }
                return !!mode
              }).finally(() => { checking = undefined })
            return checking
          }
          const onFocus = () => { void recheck().catch(error => ctx.logger?.warn?.('dsh-ssh: WSL picker registration failed', error)) }
          const reset = ctx.on('connection/reset', onFocus)
          window.addEventListener('focus', onFocus)
          onFocus()
          return () => {
            life.abort(); reset(); window.removeEventListener('focus', onFocus); clear()
          }
        })
      },
    }
  },
})
