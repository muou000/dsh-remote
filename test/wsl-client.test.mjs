import assert from 'node:assert/strict'
import { createWslClient } from '../vendor/wsl/client.js'
import { setImmediate as flush } from 'node:timers/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const source = `(${createWslClient.toString()})(require)`
const holes = ['conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow']

// Exercise lazy module registration and lifecycle, without rendering or emulating a browser DOM.
function harness(mode, granted = true) {
  let capability = mode
  const window = new EventTarget(), calls = [], entries = new Map(), dictionaries = new Set(), disposers = []
  const require = id => { assert.equal(id, 'react'); return {} }
  const fetch = async (url, init) => {
    calls.push(url)
    if (typeof capability === 'function') return capability(url, init)
    return capability === null ? new Response('disabled', { status: 404 }) : Response.json({ wsl: true, picker: capability })
  }
  const plugin = vm.runInNewContext(source, { window, URLSearchParams, AbortController, AbortSignal, fetch, require })
  const ctx = {
    effect(setup) { disposers.push(setup()) }, on() { return () => {} },
    locale: { bind: () => key => key, register(ns, language) { const key = ns + '/' + language; dictionaries.add(key); return () => dictionaries.delete(key) } },
    slots: { inject(name, wrap) { return wrap() }, register({ name, ...options }) { entries.set(name, options); return () => entries.delete(name) } },
    remoteAccess: { whenAccess(action, setup) { assert.equal(action, 'directoryPicker/pick'); if (granted) disposers.push(setup()) } },
  }
  plugin.apply(ctx)
  return { calls, entries, dictionaries, plugin, change(next) { capability = next; window.dispatchEvent(new Event('focus')) },
    dispose() { for (const stop of disposers.reverse()) stop() } }
}

test('capability is checked through a document-relative authenticated endpoint before claiming any picker', async () => {
  const h = harness(null)
  try {
    await flush()
    assert.deepEqual(h.calls, ['api/dsh-ssh/wsl/capabilities'])
    assert.equal(h.entries.size, 0)
    h.change('native'); await flush()
    assert.deepEqual([...h.entries.keys()].sort(), [...holes, 'shell.overlay'].sort())
    for (const hole of holes) assert.equal(h.entries.get(hole).priority, -10)
    assert.equal(h.entries.get('shell.overlay').inject().picker.kind, 'native')
    h.change('browse'); await flush()
    assert.equal(h.entries.get('shell.overlay').inject().picker.kind, 'browse')
    h.change(null); await flush(); assert.equal(h.entries.size, 0)
  } finally { h.dispose() }
  assert.equal(h.dictionaries.size, 0)
  const noAccess = harness('native', false)
  try { await flush(); assert.equal(noAccess.calls.length, 0); assert.equal(noAccess.entries.size, 0) }
  finally { noAccess.dispose() }
})

test('an older capability response cannot reinstall picker slots after disposal', async () => {
  let resolve
  const h = harness(() => new Promise(done => { resolve = done }))
  h.dispose(); resolve(Response.json({ wsl: true, picker: 'native' })); await flush()
  assert.equal(h.entries.size, 0)
})

test('Open rejects the old listing during navigation, after failure, during path entry or a distro switch', () => {
  const h = harness(null, false), listing = { distro: 'Ubuntu', path: '/old' }
  const settled = { listing, distro: 'Ubuntu', busy: false, loading: false, error: null, editing: null, folderName: null }
  try {
    assert.equal(h.plugin.selectionToOpen(settled), listing)
    for (const changed of [{ loading: true }, { error: new Error('denied') }, { editing: '/new' }, { editing: '' }, { busy: true }, { folderName: 'new' }, { distro: 'Debian' }, { listing: null }]) {
      assert.equal(h.plugin.selectionToOpen({ ...settled, ...changed }), null)
    }
  } finally { h.dispose() }
})
