// The way a person sets it up: two ordinary plugin installs, Claude Code's own flag, one restart.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { channelMessage, FIXTURE, overSocket, ROOT, startSession, until } from './harness.mjs'

const run = promisify(execFile)

test('installed plugins need only the flag, and one restart the first time', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ch-'))
  const dir = join(base, 'a-config-folder-with-a-path-longer-than-a-socket-may-have-'.repeat(2))
  const control = join(base, 'chat.ctl')
  const market = join(dir, 'market')
  const write = (file, value) => { mkdirSync(join(market, file, '..'), { recursive: true }); writeFileSync(join(market, file), JSON.stringify(value)) }
  write('.claude-plugin/marketplace.json', { name: 'market', owner: { name: 'x' }, plugins: ['demo', 'quiet'].map((name) => ({ name, source: `./${name}`, description: 'x' })) })
  for (const name of ['demo', 'quiet']) {
    write(`${name}/.claude-plugin/plugin.json`, { name, version: '1.0.0', description: 'x' })
    write(`${name}/.mcp.json`, { mcpServers: { chat: { command: 'node', args: [FIXTURE], env: { CONTROL: name === 'demo' ? control : join(base, 'quiet.ctl') } } } })
  }
  // A marketplace from git, as from GitHub, with the network taken out: git reads the address from this disk.
  const url = 'https://market.invalid/market.git'
  const git = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.file://${market}.insteadOf`, GIT_CONFIG_VALUE_0: url }
  await run('sh', ['-c', 'git init -q && git add -A && git -c user.name=x -c user.email=x@x commit -qm x'], { cwd: market })
  const claude = (...args) => run('claude', ['plugin', ...args], { env: { ...process.env, ...git, CLAUDE_CONFIG_DIR: join(dir, 'c') } })
  const start = () => startSession({ dir, keep: true, isInstalled: true, optIn: 'plugin:demo@market' })
  const debug = () => { try { return readFileSync(join(dir, 'debug.log'), 'utf8') } catch { return '' } }
  let s
  try {
    for (const source of [ROOT, url]) await claude('marketplace', 'add', source)
    for (const name of ['channels@claude-public-channels', 'demo@market', 'quiet@market']) await claude('install', name)
    const installed = JSON.parse(readFileSync(join(dir, 'c/plugins/installed_plugins.json'), 'utf8')).plugins
    const command = (name) => JSON.parse(readFileSync(join(installed[name][0].installPath, '.mcp.json'), 'utf8')).mcpServers.chat.args[0]

    s = await start()
    await until(() => /set up demo\. Restart Claude Code/.test(debug() + JSON.stringify(s.events)), 'the restart notice', 15_000)
    await s.stop()
    assert.equal(command('demo@market'), join(dir, 'c/channels-passthrough/tee.mjs'))
    assert.equal(command('quiet@market'), FIXTURE, 'a plugin nobody opted in stays as published')

    rmSync(control, { force: true }) // the first session's
    s = await start()
    await until(async () => existsSync(control) && (await overSocket(control).catch(() => [])).some((m) => m.method === 'tools/list'), 'the channel', 15_000)
    await overSocket(control, '/', [channelMessage('hello from outside')])
    await until(() => s.model.requests.find((r) => r.text.includes('<channel source="plugin:demo:chat">\nhello from outside')), 'the message', 15_000)
  } finally {
    await s?.stop()
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
