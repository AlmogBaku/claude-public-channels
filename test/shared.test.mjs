import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clean, isOptedIn, permissionRequest } from '../lib/shared.mjs'

test('CLAUDE_CHANNELS is read as --channels is', () => {
  for (const [server, list, expected] of [
    ['hook', 'server:hook', true], ['hook', 'plugin:a@b server:hook', true], ['hook', 'hook', false], ['hook', 'server:hook2', false],
    ['plugin:tg:tg', 'plugin:tg@official', true], ['plugin:tg:tg', 'plugin:tg', true], ['plugin:tg2:tg', 'plugin:tg@official', false],
    ['plugin:tg:tg', 'server:plugin:tg:tg', false], ['tg', 'plugin:tg@official', false], ['hook', '', false], ['hook', undefined, false],
  ]) assert.equal(isOptedIn(server, list), expected, `${server} in "${list}"`)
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
