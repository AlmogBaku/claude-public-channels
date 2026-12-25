// Rules shared by the pass-through (tee.mjs) and the approval hook. Node only.
import { homedir } from 'node:os'
import { join } from 'node:path'

/** Where one session's channel sockets are. `pid` is the Claude Code process. */
export const runDir = (pid, env = process.env) => join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'channels-run', String(pid))
export const socketFile = (server) => `${encodeURIComponent(server)}.sock`

/** Whether CLAUDE_CHANNELS, spelled as for --channels, opts this server in. Servers are named as /mcp lists them. */
export function isOptedIn(server, list = '') {
  return list.split(/[\s,]+/).filter(Boolean).some((entry) => {
    const plugin = /^plugin:([^@:]+)(@.+)?$/.exec(entry)
    if (plugin) return server.startsWith(`plugin:${plugin[1]}:`)
    return !server.startsWith('plugin:') && entry === `server:${server}`
  })
}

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
