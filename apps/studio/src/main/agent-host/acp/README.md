# OpenCode over ACP

`AcpSession` drives one `opencode acp` child. ACP is newline-delimited JSON-RPC 2.0
(`rpc.ts`); the agent's `session/update` notifications become Onlook's own `StudioEvent`s
(`session.ts`).

## Launch

- `opencodeBin` (`index.ts`) resolves the executable with `hostExecutable` over the
  login-shell environment. It never searches the Project directory, and a failed lookup
  starts no child at all.
- `StdioRpc` launches through `startChild` + `executableCommand`, so the npm `.cmd` shim on
  Windows runs through `cmd.exe`. Closing ends stdin first and then, on Windows, the process
  tree.
- `acp` takes no `--cwd`; the Project is the child's working directory.

## Permissions

OpenCode's own policy decides what it asks about. Onlook adds an inline policy
(`permissions.ts`, `OPENCODE_CONFIG_CONTENT`) that asks before edits and shell commands. It
merges those asks into existing inline content, ahead of the person's own rules, so an
explicit allow or deny still wins. Inline content is authoritative while set, so this ask
also outranks a Project or global allow rule. The agent's
`session/request_permission` becomes Onlook's approval card, and an answer is accepted only
when it names an option the agent offered. Plan mode is OpenCode's read-only mode.

What this does not cover: OpenCode may still act without asking for categories the policy
does not name (for example reads or web tools), and a person's own policy can allow more.

## MCP

When this launch runs the outside-agent HTTP MCP server, `mcp.ts` passes its token URL to
`session/new` as `{ name: 'onlook', type: 'http', url, headers: [] }`. The agent must
advertise HTTP MCP support in `initialize`; the `type` field is required by OpenCode 2.4.5.

## Resume

The ACP session id is stored per Project (`sessions.ts`). The next child calls
`session/resume`, which restores context without replaying history into Onlook's
transcript. An unknown id falls back to `session/new`.
