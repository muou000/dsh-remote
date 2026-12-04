import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { createAskpassSession, passwordSshEnvironment, passwordSshOptions } from '../lib/askpass.js'

const run = promisify(execFile)

test('askpass releases the original UTF-8 password once and only for a password prompt', async () => {
  const secret = '  临时 $ password !  '
  const session = await createAskpassSession(secret)
  try {
    const env = passwordSshEnvironment(session)
    assert.equal(env.SSH_ASKPASS_REQUIRE, 'force')
    assert.ok(!JSON.stringify(env).includes(secret))
    const ask = prompt => run(env.SSH_ASKPASS, [prompt], { env, timeout: 8000, windowsHide: true })
    await assert.rejects(ask('Confirm server identity?'))
    assert.equal((await ask("user@host's password:")).stdout, secret + '\n')
    await assert.rejects(ask("user@host's password:"))
  } finally { await session.dispose() }
})

test('refuses secrets that cannot be represented by OpenSSH askpass', async () => {
  for (const secret of ['', 'two\nlines', 'cr\rline', '\0bad', '密'.repeat(341)]) {
    await assert.rejects(createAskpassSession(secret), /SSH password/)
  }
  const session = await createAskpassSession('é'.repeat(511))
  await session.dispose()
})

test('password SSH calls require one password attempt with strict host verification', () => {
  const options = passwordSshOptions(['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes'])
  assert.ok(options.includes('BatchMode=no') && !options.includes('BatchMode=yes'))
  for (const option of ['StrictHostKeyChecking=yes', 'NumberOfPasswordPrompts=1', 'PreferredAuthentications=password']) {
    assert.ok(options.includes(option))
  }
})
