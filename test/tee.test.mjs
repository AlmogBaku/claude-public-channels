// The pass-through on its own: to the channel and to Claude Code it must not be noticeable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, test } from 'node:test'
import { runDir, socketFile } from '../lib/shared.mjs'
import { isWrapped, wrap } from '../wrap.mjs'
import { channelMessage, overSocket, ROOT, sleep, TEE, until, verdict } from './harness.mjs'

async function withTee({ experimental, optIn = 'server:hook', command = ['node', join(ROOT, 'test/fixture-channel.mjs')] }, body) {
  const dir = mkdtempSync(join(tmpdir(), 'te-'))
  const env = { ...process.env, CLAUDE_CONFIG_DIR: dir, CONTROL: join(dir, 'c'), CLAUDE_CHANNELS: optIn, ...(experimental && { EXPERIMENTAL: JSON.stringify(experimental) }) }
  const child = spawn('node', [TEE, 'hook', ...command], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = []
  createInterface({ input: child.stdout }).on('line', (line) => lines.push(line))
  const socket = join(runDir(process.pid, env), socketFile('hook'))
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
  const answer = (id) => until(() => lines.map((l) => JSON.parse(l)).find((m) => m.id === id), `answer ${id}`)
  const start = async () => { send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }); await answer(1); await until(() => existsSync(env.CONTROL), 'the control socket') }
  try { await body({ child, lines, socket, send, answer, start, control: env.CONTROL, push: (...m) => overSocket(env.CONTROL, '/', m) }) } finally { child.kill(); await sleep(100); rmSync(dir, { recursive: true, force: true }) }
}

describe('the pass-through', { concurrency: 4 }, () => {
  test('passes everything else through both ways, byte for byte', () => withTee({ command: ['cat'] }, async ({ child, lines }) => {
    const sent = ['{"jsonrpc":"2.0","id":1,  "method":"ping"}', 'not json', '{"method":"notifications/message","params":{"t":"שלום 😀 \\u2028"}}', `{"big":"${'x'.repeat(300_000)}"}`]
    for (const line of sent) child.stdin.write(`${line}\n`)
    await until(() => lines.length === sent.length, 'every line')
    assert.deepEqual(lines, sent)
  }))

  test('keeps messages for the mod until the tools are listed, and hands each over once', () => withTee({}, async ({ lines, socket, send, answer, start, push }) => {
    await start()
    await push(channelMessage('one', { a: '1' }), { method: 'notifications/claude/channel', params: { content: 5 } })
    assert.deepEqual((await overSocket(socket, '/messages')).messages, [])
    send({ id: 2, method: 'tools/list' })
    await answer(2)
    assert.deepEqual((await overSocket(socket, '/messages')).messages, [{ content: 'one', meta: { a: '1' } }])
    assert.deepEqual((await overSocket(socket, '/messages')).messages, [])
    assert.ok(!lines.some((line) => line.includes('claude/channel"') && line.includes('"method"')))
  }))

  for (const [experimental, relays] of [
    [{ 'claude/channel': {}, 'claude/channel/permission': {} }, true],
    [{ 'claude/channel': {}, 'claude/channel/permission': false }, false],
    [{ 'claude/channel': {} }, false],
    [{ 'claude/channel/permission': {} }, false],
  ]) {
    test(`relays approvals: ${relays}, for ${JSON.stringify(experimental)}`, () => withTee({ experimental }, async ({ socket, start, push, control }) => {
      await start()
      const answer = overSocket(socket, '/ask', { request_id: 'abcde' })
      if (!relays) { assert.deepEqual(await answer, {}); return }
      await until(async () => (await overSocket(control)).some((m) => m.method === 'notifications/claude/channel/permission_request'), 'the request')
      await push(verdict('abcde', 'deny'))
      assert.deepEqual(await answer, { behavior: 'deny' })
    }))
  }

  test('an id asked twice accepts no verdict, so a late one cannot approve another call', () => withTee({}, async ({ socket, start, push, control }) => {
    await start()
    const asks = async () => (await overSocket(control)).filter((m) => m.method?.endsWith('/permission_request')).length
    const first = overSocket(socket, '/ask', { request_id: 'abcde' })
    await until(async () => (await asks()) === 1, 'the first request')
    await push(verdict('abcde', 'deny'))
    await first
    let second = 'open'
    overSocket(socket, '/ask', { request_id: 'abcde' }).then((answer) => (second = answer), () => {})
    await until(async () => (await asks()) === 2, 'the second request')
    await push(verdict('abcde', 'allow'))
    await sleep(300)
    assert.equal(second, 'open')
  }))

  test('opens nothing when the session did not opt in', () => withTee({ optIn: 'server:other' }, async ({ socket, start }) => {
    await start()
    assert.equal(existsSync(socket), false)
  }))

  test('only the same user can reach its socket', () => withTee({}, async ({ socket, start }) => {
    await start()
    assert.equal(statSync(join(socket, '..')).mode & 0o777, 0o700)
  }))

  test('ends with the channel, with its exit code, and the channel ends with it', async () => {
    await withTee({ command: ['sh', '-c', 'exit 7'] }, async ({ child }) => {
      assert.equal(await new Promise((resolve) => (child.exitCode === null ? child.once('exit', resolve) : resolve(child.exitCode))), 7)
    })
    await withTee({ command: ['sh', '-c', 'sleep 300 & echo "{\\"pid\\":$!}"; wait'] }, async ({ child, lines }) => {
      const { pid } = JSON.parse(await until(() => lines[0], 'the grandchild'))
      child.kill()
      await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 'the grandchild to end', 3000)
    })
  })
})

test('setting a plugin up changes only its start command, once, and follows the pass-through when it moves', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wr-'))
  const servers = () => JSON.parse(readFileSync(join(dir, '.mcp.json'), 'utf8')).mcpServers
  try {
    mkdirSync(join(dir, '.claude-plugin'))
    writeFileSync(join(dir, '.claude-plugin/plugin.json'), '{"name":"demo"}')
    writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { chat: { command: 'bun', args: ['run', '${CLAUDE_PLUGIN_ROOT}'], env: { A: '1' } }, web: { type: 'http', url: 'https://x' } } }))
    assert.equal(isWrapped(dir), false)
    assert.deepEqual([wrap(dir, '/old/tee.mjs'), wrap(dir, '/old/tee.mjs'), wrap(dir, TEE), wrap(dir, TEE)], [true, false, true, false])
    assert.equal(isWrapped(dir), true)
    assert.deepEqual(servers(), {
      chat: { command: 'node', args: [TEE, 'plugin:demo:chat', 'bun', 'run', '${CLAUDE_PLUGIN_ROOT}'], env: { A: '1' } },
      web: { type: 'http', url: 'https://x' },
    })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
