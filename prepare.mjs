#!/usr/bin/env node
// prepare.mjs <Claude Code process id>
// At each session start: finds the channels the session opted in, and puts the pass-through in front of the
// start command of each that is a plugin. Prints what the mod needs to know, as JSON.
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { argsOf, configDir, optedIn, runDir } from './lib/shared.mjs'
import { isWrapped, wrap } from './wrap.mjs'

const pid = process.argv[2]
const channels = [...new Set(await optedIn(pid))]
const changed = []
const missing = []
const manual = []
const read = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return undefined } }
const hasServers = (folder) => existsSync(join(folder, '.mcp.json'))

if (channels.length > 0) {
  // The mod's own folder changes with each version of it, and a wrapped plugin must keep working.
  const home = join(configDir(), 'channels-passthrough')
  mkdirSync(join(home, 'lib'), { recursive: true })
  for (const file of ['tee.mjs', 'lib/shared.mjs']) cpSync(fileURLToPath(new URL(file, import.meta.url)), join(home, file))

  const args = argsOf(pid)
  const loaded = args.flatMap((arg, i) => (arg === '--plugin-dir' ? [args[i + 1]] : arg.startsWith('--plugin-dir=') ? [arg.slice(13)] : []))
  const marketplaces = read(join(configDir(), 'plugins/known_marketplaces.json')) ?? {}
  const installed = read(join(configDir(), 'plugins/installed_plugins.json'))?.plugins ?? {}
  for (const entry of channels.filter((c) => c.startsWith('plugin:'))) {
    const [name, marketplace] = entry.slice('plugin:'.length).split('@')
    const copies = Object.entries(installed).filter(([key]) => (marketplace ? key === `${name}@${marketplace}` : key.startsWith(`${name}@`)))
    // Claude Code runs a plugin of a marketplace on this disk from there, not from its copy. Such a folder,
    // like one given with --plugin-dir, is somebody's own work, so it is not changed for them.
    const isLocal = ([key]) => marketplaces[key.split('@')[1]]?.source.source === 'directory'
    const own = [
      ...loaded.filter((folder) => read(join(folder, '.claude-plugin/plugin.json'))?.name === name),
      ...copies.filter(isLocal).map(([key, [copy]]) => join(marketplaces[key.split('@')[1]].installLocation, copy.entryDeclarations?.relativeSource ?? '.')),
    ].filter(hasServers)
    const ours = copies.filter((copy) => !isLocal(copy)).flatMap(([, versions]) => versions.map((v) => v.installPath)).filter(hasServers)
    if (own.length + ours.length === 0) missing.push(entry)
    manual.push(...own.filter((folder) => !isWrapped(folder)))
    if (ours.map((folder) => wrap(folder, join(home, 'tee.mjs'))).some(Boolean)) changed.push(name)
  }
}
console.log(JSON.stringify({ channels, changed, missing, manual, dir: runDir(pid) }))
