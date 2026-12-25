#!/usr/bin/env node
// wrap.mjs <plugin folder>
// Puts tee.mjs in front of the start command of each MCP server in an installed channel plugin.
// Run it again after the plugin updates; on a wrapped plugin it changes nothing.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
const tee = fileURLToPath(new URL('tee.mjs', import.meta.url))
const folder = process.argv[2]
if (!folder) { console.error('usage: wrap.mjs <plugin folder>'); process.exit(2) }
const { name } = JSON.parse(readFileSync(join(folder, '.claude-plugin/plugin.json'), 'utf8'))
const file = join(folder, '.mcp.json')
const config = JSON.parse(readFileSync(file, 'utf8'))
for (const [key, server] of Object.entries(config.mcpServers ?? config)) {
  if (!server.command || server.args?.[0]?.endsWith('/tee.mjs')) continue
  server.args = [tee, `plugin:${name}:${key}`, server.command, ...(server.args ?? [])]
  server.command = 'node'
}
writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
