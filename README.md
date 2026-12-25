# claude-public-channels

Runs [Claude Code channel](https://code.claude.com/docs/en/channels-reference) plugins where Claude Code's own
channels are unavailable, such as on Amazon Bedrock. The channel plugin's code stays as published.

> [!WARNING]
> Unofficial, and not made or supported by Anthropic. Anthropic documents channels as unavailable on Amazon Bedrock,
> Google Cloud's Agent Platform and Microsoft Foundry; this mod delivers their messages by other means. It does not
> apply Anthropic's list of approved channels, nor an organization's `channelsEnabled` and `allowedChannelPlugins`
> settings. Follow your organization's rules, and run only channels you trust.

## Set up

1. Install the channel plugin, then put the pass-through in front of its server:
   `node wrap.mjs <plugin folder>`. Repeat after each update of the plugin. For a server in `.mcp.json`, write the
   command as `node <here>/tee.mjs <server name> <command> [args...]`.
   A channel behind a URL goes through [mcp-remote](https://www.npmjs.com/package/mcp-remote):
   `node <here>/tee.mjs <server name> npx mcp-remote <url>`. Tried by hand with mcp-remote 0.19.1, without sign-in.
2. Load this folder as a plugin (`--plugin-dir <here>`).
3. Opt the session in with `CLAUDE_CHANNELS`, spelled as for `--channels`:
   `CLAUDE_CHANNELS="plugin:telegram@claude-plugins-official server:webhook"`. A background session (`claude --bg`)
   does not get the shell's variables: use `--settings '{"env":{"CLAUDE_CHANNELS":"..."}}'`.

There is no list of approved channels here. Everyone a channel lets in can put text before Claude, and approve tools
if the channel relays approvals, so read a channel's code and set its sender list first.

## How it works

`tee.mjs` starts the channel's server and passes everything through, except channel messages and verdicts, which
Claude Code would drop. `hooks/register.js` collects the messages and submits them as `<channel>` tags.
`hooks/ask.mjs` relays approvals beside the usual dialog; the first answer counts.

With no terminal (`claude -p`, the Agent SDK), a session with a channel has no multiple-choice questions and no plan
mode, as with Claude Code's own channels.

## Differences from Claude Code's own channels

- Claude reads "The channels plugin sent a message:" before the tag, and a note after it.
- After someone presses Stop, Claude Code takes nothing from a mod until a person writes in the session. Messages wait.
- The marketplace in `plugin:<name>@<marketplace>` is not checked.
- The masking of tokens and look-alike characters follows the reference's description, not Claude Code's own code.
- Plugin modules are experimental. Tested with Claude Code 2.1.358 on Linux.

## Test

`npm test` runs real Claude Code sessions against a scripted model, with no network or sign-in.
`REAL_CHANNELS=<folder> node --test test/real.test.mjs` runs published channels; its header says what it needs.

## License

[MIT](LICENSE)
