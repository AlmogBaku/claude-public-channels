// A real Claude Code session, started as the Agent SDK starts it, with a scripted model behind it.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
export const TEE = join(ROOT, 'tee.mjs')
export const FIXTURE = join(ROOT, 'test/fixture-channel.mjs')
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export async function until(check, what, ms = 8000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}
export function overSocket(socketPath, path = '/', body) {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path, method: body ? 'POST' : 'GET' }, (response) => {
      let text = ''
      response.on('data', (c) => (text += c)).on('end', () => resolve(JSON.parse(text)))
    })
    request.on('error', reject).end(body && JSON.stringify(body))
  })
}
export const channelMessage = (content, meta) => ({ method: 'notifications/claude/channel', params: { content, meta } })
export const verdict = (request_id, behavior) => ({ method: 'notifications/claude/channel/permission', params: { request_id, behavior } })

/** `CALL <tool> <json>` in the newest user text makes the model call that tool; the first `SLOW` holds the answer until release(). */
async function startModel() {
  const requests = []
  let release = () => {}
  let hasHeld = false
  const textOf = (message) => (typeof message.content === 'string' ? message.content : message.content.map((b) => b.text ?? '').join('\n'))
  const server = http.createServer((q, r) => {
    let body = ''
    q.on('data', (c) => (body += c)).on('end', async () => {
      if (!q.url.startsWith('/v1/messages') || q.url.includes('count_tokens')) return r.writeHead(q.url.includes('count_tokens') ? 200 : 404, { 'content-type': 'application/json' }).end('{"input_tokens":1}')
      const request = JSON.parse(body)
      // What is new since the model last spoke. Claude Code adds notes of its own after the prompt.
      const fresh = request.messages.slice(request.messages.findLastIndex((m) => m.role === 'assistant') + 1)
      const isMain = (request.tools ?? []).length > 0
      const text = fresh.map(textOf).join('\n')
      if (isMain) requests.push({ text, system: JSON.stringify(request.system), tools: request.tools.map((t) => t.name), all: JSON.stringify(request.messages) })
      const isResult = fresh.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result'))
      const call = isMain && !isResult && /CALL (\S+) (\{.*\})/.exec(text)
      if (isMain && !isResult && !hasHeld && text.includes('SLOW')) { hasHeld = true; await new Promise((resolve) => (release = resolve)) }
      const block = call ? { type: 'tool_use', id: `toolu_${requests.length}${Date.now()}`, name: call[1], input: {} } : { type: 'text', text: '' }
      const delta = call ? { type: 'input_json_delta', partial_json: call[2] } : { type: 'text_delta', text: 'ok' }
      const usage = { input_tokens: 1, output_tokens: 1 }
      r.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const event of [
        { type: 'message_start', message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: request.model, content: [], stop_reason: null, usage } },
        { type: 'content_block_start', index: 0, content_block: block },
        { type: 'content_block_delta', index: 0, delta },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn' }, usage },
        { type: 'message_stop' },
      ]) r.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      r.end()
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, requests, release: () => release(), close: () => { server.closeAllConnections(); server.close() } }
}

/**
 * servers: { name: { env?, plugin? } }, each a fixture channel; `plugin` puts it in a plugin of that name.
 * isInstalled uses the plugins installed in `dir`, instead of loading folders.
 * extraServers and pluginDirs pass real channels through. realModel uses the shell's own sign-in.
 */
export async function startSession({ optIn, flag = '--dangerously-load-development-channels', dir = mkdtempSync(join(tmpdir(), 'ch-')), keep, servers = {}, extraServers = {}, pluginDirs = [], isInstalled, allowed = [], wrapped = true, tools = 'Bash', realModel, extraEnv = {} } = {}) {
  const work = join(dir, 'work')
  mkdirSync(work, { recursive: true })
  mkdirSync(join(dir, 'c'), { recursive: true })
  const mcpServers = { ...extraServers }
  const plugins = isInstalled ? [] : [ROOT, ...pluginDirs]
  const control = (name) => join(dir, `${name}.ctl`)
  for (const [name, { env = {}, plugin }] of Object.entries(servers)) {
    const id = plugin ? `plugin:${plugin}:${name}` : name
    const config = { command: 'node', args: wrapped ? [TEE, id, 'node', FIXTURE] : [FIXTURE], env: { ...env, CONTROL: control(name) } }
    if (!plugin) { mcpServers[name] = config; continue }
    const root = join(dir, `plugin-${plugin}`)
    mkdirSync(join(root, '.claude-plugin'), { recursive: true })
    writeFileSync(join(root, '.claude-plugin/plugin.json'), JSON.stringify({ name: plugin, version: '1.0.0', description: 'x' }))
    writeFileSync(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { [name]: config } }))
    plugins.push(root)
  }
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ mcpServers }))
  const model = await startModel()
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(dir, 'c'), ANTHROPIC_BASE_URL: model.url, ANTHROPIC_API_KEY: 'test', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
  for (const key of Object.keys(env)) if (/^(CLAUDE_CODE_(USE|SESSION|CHILD|ENTRY|MESSAGING|SSE)|CLAUDE_PID|CLAUDECODE|CLAUDE_CHANNELS|AWS_|ANTHROPIC_(MODEL|DEFAULT|SMALL|AUTH))/.test(key)) delete env[key]
  if (realModel) Object.assign(env, process.env, { CLAUDE_CONFIG_DIR: join(dir, 'c') }), delete env.ANTHROPIC_BASE_URL, delete env.ANTHROPIC_API_KEY, delete env.CLAUDE_PID, delete env.CLAUDE_CHANNELS
  if (optIn && !flag) env.CLAUDE_CHANNELS = optIn
  Object.assign(env, extraEnv)
  const child = spawn('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', realModel ?? 'claude-sonnet-5-6', '--setting-sources', isInstalled ? 'user' : '', '--tools', tools, '--allowedTools', ['mcp__none', ...allowed].join(','), '--permission-prompt-tool', 'stdio', '--mcp-config', join(dir, 'mcp.json'), '--debug-file', join(dir, 'debug.log'), ...plugins.flatMap((p) => ['--plugin-dir', p]), ...(optIn && flag ? [flag, ...optIn.split(' ')] : [])], { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] })
  const events = []
  let stderr = ''
  child.stderr.on('data', (c) => (stderr += c))
  createInterface({ input: child.stdout }).on('line', (line) => events.push(JSON.parse(line)))
  const write = (m) => child.stdin.write(`${JSON.stringify(m)}\n`)
  write({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } })
  const session = {
    dir, work, model, events, child,
    stderr: () => stderr,
    say: (content) => write({ type: 'user', message: { role: 'user', content } }),
    interrupt: () => write({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } }),
    push: (name, ...messages) => overSocket(control(name), '/', messages),
    received: (name) => overSocket(control(name)),
    asked: async (name) => (await overSocket(control(name))).filter((m) => m.method?.endsWith('/permission_request')).map((m) => m.params),
    dialogs: () => events.filter((e) => e.type === 'control_request' && e.request.subtype === 'can_use_tool'),
    cancelled: () => events.filter((e) => e.type === 'control_cancel_request').map((e) => e.request_id),
    answer: (dialog, response) => write({ type: 'control_response', response: { subtype: 'success', request_id: dialog.request_id, response } }),
    made: (file) => existsSync(join(work, file)),
    turns: () => events.filter((e) => e.type === 'result').length,
    async stop() {
      if (child.exitCode === null) { child.stdin.end(); child.kill(); await new Promise((resolve) => child.once('exit', resolve)) }
      model.close()
      await sleep(1300)
      if (!keep) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
  try {
    for (const name of Object.keys(servers)) await until(async () => existsSync(control(name)) && (await session.received(name).catch(() => [])).some((m) => m.method === (servers[name].env?.ONE_WAY ? 'notifications/initialized' : 'tools/list')), `${name} to start`)
  } catch (error) { await session.stop(); throw new Error(`${error.message}\n${stderr}`) }
  return session
}
