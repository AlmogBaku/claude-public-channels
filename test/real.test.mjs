// Published channels, unmodified but for wrap.mjs. Needs network, Bun and a model sign-in, so it runs only with
//   REAL_CHANNELS=<folder> node --test test/real.test.mjs
// where <folder> has `off` (anthropics/claude-plugins-official) and `wa` (rich627/whatsapp-claude-plugin).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test } from 'node:test'
import { ROOT, startSession, TEE, until } from './harness.mjs'

const folder = process.env.REAL_CHANNELS
const wrap = (dir) => { execFileSync('node', [join(ROOT, 'wrap.mjs'), dir]); return dir }

describe('published channels', { skip: !folder, concurrency: 3 }, () => {
  test('fakechat: a person chats with the real model', async () => {
    const s = await startSession({ optIn: 'plugin:fakechat@claude-plugins-official', pluginDirs: [wrap(join(folder, 'off/external_plugins/fakechat'))], allowed: ['mcp__plugin_fakechat_fakechat__reply'], realModel: 'haiku', extraEnv: { FAKECHAT_PORT: '8979' } })
    try {
      const ws = await until(() => new Promise((r) => { const w = new WebSocket('ws://127.0.0.1:8979/ws'); w.onopen = () => r(w); w.onerror = () => r(null) }), 'fakechat', 25_000)
      const shown = []
      ws.onmessage = (m) => shown.push(JSON.parse(m.data).text)
      ws.send(JSON.stringify({ id: 'u1', text: 'Hi! My code word is PAPAYA. Say hello.' }))
      await until(() => shown.length > 0, 'a reply', 20_000)
      const before = shown.length
      ws.send(JSON.stringify({ id: 'u2', text: 'What was my code word?' }))
      await until(() => shown.slice(before).some((t) => /papaya/i.test(t)), 'the code word', 20_000)
      ws.close()
    } finally { await s.stop() }
  })

  test("the reference's two-way webhook: message, reply and approval of the reply", async () => {
    const page = await (await fetch('https://code.claude.com/docs/en/channels-reference.md')).text()
    const source = [...page.matchAll(/```ts [^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]).filter((c) => c.includes('permission_request') && c.includes('Bun.serve')).at(-1)
    const dir = join(folder, 'webhook')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'webhook.ts'), source.replace(/port: 8788/, 'port: 8981'))
    writeFileSync(join(dir, 'package.json'), '{"type":"module","dependencies":{"@modelcontextprotocol/sdk":"^1.0.0","zod":"^4"}}')
    execFileSync('bun', ['install', '--no-summary'], { cwd: dir, stdio: 'ignore' })
    const s = await startSession({ optIn: 'server:webhook', extraServers: { webhook: { command: 'node', args: [TEE, 'webhook', 'bun', join(dir, 'webhook.ts')] } } })
    try {
      const url = 'http://127.0.0.1:8981/'
      const events = await until(() => fetch(`${url}events`).catch(() => null), 'the webhook', 25_000)
      let out = ''
      ;(async () => { for await (const c of events.body) out += new TextDecoder().decode(c) })().catch(() => {})
      const post = (body) => fetch(url, { method: 'POST', headers: { 'X-Sender': 'dev' }, body })
      await until(() => s.model && out.includes('connected'), 'the stream')
      await post('CALL mcp__webhook__reply {"chat_id":"1","text":"two files"}')
      const id = await until(() => /yes ([a-km-z]{5})/.exec(out)?.[1], 'the relayed request')
      assert.match(out, /Claude wants to run mcp__webhook__reply/)
      assert.ok(!out.includes('Reply to 1'))
      assert.equal(await (await post(`yes ${id}`)).text(), 'verdict recorded')
      await until(() => out.includes('Reply to 1: two files'), 'the reply')
    } finally { await s.stop() }
  })

  test('the WhatsApp plugin, not paired: registers, with its tools and its instructions', async () => {
    const dir = wrap(join(folder, 'wa'))
    const s = await startSession({ optIn: 'plugin:whatsapp-channel@any', pluginDirs: [dir], extraEnv: { WHATSAPP_STATE_DIR: join(folder, 'wa-state') } })
    try {
      const log = () => { try { return readFileSync(join(s.dir, 'debug.log'), 'utf8') } catch { return '' } }
      await until(() => /"plugin:whatsapp-channel:whatsapp": (Successfully connected|Connection failed)/.exec(log()), 'the plugin to connect', 30_000)
      s.say('hello')
      const { tools, system, all } = await until(() => s.model.requests[0], 'a request')
      assert.ok(tools.includes('mcp__plugin_whatsapp-channel_whatsapp__reply'), tools.join(' '))
      assert.match(system + all, /## plugin:whatsapp-channel:whatsapp/)
      s.say('CALL Bash {"command":"touch wa.txt"}')
      await until(() => s.dialogs()[0], 'the dialog')
      assert.ok(!/channels.*(hook failed|skipped)/.test(log()))
    } finally { await s.stop() }
  })
})
