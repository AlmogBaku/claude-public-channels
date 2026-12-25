#!/usr/bin/env node
// wrap.mjs <plugin folder>
// Puts the pass-through in front of the start command of each MCP server in a plugin's folder.
// The mod does this by itself for an installed plugin; run it for one you load from your own folder.
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const isPassThrough = (server) => server.command === 'node' && server.args?.[0]?.endsWith('/tee.mjs')
const serversOf = (folder) => { const config = JSON.parse(readFileSync(join(folder, '.mcp.json'), 'utf8')); return Object.values(config.mcpServers ?? config) }
export const isWrapped = (folder) => serversOf(folder).every((server) => !server.command || isPassThrough(server))

/** Whether anything changed: a plugin already set up stays as it is. */
export function wrap(folder, tee) {
  const { name } = JSON.parse(readFileSync(join(folder, '.claude-plugin/plugin.json'), 'utf8'))
  const file = join(folder, '.mcp.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  let isChanged = false
  for (const [key, server] of Object.entries(config.mcpServers ?? config)) {
    if (!server.command) continue
    if (isPassThrough(server) && server.args[0] === tee) continue
    if (isPassThrough(server)) server.args[0] = tee
    else {
      server.args = [tee, `plugin:${name}:${key}`, server.command, ...(server.args ?? [])]
      server.command = 'node'
    }
    isChanged = true
  }
  if (isChanged) {
    writeFileSync(`${file}.new`, `${JSON.stringify(config, null, 2)}\n`)
    renameSync(`${file}.new`, file)
  }
  return isChanged
}

if (process.argv[1]?.endsWith('/wrap.mjs')) {
  console.log(wrap(process.argv[2], fileURLToPath(new URL('tee.mjs', import.meta.url))) ? 'Set up. Restart Claude Code.' : 'Already set up.')
}
