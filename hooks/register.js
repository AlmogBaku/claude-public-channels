// Delivers what the opted-in channels send, as Claude Code's own channels do: each message a
// <channel> tag, in order, and those that arrive during a turn together in the next one.
// The session opts channels in with Claude Code's own flags, --channels and
// --dangerously-load-development-channels.
const POLL_MS = 500 // Short polls: a submitted prompt waits for every request the mod still has open.
// With no terminal nobody can answer these, so the session would wait for ever.
const NEEDS_TERMINAL = ['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode']
const escape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const attribute = (s) => escape(s).replace(/"/g, '&quot;').replace(/[\r\n]+/g, ' ')

function tag(source, { content, meta }) {
  const attributes = Object.entries(meta).filter(([key]) => /^[A-Za-z0-9_]+$/.test(key) && key !== 'source')
  return `<channel source="${attribute(source)}"${attributes.map(([key, value]) => ` ${key}="${attribute(value)}"`).join('')}>\n${escape(content)}\n</channel>`
}

let isUnattended = false
let isBusy = false
let hasHadTurn = false
let wasStopped = false // The person pressed Stop: Claude Code takes no prompt from a mod until they speak.
let isHeld = false
let waiting = []
const instructions = new Map()

// Claude Code gives the model a server's instructions in a turn a person starts, but in one a mod
// starts only after its first tool call, which is too late to know how to reply.
async function introduce($) {
  const texts = [...instructions].filter(([, text]) => text).map(([source, text]) => `## ${source}\n${text}`)
  if (texts.length === 0) return
  const text = `<system-reminder>\n# MCP Server Instructions\n\n${texts.join('\n\n')}\n</system-reminder>`
  await $.session.append({ message: { type: 'user', content: [{ type: 'text', text }] } })
}

async function deliver($) {
  if (isBusy || isHeld || waiting.length === 0) return
  isBusy = true
  const batch = waiting
  waiting = []
  try {
    if (!hasHadTurn) await introduce($)
    const { drop } = await $.prompt.submit({ text: batch.join('\n') })
    if (drop === undefined) return
    isBusy = false
    if (wasStopped) { isHeld = true; waiting = [...batch, ...waiting]; $.ui.log('Channel messages wait: the session was stopped. They arrive after your next message.') }
    else $.ui.log(`Channel message not delivered: ${drop}`)
  } catch (error) {
    isBusy = false
    $.ui.log(`Channel message not delivered: ${error.message}`)
  }
}

async function collect($, dir) {
  let entries = []
  try { entries = await $.fs.list(dir) } catch { return 0 } // no channel has started yet
  const sockets = entries.map((entry) => entry.name).filter((name) => name.endsWith('.sock')).sort()
  for (const name of sockets) {
    try {
      const response = await $.http.fetch('http://channel/messages', { socketPath: `${dir}/${name}`, timeoutMs: 2000 })
      const source = decodeURIComponent(name.slice(0, -'.sock'.length))
      const { messages, instructions: text } = JSON.parse(response.text)
      instructions.set(source, text)
      waiting.push(...messages.map((message) => tag(source, message)))
    } catch {} // starting or stopping
  }
  void deliver($)
  return sockets.length
}

export const register = (on) => {
  on('session.start', async ($, e, next) => {
    const { CLAUDE_PID, CLAUDE_PLUGIN_ROOT } = await $.process.hookEnv()
    const prepared = await $.process.run(['node', `${CLAUDE_PLUGIN_ROOT}/prepare.mjs`, CLAUDE_PID])
    const { channels, changed, missing, manual, dir } = JSON.parse(prepared.stdout)
    if (channels.length > 0) {
      isUnattended = !e.isInteractive
      for (const name of missing) $.ui.log(`Channel ${name} is not installed.`)
      for (const folder of manual) $.ui.log(`Channels: ${folder} is your own folder, so set it up yourself: node ${CLAUDE_PLUGIN_ROOT}/wrap.mjs ${folder}`)
      if (changed.length > 0) $.ui.log(`Channels: set up ${changed.join(', ')}. Restart Claude Code to receive messages.`)
      let isCollecting = false
      let hasSeen = false
      $.clock.every(POLL_MS, async () => {
        if (isCollecting) return
        isCollecting = true
        try { if (await collect($, dir)) hasSeen = true } finally { isCollecting = false }
      })
      if (changed.length === 0) $.clock.after(30_000, () => { if (!hasSeen) $.ui.log(`No channel is running for ${channels.join(' ')}. See /mcp.`) })
    }
    return next(e)
  })
  on('tool.offer', { tool: NEEDS_TERMINAL }, async ($, e, next) => (isUnattended ? { isOffered: false } : next(e)))
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) { isBusy = true; hasHadTurn = true; isHeld = false }
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) { isBusy = false; wasStopped = e.isAborted; void deliver($) }
    return result
  })
}
