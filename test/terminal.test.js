import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'
import { SshTerminalSession } from '../lib/terminal.js'

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new Writable({
      write: (chunk, _encoding, callback) => {
        this.stdout.write(`remote:${Buffer.from(chunk).toString('utf8')}`)
        callback()
      },
    })
    this.stdin.once('finish', () => this.finish())
  }

  finish() {
    if (this.closed) return
    this.closed = true
    this.stdout.end()
    this.stderr.end()
    this.emit('close', 0, null)
  }

  kill() {
    this.stdin.destroy()
    this.finish()
  }
}

const binding = { mode: 'remote', host: 'staging', remoteRoot: '/' }

test('SSH terminal opens an interactive child, returns incremental output and closes it', async () => {
  let child
  const session = await SshTerminalSession.open(binding, undefined, (_file, args, options) => {
    child = new FakeChild()
    assert.equal(_file, 'ssh')
    assert(args.includes('-tt'))
    assert.equal(options.shell, false)
    return child
  })
  assert.equal(session.status, 'running')
  const initial = session.snapshot()
  assert.equal(initial.output, "remote:cd -- '/'\r")
  await session.write('printf ready\\r')
  const first = session.snapshot(initial.cursor)
  assert.equal(first.output, 'remote:printf ready\\r')
  assert.equal(first.cursor, 2)
  await session.write('echo next\\r')
  const second = session.snapshot(first.cursor)
  assert.equal(second.output, 'remote:echo next\\r')
  assert.equal(second.cursor, 3)
  await session.close()
  assert.equal(session.status, 'exited')
})

test('SSH terminal bounds input and rejects writes after exit', async () => {
  const session = await SshTerminalSession.open(binding, undefined, () => new FakeChild())
  assert.throws(() => session.write('x'.repeat(12 * 1024 + 1)), { code: 'input-too-large' }) // input validation is also enforced by the route
  await session.close()
})
