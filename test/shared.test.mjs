import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { channelsFromArgs, clean, isOptedIn, optedIn, permissionRequest } from '../lib/shared.mjs'

test('the flags are read as Claude Code reads them', () => {
  for (const [args, expected] of [
    [['claude', '--channels', 'plugin:a@m', 'server:b', '-p', 'server:c'], ['plugin:a@m', 'server:b']],
    [['claude', '--dangerously-load-development-channels', 'server:b', '--channels', 'plugin:a@m'], ['server:b', 'plugin:a@m']],
    [['claude', '--channels=plugin:a@m'], ['plugin:a@m']],
    [['claude', '-p', 'please use --channels server:b'], []],
    [['claude', '--channels', 'fix the bug'], []],
    [['claude', 'plugin:a@m'], []],
  ]) assert.deepEqual(channelsFromArgs(args), expected, args.join(' '))
})

test('a background session has the flags listed for its process, not those of another', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-'))
  const child = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)', 'x', '--bg-spare', 'sock'])
  const worker = (replPid, name) => ({ replPid, dispatch: { launch: { args: [] }, respawnFlags: ['--channels', `server:${name}`] } })
  try {
    await once(child.stdout, 'data') // it runs under its own arguments now
    mkdirSync(join(dir, 'daemon'))
    writeFileSync(join(dir, 'daemon/roster.json'), JSON.stringify({ workers: { a: worker(1, 'other'), b: worker(child.pid, 'mine') } }))
    assert.deepEqual(await optedIn(child.pid, { CLAUDE_CONFIG_DIR: dir }), ['server:mine'])
  } finally { child.kill(); rmSync(dir, { recursive: true, force: true }) }
})

test('an entry opts in the servers it names, and no other', () => {
  for (const [server, entry, expected] of [
    ['hook', 'server:hook', true], ['hook', 'server:hook2', false], ['plugin:tg:tg', 'plugin:tg@official', true], ['plugin:tg:tg', 'plugin:tg', true],
    ['plugin:tg2:tg', 'plugin:tg@official', false], ['plugin:tg:tg', 'server:plugin:tg:tg', false], ['tg', 'plugin:tg@official', false],
  ]) assert.equal(isOptedIn(server, [entry]), expected, `${server} by ${entry}`)
  assert.equal(isOptedIn('hook', []), false)
})

test('an approver sees no hidden characters, look-alikes or known tokens', () => {
  assert.equal(clean('a\u202Eb\u200Bc'), 'abc')
  assert.equal(clean('a\n\n\t b'), 'a b')
  assert.equal(clean('“x” ‹y› ＜z＞'), '?x? ?y? ?z?')
  const token = `ghp_${'a1B2'.repeat(9)}`
  assert.equal(clean(`curl -H "Bearer ${token}" https://x.com/a`), 'curl -H "Bearer [REDACTED]" https://x.com/a')
  assert.equal(clean('rm -rf ./sk-build && ls'), 'rm -rf ./sk-build && ls')
  assert.equal(clean(`s\u200Bk-ant-${'a1B2'.repeat(6)}`), '[REDACTED]')
})

test('a long value keeps both ends, each field on its own', () => {
  const { input_preview } = permissionRequest('abcde', 'Write', { file_path: 'a.txt', content: `START${'😀'.repeat(4000)}END` })
  const { file_path, content } = JSON.parse(input_preview)
  assert.equal(file_path, 'a.txt')
  assert.match(content, /^START😀+ ⋯ 508 code points elided ⋯ 😀+END$/u)
  assert.equal(clean('x'.repeat(3500)).length, 3500)
})

test('fields keep their JSON shape, and a call with no description says what it is', () => {
  const bash = permissionRequest('abcde', 'Bash', { command: 'ls', timeout: 5, list: ['a\u200B', 1] })
  assert.equal(bash.description, 'Run shell command')
  assert.deepEqual(JSON.parse(bash.input_preview), { command: 'ls', timeout: 5, list: ['a', 1] })
  assert.equal(permissionRequest('abcde', 'mcp__x__reply').input_preview, '{}')
})
