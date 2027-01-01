# Changelog

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## [0.3.1] - 2027-01-01

### Added

- Debug recording for the desktop, off by default: the `debug` option, or a switch on the settings page
  that works without a reload. It keeps the latest polls, store updates and timer gaps in memory.
- The command `provider-status.diagnostics`, its slash form `/provider-status-diagnostics` and a button on
  the settings page save a diagnostics report in the plugin's data folder and copy it to the clipboard. Nothing is sent, and no new permission is needed.

### Changed

- The README recommends `cli.json` instead of `opencode.jsonc` for the CLI on WSL and remote machines, so
  the desktop does not run a second copy with its own version and status data in those sessions.

### Fixed

- The desktop no longer sits on an old status after you come back to a window or switch to a session on a
  WSL or remote server that brings its own copy of the plugin. When the last check is older than the poll
  interval, the window asks for a new one at once, and a stale pill shows `…` until the answer arrives.
- One model with an `unknown` state no longer turns the whole pill and the CLI mark to `❔️`. That mark now only
  means that there is no usable, current data; with an unknown model the mark is yellow, and the pill menu
  names the models that are not operational, the worst first.
- One failed check no longer turns the mark to `❔️` at once. Recent data keeps its colour until no check has
  succeeded for `staleAfterSeconds`; the pill menu, the panel and `/provider-status` name the failure right away.
- The pill menu no longer shows stale data with a green check. After a failed check it says so, the panel
  shows the reason, and "checked" is the age of the last check instead of the last successful one, which has its own row.

## [0.3.0] - 2026-12-21

### Changed

- **Breaking: the plugin has no server part anymore.** The desktop and the CLI poll the public status
  feed themselves, so the status no longer depends on which OpenCode server a session runs on:
  - In OpenCode Desktop a new app half polls once per app through the app's HTTP client and shares
    the result with every window through the plugin's in-memory store. Windows only render it.
  - In the CLI the TUI part polls by itself with the runtime's `fetch`.
  - Sessions on a WSL or remote server now show the same status as local ones. This replaces the
    RPC path that failed there with `Remote plugin cannot target server "local"` or
    `RPC is unavailable`.
  - The desktop part declares the `network` capability instead of `server-write`; the desktop asks
    for the new permission once.
  - Removed: the server part (`src/index.ts`), the RPC contract and its `opencode-status-plugin/rpc`
    export, the `changed` event, and the window's RPC retry and backoff logic.
  - The configuration and the plugin entry are unchanged; the same `opencode.json(c)` entry loads the
    desktop part and the CLI part.
- The agent's project permissions are a deny-list instead of an allow-list: shell, read and edit are
  allowed by default, and destructive commands, dependency changes and the status page's HTML are the
  exceptions. Remote git and publishing stay denied as policies. Development tooling only; the
  published package is unchanged.

### Added

- The reason `monitoring`, which the feed started sending in December 2026, reads "monitoring"
  ("wird beobachtet" in German) instead of "unknown reason".

### Fixed

- The `/provider-status` list in the CLI no longer repeats a service's state ("Go — operational
  operational"); the state stays in the row title.
- The reason `errors` reads "error rate" ("Fehlerrate" in German) instead of "errors" ("Fehler"),
  which says more about a degraded service than a bare "errors".

## [0.2.2] - 2026-12-19

### Fixed

- A window attached to a WSL (or other non-local) server no longer stays on an old status when the
  app's own server location was cold or idle-evicted, or when a `changed` event was missed: a failed
  cold read is retried, and the 5-second redraw tick re-reads the server's cache over RPC once a poll
  interval plus a short grace period has passed without a refresh, backing off while reads fail. The
  window still never fetches the status endpoint itself.

## [0.2.1] - 2026-12-18

### Fixed

- The server's poller restarts itself when it goes quiet, for example after the host was locked or
  suspended: a 30-second watchdog forces a poll that is overdue and aborts one that hangs, so the pill
  no longer stays stale until someone presses refresh.

## [0.2.0] - 2026-12-17

### Fixed

- The 7-day strip fills the panel's width and follows the sidebar when it is resized; each bucket is
  a bar that shares the row instead of an icon of fixed width.
- The check age in the pill and the panel moves on without reopening a menu or panel: a display-only
  tick redraws every 5 seconds and makes no request, so stale and unknown states are re-evaluated too.
- The window reloads on the server's `changed` event whichever way the host spells it, and an
  unrelated plugin event can no longer throttle the server's own event.

### Added

- The desktop screenshots in the README show the Psychoscript window half.

### Changed

- **The desktop part is rewritten for OpenCode Desktop 2.6**, which replaced its plugin runtime with
  Psychoscript. This is a breaking change while at 0.x: the plugin needs Desktop 2.6 or later, and
  the earlier plugin API is gone, so an older desktop no longer loads the window part. The pill, the
  panel, the settings page, the `provider-status.open` command and the opt-in notifications behave
  as before. The CLI is unchanged.
- The window half declares the `server-write` capability, which the app requires to call the plugin's
  own server RPC (`snapshot`, `refresh`). The desktop asks the user to approve it.
- `./gui-experimental` now points at `dist/gui/plugin.toml` (a manifest, one script and the
  locales) instead of one CommonJS file, and the Vite build is gone.
- The pill menu has a link to the panel, so the panel no longer has to be found in the sidebar.
- `@opencode/plugin` is pinned to 2.6.1, the version the plugin is now built and tested against
  (was 2.2.5). The server part and the RPC contract compile unchanged.

## [0.1.1] - 2026-11-27

### Added

- The README shows screenshots of the pill, the panel, the CLI footer and `/provider-status`; the
  pill and the footer mark which part the plugin adds to the app.
- The README has an **Update** section: `opencode plugin check`, `opencode plugin update`, what an
  exact pinned version skips, and the service restart and Desktop reload when the old version stays
  loaded.

### Changed

- The repository is public, so the **Publish** workflow relies on the provenance that trusted
  publishing generates automatically; the release notes no longer explain a private-repository
  exception.
- Documentation: the feed contract moved to `docs/status-feed.md` and the release steps to
  `docs/releasing.md`. The README is user-facing again, section titles name what they contain, and
  every fact has a single home instead of being repeated across the README, `AGENTS.md` and
  `CONTRIBUTING.md`.

### Fixed

- A desktop window in a remote project sent that project's location to the app's own server, which
  rejected the unknown directory. The window now reads the app-wide cache without a location, so a
  session on another OpenCode server works even when that server does not load the plugin.

## [0.1.0] - 2026-11-08

### Added

- CI verifies the plugin on Ubuntu, Windows and macOS.
- A daily **API contract** workflow feeds the live status payload through the plugin's own fetch,
  parser and scope selector. It fails only on a schema change and treats an unreachable endpoint or
  a network problem as inconclusive. `bun run check:api` runs the same check locally.
- CLI/TUI: a footer mark with the desktop pill's scope and mark but without the `OpenCode` prefix,
  in both the home and prompt footers (`tuiHomeFooter`, `tuiPromptFooter`, both on by default), and
  `/provider-status`, which lists the watched services and drills into their models. `tuiNotify` adds
  opt-in terminal notifications. Both read the same server cache over RPC; the CLI copy is
  English-only in this version.
