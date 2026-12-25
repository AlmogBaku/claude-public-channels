// A channel's MCP server under a test's control, over the unix socket CONTROL. No dependencies.
import http from 'node:http'
import { createInterface } from 'node:readline'
const experimental = JSON.parse(process.env.EXPERIMENTAL ?? '{"claude/channel":{},"claude/channel/permission":{}}')
const received = []
const write = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`)
const tool = { name: 'reply', description: 'Send a message back', inputSchema: { type: 'object', properties: { chat_id: { type: 'string' }, text: { type: 'string' } }, required: ['text'] } }
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  received.push(m)
  if (m.method === 'initialize') {
    if (process.env.EARLIEST) write({ method: 'notifications/claude/channel', params: { content: process.env.EARLIEST } })
    write({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { ...(process.env.ONE_WAY ? {} : { tools: {} }), experimental }, serverInfo: { name: 'fixture', version: '1' }, instructions: 'FIXTURE-INSTRUCTIONS: answer with the reply tool.' } })
    if (process.env.EARLY) write({ method: 'notifications/claude/channel', params: { content: process.env.EARLY } })
  } else if (m.method === 'tools/list') write({ id: m.id, result: { tools: [tool] } })
  else if (m.method === 'tools/call') write({ id: m.id, result: { content: [{ type: 'text', text: 'sent' }] } })
  else if (m.id !== undefined) write({ id: m.id, error: { code: -32601, message: 'Method not found' } })
}).on('close', () => process.exit(0))
http.createServer((q, r) => {
  let body = ''
  q.on('data', (c) => (body += c)).on('end', () => { if (body) for (const m of JSON.parse(body)) write(m); r.end(JSON.stringify(received)) })
}).listen(process.env.CONTROL)
