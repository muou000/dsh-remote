import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { registerSsh } from '../index.js'
import { bindWorkspace, unbindWorkspace } from '../lib/binding.js'

async function harness(t) {
  const temp = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-session-'))
  const savedDir = process.env.DSH_SSH_DATA_DIR
  process.env.DSH_SSH_DATA_DIR = path.join(temp, 'data')
  t.after(async () => {
    if (savedDir === undefined) delete process.env.DSH_SSH_DATA_DIR
    else process.env.DSH_SSH_DATA_DIR = savedDir
    await rm(temp, { recursive: true, force: true })
  })
  const project = path.join(temp, 'project')
  const anchor = path.join(temp, 'ops')
  const deploy = { mode: 'deploy', host: 'app', source: 'dist', remoteRoot: '/srv/demo' }
  const remote = { mode: 'remote', host: 'ops', remoteRoot: '/srv/service', service: 'api.service' }
  await mkdir(path.join(project, 'dist'), { recursive: true })
  await mkdir(anchor)
  await writeFile(path.join(project, 'dist', 'index.html'), '<h1>ready</h1>')
  await bindWorkspace(project, deploy)
  await bindWorkspace(anchor, remote)
  const tools = new Map()
  const calls = []
  const policy = { mode: 'workspace-write' }
  registerSsh({ tools: { register: (tool, options) => tools.set(tool.name, { tool, options }) }, sandboxPolicy: { resolve: () => policy } }, {
    inspect: async b => { calls.push(b.host); return { host: b.host, status: 'up' } },
    operate: async (b, args) => { calls.push(b.host); return { host: b.host, action: args.action } },
    publish: async (b, artifact) => { await access(artifact.path); calls.push(b.host); return { host: b.host, release: 'one' } },
  })
  const session = directory => ({ signal: new AbortController().signal, agent: { session: { header: { cwd: directory } } } })
  const call = (name, exec, args = {}) => tools.get(name).tool.execute(args, exec)
  const enabled = async exec => {
    const names = []
    for (const [name, { options }] of tools) if (!options || await options.when(exec)) names.push(name)
    return names
  }
  return { tools, calls, policy, session, call, enabled, project, anchor, temp }
}

test('registered surface is exact to the original session and unbinding revokes admitted tools', async t => {
  const { tools, calls, session, call, enabled, project, anchor, temp } = await harness(t)
  assert.deepEqual(await enabled(session(temp)), ['ssh_binding'])
  const exec = session(anchor)
  exec.agent.cwd = project
  const names = await enabled(exec)
  assert.deepEqual(names, ['ssh_binding', 'ssh_status', 'ssh_ops', 'ssh_restart_service'])
  assert.equal((await call('ssh_status', exec)).host, 'ops')
  await assert.rejects(call('ssh_status', exec, { host: 'other-host' }), /unknown argument host/)
  assert.equal((await call('ssh_ops', exec, { action: 'list' })).action, 'list')
  await assert.rejects(call('ssh_ops', exec, { action: 'restart' }), /list/)
  await assert.rejects(call('ssh_deploy', exec), /纯远程/)
  await assert.rejects(call('ssh_status', { signal: exec.signal }), /DSH/)
  assert.equal((await call('ssh_binding', session(temp))).bound, false)
  const privatePath = path.join(temp, 'keys', 'deploy-identity')
  await bindWorkspace(project, { mode: 'deploy', host: 'app', remoteRoot: '/srv/demo', source: 'dist', connection: { user: 'deploy', port: 2222, identityFile: privatePath } }, { replace: true })
  const visible = await call('ssh_binding', session(project))
  assert.deepEqual(visible.connection, { user: 'deploy', port: 2222 })
  assert.ok(!JSON.stringify(visible).includes('deploy-identity'))
  for (const { tool } of tools.values()) {
    assert.equal(tool.parameters.additionalProperties, false)
    assert.equal('host' in tool.parameters.properties, false)
    assert.equal('workspace' in tool.parameters.properties, false)
  }
  await unbindWorkspace(anchor)
  await assert.rejects(call('ssh_status', exec), /尚未绑定/)
  assert.deepEqual(calls, ['ops', 'ops'])
})

test('password bindings keep secrets outside agent arguments and read credentials only on remote calls', async t => {
  const { project, session, call, calls } = await harness(t)
  await bindWorkspace(project, { mode: 'deploy', host: 'app', source: 'dist', remoteRoot: '/srv/demo', connection: { user: 'deploy', auth: 'password' } }, { replace: true })
  const exec = session(project)
  assert.equal((await call('ssh_binding', exec)).connection.auth, 'password')
  assert.equal((await call('ssh_deploy', exec)).files, 1)
  await assert.rejects(call('ssh_status', exec), /缺少 SSH 登录密码/)
  await assert.rejects(call('ssh_status', exec, { password: 'fixture' }), /unknown argument password/)
  assert.deepEqual(calls, [])
})

test('normal tool calls build, preview and publish only the selected project', async t => {
  const { calls, policy, session, call, enabled, project, anchor } = await harness(t)
  const exec = session(project)
  assert.ok((await enabled(exec)).includes('ssh_deploy'))
  assert.equal((await call('ssh_binding', exec)).source, 'dist')
  const plan = await call('ssh_deploy', exec)
  assert.equal(plan.files, 1)
  assert.deepEqual(calls, [])
  const applied = await call('ssh_deploy', exec, { action: 'apply', digest: plan.digest })
  assert.equal(applied.release, 'one')
  assert.equal(applied.destination, 'app:/srv/demo')
  assert.equal((await call('ssh_restart_service', session(anchor))).host, 'ops')
  policy.mode = 'read-only'
  await assert.rejects(call('ssh_restart_service', session(anchor)), /只读/)
  await assert.rejects(call('ssh_deploy', exec, { action: 'apply', digest: plan.digest }), /只读/)
  assert.deepEqual(calls, ['app', 'ops'])
})
