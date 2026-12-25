// PermissionRequest hook: asks the opted-in channels too. The usual dialog stays open, and Claude Code
// takes the first answer.
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { permissionRequest, runDir } from '../lib/shared.mjs'

const LETTERS = 'abcdefghijkmnopqrstuvwxyz' // no l
let text = ''
for await (const chunk of process.stdin) text += chunk
const event = JSON.parse(text)

const dir = runDir(process.env.CLAUDE_PID)
let sockets = []
try { sockets = readdirSync(dir).filter((name) => name.endsWith('.sock')) } catch {}
const id = Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join('')
const body = JSON.stringify(permissionRequest(id, event.tool_name, event.tool_input))

const ask = (name) => new Promise((resolve, reject) => {
  const request = http.request({ socketPath: join(dir, name), path: '/ask', method: 'POST' }, (response) => {
    let answer = ''
    response.on('data', (chunk) => (answer += chunk)).on('error', reject).on('end', () => {
      const { behavior } = JSON.parse(answer || '{}')
      if (behavior) resolve(behavior)
      else reject(new Error('no relay'))
    })
  })
  request.on('error', reject).end(body)
})

const behavior = await Promise.any(sockets.map(ask)).catch(() => undefined)
if (behavior) {
  const decision = behavior === 'allow' ? { behavior } : { behavior, message: 'The user denied this from a channel.' }
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }))
}
process.exit(0)
