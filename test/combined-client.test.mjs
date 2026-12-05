import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

// DSH serves the manifest's one classic-script export, not the source modules.
// Register that exact artifact and make sure both features are present in it.
test('published Client entry registers the SSH page even when WSL access is absent', async () => {
  const source = await readFile(new URL(import.meta.resolve('@muou000/dsh-ssh/client')), 'utf8')
  let registration
  const window = { __ModuleLoader__: { load(value) { assert.equal(registration, undefined); registration = value } } }
  vm.runInNewContext(source, { window })
  assert.equal(registration.id, '@muou000/dsh-ssh')
  const client = registration.factory(name => { assert.equal(name, 'react'); return {} })
  const slots = new Map(), access = new Set(), locale = new Set(), stops = []
  client.apply({
    effect(fn) { stops.push(fn()) },
    locale: { register(name) { locale.add(name); return () => {} }, bind: () => key => key },
    slots: {
      inject(_scope, fn) { return fn() },
      register(options) { slots.set(options.name, options); return () => slots.delete(options.name) },
    },
    remoteAccess: { whenAccess(capability, fn) {
      access.add(capability)
      if (capability === 'workspace/create') stops.push(...fn())
    } },
  })
  assert.ok(access.has('directoryPicker/pick'), 'WSL picker still participates independently')
  assert.equal(slots.get('main').key, slots.get('sidebar.panellist').id)
  assert.ok(locale.has('dshSshManager') && locale.has('dshSshWsl'))
  for (const stop of stops.reverse()) stop?.()
  assert.equal(slots.size, 0)
})
