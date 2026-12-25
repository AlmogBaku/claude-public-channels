#!/usr/bin/env node
// tee.mjs <server> <command> [args...]
// Runs a channel's MCP server unchanged between Claude Code and itself. Everything passes through, but
// channel messages and verdicts, which Claude Code drops here, go to the mod and the approval hook.
// <server> is the name /mcp lists: plugin:<plugin>:<server>, or the key in .mcp.json.
import { spawn } from 'node:child_process'
import { mkdirSync, rmSync, rmdirSync } from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { isOptedIn, optedIn, runDir, socketFile } from './lib/shared.mjs'

const MAX_WAITING = 1000
const [server, command, ...args] = process.argv.slice(2)
if (!command) { console.error('usage: tee.mjs <server> <command> [args...]'); process.exit(2) }

// CLAUDE_CHANNELS=none: another session runs the channels. A second copy could take the chat service's one
// connection from it. This one stays up, without tools, because Claude Code leaves out a server that failed.
if (process.env.CLAUDE_CHANNELS === 'none') {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    if (id === undefined || !method) continue
    const answer = method === 'initialize'
      ? { result: { protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: { name: server, version: '0' } } }
      : { error: { code: -32601, message: 'Method not found' } }
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...answer })}\n`)
  }
  process.exit(0)
}

const isListening = isOptedIn(server, await optedIn(process.ppid))
const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], detached: true })
const dir = runDir(process.ppid)
const socket = join(dir, socketFile(server))
const verdicts = new Map()
const askedIds = new Set()
const listCalls = new Set()
let capabilities = {}
let instructions = ''
let isReady = false // Claude Code has this server's tools, so Claude can reply
let isRefused = false // It introduced itself, and not as a channel
let messages = []

const experimental = () => capabilities.experimental ?? {}
const parse = (line) => { try { return JSON.parse(line) } catch { return undefined } }

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = parse(line)
  if (m?.method === 'tools/list') listCalls.add(m.id)
  child.stdin.write(`${line}\n`)
}).on('close', () => { child.stdin.end(); setTimeout(() => end(0), 1000) })

createInterface({ input: child.stdout }).on('line', (line) => {
  const m = parse(line)
  if (m?.method === 'notifications/claude/channel') {
    if (isListening && !isRefused && typeof m.params?.content === 'string') {
      messages.push({ content: m.params.content, meta: m.params.meta ?? {} })
      if (messages.length > MAX_WAITING) messages.shift()
    }
    return
  }
  if (m?.method === 'notifications/claude/channel/permission') {
    const { request_id, behavior } = m.params ?? {}
    if (behavior === 'allow' || behavior === 'deny') verdicts.get(request_id)?.(behavior)
    return
  }
  if (m?.result?.capabilities && m.result.serverInfo) {
    capabilities = m.result.capabilities
    instructions = m.result.instructions ?? ''
    if (!capabilities.tools) isReady = true
    if (!experimental()['claude/channel']) { isRefused = true; messages = [] }
  }
  process.stdout.write(`${line}\n`)
  if (listCalls.delete(m?.id)) isReady = true
})

const service = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => (body += chunk)).on('end', () => {
    if (request.url === '/messages') return response.end(JSON.stringify({ server, instructions, messages: isReady ? messages.splice(0) : [] }))
    if (request.url !== '/ask' || !experimental()['claude/channel'] || !experimental()['claude/channel/permission']) return response.end('{}')
    const params = JSON.parse(body)
    // A repeated id accepts no verdict, or a late answer to one request could approve the other.
    if (askedIds.has(params.request_id)) verdicts.delete(params.request_id)
    else verdicts.set(params.request_id, (behavior) => response.end(JSON.stringify({ behavior })))
    askedIds.add(params.request_id)
    response.on('close', () => verdicts.delete(params.request_id))
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/claude/channel/permission_request', params })}\n`)
  })
})
service.requestTimeout = 0
if (isListening) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  rmSync(socket, { force: true })
  service.listen(socket)
}

let isEnding = false
function end(code) {
  if (isEnding) return
  isEnding = true
  if (isListening) { rmSync(socket, { force: true }); try { rmdirSync(dir) } catch {} }
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  process.exit(code)
}
child.stdin.on('error', () => {})
child.on('error', (error) => { console.error(`${server}: ${error.message}`); end(1) })
child.on('exit', (code) => setImmediate(() => end(code ?? 1)))
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => end(0))
