# claude-public-channels

Runs [Claude Code channel](https://code.claude.com/docs/en/channels-reference) plugins where Claude Code's own
channels are unavailable, such as on Amazon Bedrock. The channel plugin's code stays as published.

> [!WARNING]
> Unofficial, and not made or supported by Anthropic. Anthropic documents channels as unavailable on Amazon Bedrock,
> Google Cloud's Agent Platform and Microsoft Foundry; this mod delivers their messages by other means. It does not
> apply Anthropic's list of approved channels, nor an organization's `channelsEnabled` and `allowedChannelPlugins`
> settings. Follow your organization's rules, and run only channels you trust.

## Set up

Install this mod, then use channels as Claude Code's documentation says:

```
/plugin install channels --marketplace AlmogBaku/claude-public-channels
/plugin install telegram@claude-plugins-official
```

```bash
claude --dangerously-load-development-channels plugin:telegram@claude-plugins-official
```

The first start with a channel sets it up and asks you to restart once. The same happens after that plugin is updated.
`--channels` works too, and both take several entries. It works in a terminal, with `claude -p`, and with `claude --bg`.

Some cases need a step of your own:

- **A server in your `.mcp.json`** (`server:webhook`): write its command as
  `node <this folder>/tee.mjs webhook <command> [args...]`.
- **A channel behind a URL**: the same, through [mcp-remote](https://www.npmjs.com/package/mcp-remote):
  `node <this folder>/tee.mjs <server name> npx mcp-remote <url>`. Tried by hand with mcp-remote 0.19.1, without
  sign-in.
- **A plugin you load from your own folder**: run `node <this folder>/wrap.mjs <plugin folder>` once. The mod changes
  only copies that Claude Code installed.
- **A host that cannot pass flags**: set `CLAUDE_CHANNELS="plugin:telegram@claude-plugins-official server:webhook"`.
  Set it to `none` in the sessions beside that one: their copies of the channel then do not start, so none of them takes
  the chat service's connection.

There is no list of approved channels here. Everyone a channel lets in can put text before Claude, and approve tools
if the channel relays approvals, so read a channel's code and set its sender list first.

## How it works

At each start `prepare.mjs` reads the session's flags and puts `tee.mjs` in front of the start command in each opted-in
plugin's installed `.mcp.json`. `tee.mjs` starts the channel's server and passes everything through, except channel messages and verdicts, which
Claude Code would drop. `hooks/register.js` collects the messages and submits them as `<channel>` tags.
`hooks/ask.mjs` relays approvals beside the usual dialog; the first answer counts.

With no terminal (`claude -p`, the Agent SDK), a session with a channel has no multiple-choice questions and no plan
mode, as with Claude Code's own channels.

## Differences from Claude Code's own channels

- At start Claude Code still says that the flag is ignored and that channels are not available. That is about its own
  channels; messages arrive all the same.
- Claude reads "The channels plugin sent a message:" before the tag, and a note after it.
- After someone presses Stop, Claude Code takes nothing from a mod until a person writes in the session. Messages wait.
- One restart after a channel plugin is installed or updated.
- Two plugins of the same name from different marketplaces are not told apart once both are set up.
- The masking of tokens and look-alike characters follows the reference's description, not Claude Code's own code.
- Plugin modules are experimental. Tested with Claude Code 2.1.358 on Linux.

## Test

`npm test` runs real Claude Code sessions against a scripted model, with no network or sign-in.
`REAL_CHANNELS=<folder> node --test test/real.test.mjs` runs published channels; its header says what it needs.

## License

[MIT](LICENSE)
