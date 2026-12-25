// Rules shared by the pass-through (tee.mjs) and the approval hook. Node only.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const configDir = (env = process.env) => env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
const short = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12)

/**
 * Where one session's channel sockets are. `pid` is the Claude Code process. Not in the config folder,
 * because a socket's whole path may have no more than about 100 characters.
 */
export function runDir(pid, env = process.env) {
  const root = `/tmp/claude-channels-${process.getuid()}`
  try { mkdirSync(root, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  // Whoever can write there can speak for a channel, and approve tools.
  const found = lstatSync(root)
  if (!found.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o077) !== 0) throw new Error(`${root} is not a private folder of yours. Remove it.`)
  return join(root, `${pid}-${short(configDir(env))}`)
}
export const socketFile = (server) => `${short(server)}.sock`

const FLAGS = ['--channels', '--dangerously-load-development-channels']
const isEntry = (value) => /^(plugin|server):\S+$/.test(value)

/** The channels a command line opts in, as Claude Code reads its own flags: each takes one or more entries. */
export function channelsFromArgs(args) {
  const entries = []
  for (let i = 0; i < args.length; i++) {
    const [flag, inline] = args[i].split(/=(.*)/s)
    if (!FLAGS.includes(flag)) continue
    if (inline !== undefined) entries.push(...inline.split(/[\s,]+/).filter(isEntry))
    else while (i + 1 < args.length && isEntry(args[i + 1])) entries.push(args[++i])
  }
  return entries
}

/** The arguments of a running process. */
export function argsOf(pid) {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') } catch {}
  try { return execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).trim().split(/\s+/) } catch { return [] }
}

/** `claude --bg` runs a session in a process started beforehand, so its flags are only in Claude Code's list of them. */
async function backgroundFlags(pid, env) {
  for (let tries = 0; tries < 30; tries++) {
    try {
      const { workers } = JSON.parse(readFileSync(join(configDir(env), 'daemon/roster.json'), 'utf8'))
      const worker = Object.values(workers).find((w) => w.replPid === Number(pid))
      if (worker) return worker.dispatch.respawnFlags ?? worker.dispatch.launch.args
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100)) // it is listed a moment after it starts
  }
  return []
}

/** The channels a session opted in: its flags, and CLAUDE_CHANNELS for a host that cannot pass flags. */
export async function optedIn(pid, env = process.env) {
  const args = argsOf(pid)
  const flags = args.includes('--bg-spare') ? await backgroundFlags(pid, env) : args
  return [...channelsFromArgs(flags), ...(env.CLAUDE_CHANNELS ?? '').split(/[\s,]+/).filter(isEntry)]
}

/** Whether the entries opt this server in. Servers are named as /mcp lists them. */
export const isOptedIn = (server, entries) => entries.some((entry) => {
  const plugin = /^plugin:([^@:]+)(@.+)?$/.exec(entry)
  if (plugin) return server.startsWith(`plugin:${plugin[1]}:`)
  return !server.startsWith('plugin:') && entry === `server:${server}`
})

const LIMIT = 3500
const TOKENS = /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abeoprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|npm_[A-Za-z0-9]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g

/** Text for an approver: no hidden or look-alike characters, no known tokens, both ends of a long value kept. */
export function clean(value) {
  const text = String(value)
    .replace(/[\p{Cf}\p{Co}\p{Cs}\u115F\u1160\u3164\uFFA0]/gu, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .replace(/[‹›«»〈〉⟨⟩《》＜＞˂˃❮❯“”„‟‘’‚‛＂＇″′]/gu, '?')
    .replace(TOKENS, '[REDACTED]')
  const points = [...text]
  if (points.length <= LIMIT) return text
  return `${points.slice(0, LIMIT / 2).join('')} ⋯ ${points.length - LIMIT} code points elided ⋯ ${points.slice(-LIMIT / 2).join('')}`
}

function preview(value) {
  const deep = (v) => (typeof v === 'string' ? clean(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [clean(k), deep(x)])) : v)
  const cleaned = deep(value)
  if (typeof cleaned === 'string') return cleaned
  const text = JSON.stringify(cleaned) ?? 'null'
  return [...text].length <= LIMIT ? cleaned : clean(text)
}

/** The four fields of notifications/claude/channel/permission_request. */
export function permissionRequest(id, tool, input = {}) {
  return {
    request_id: id,
    tool_name: tool,
    description: clean(input.description || (tool === 'Bash' ? 'Run shell command' : `Use ${tool}`)),
    input_preview: JSON.stringify(Object.fromEntries(Object.entries(input).map(([k, v]) => [clean(k), preview(v)]))),
  }
}
