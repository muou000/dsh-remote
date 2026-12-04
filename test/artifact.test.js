import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { previewArtifact, withArtifact } from '../lib/artifact.js'

const exec = promisify(execFile)
const binding = { mode: 'deploy', source: 'dist', host: 'staging', remoteRoot: '/srv/app' }
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-artifacts-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, 'dist', 'assets'), { recursive: true })
  await writeFile(path.join(root, 'dist', 'assets', 'hello world.txt'), 'hello')
  return root
}

test('plan matches the archive sent, excludes credentials and removes the temporary copy', async t => {
  const root = await fixture(t)
  await writeFile(path.join(root, 'dist', '.env.prod'), 'secret')
  await writeFile(path.join(root, 'dist', '.envrc'), 'export PRIVATE=value')
  const plan = await previewArtifact(root, binding)
  assert.deepEqual([plan.files, plan.bytes, plan.skipped], [1, 5, 2])
  assert.deepEqual(plan.sample, ['assets/hello world.txt'])
  let archive
  await withArtifact(root, binding, plan.digest, undefined, async artifact => {
    archive = artifact.path
    const bytes = await readFile(archive)
    assert.equal(artifact.archiveBytes, bytes.length)
    assert.equal(artifact.archiveSha256, createHash('sha256').update(bytes).digest('hex'))
    const { stdout } = await exec('tar', ['-tf', archive])
    assert.match(stdout, /assets\/hello world.txt/)
    assert.doesNotMatch(stdout, /\.env/)
  })
  await assert.rejects(access(archive), { code: 'ENOENT' })
})

test('a different target or changed contents invalidate preview before the transport runs', async t => {
  const root = await fixture(t)
  const { digest } = await previewArtifact(root, binding)
  for (const target of [{ ...binding, host: 'other' }, { ...binding, remoteRoot: '/srv/new' }, { ...binding, connection: { user: 'ops', port: 2222 } }]) {
    await assert.rejects(withArtifact(root, target, digest, undefined, assert.fail), /预览不一致/)
  }
  await writeFile(path.join(root, 'dist', 'assets', 'hello world.txt'), 'later')
  await assert.rejects(withArtifact(root, binding, digest, undefined, assert.fail), /预览不一致/)
})

test('rejects an escaping junction, a linked file tree, empty output and cancellation', async t => {
  const root = await fixture(t)
  const outside = await mkdtemp(path.join(tmpdir(), 'dsh-ssh-outside-'))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await symlink(outside, path.join(root, 'out'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(previewArtifact(root, { ...binding, source: 'out' }), /链接/)
  await symlink(outside, path.join(root, 'dist', 'out'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(previewArtifact(root, binding), /链接/)
  await mkdir(path.join(root, 'empty'))
  await assert.rejects(previewArtifact(root, { ...binding, source: 'empty' }), /没有可发布/)
  await assert.rejects(previewArtifact(root, binding, AbortSignal.abort()), { name: 'AbortError' })
})
