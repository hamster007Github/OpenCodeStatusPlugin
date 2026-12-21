# ADR 0001: Poll the status feed in the desktop and the CLI, without a server part

- Status: accepted, 0.3.0
- Date: 2026-12-21

## Context

The status of OpenCode's hosted services is the same for every user and every server. Up to 0.2.x a
server part polled the feed and the desktop windows read it over the plugin RPC. In a session on a
WSL or remote server that failed with `Remote plugin cannot target server "local"` or
`RPC is unavailable`, so the pill there never showed a status. The feed sends no CORS header, so a
window cannot fetch it directly.

## Options

1. **Client-side pollers (chosen).** The desktop's app half fetches the feed with the host's HTTP
   client (`network` capability) and shares the view through `Store.Memory`; windows only render it.
   The CLI's TUI part polls with its own `fetch`.
2. **Server part with RPC (0.2.x).** A plugin on the OpenCode server polls, caches and serves the
   view over RPC to the windows and the TUI.

## Decision

Option 1. The status does not depend on the server, so routing it through one only added a failure
mode: the RPC path broke for remote plugins and depended on what the remote server had installed.
Without a server part, a window shows the same status whichever server its session runs on, and the
desktop needs `network` instead of `server-write`.

## Consequences

- Works in host, WSL and remote sessions alike; verified in host and WSL sessions and in the CLI.
- One poll per desktop plugin copy and one per CLI process, instead of one per server. With the
  plugin in both the Windows and the WSL config the desktop polls twice. The feed allows this
  (`max-age=15`, polling every 60 s).
- The refresh request travels through a store, and the host does not promise that `Changed` reaches
  the app half, so the app half also watches the value every 2 seconds.
- The remote copy's lifecycle belongs to the host: whether it keeps polling while its server is
  unreachable is not verified. The poller abandons a request the host never settles.
- Breaking change: the `opencode-status-plugin/rpc` export and the server entry are gone.
