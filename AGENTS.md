# OpenCodeStatusPlugin

OpenCodeStatusPlugin is a distributable OpenCode V2 plugin, published on npm as
`opencode-status-plugin` and developed in a public GitHub repository. It shows the health of OpenCode
Go and the other hosted services inside OpenCode Desktop: a compact status pill above the composer, a
side panel with per-service and per-model detail, and a settings page that decides what is shown. The
data comes from the official status feed, never from scraping the status page.

## Language

Respond in English unless the user asks for another language. Code, comments, commit messages,
issues, the README, `docs/` and this file are English.

## Scope

This file is the contract for anyone working here: the components, the invariants, the agent's
permissions and how a change is verified. It does not restate OpenCode itself — for plugin package
layout, the GUI SDK and hooks, use the global `opencode` skill and the V2 docs it names.

### Components

1. **App half** (`src/psy/app.ts`, built to `dist/gui/app.js`) — the desktop's poller, one per
   desktop process: fetch `https://status.opencode.ai/api/status` with the host's HTTP client
   (`Http.FetchAsync`, the `network` capability), validate, normalise, keep the last good snapshot
   with its fetch time, and write the view to the plugin's in-memory store (`cache`). A window asks
   for a poll now by writing the `refresh` store. Respect `ctx.options` and stop the timer on
   dispose. The view stays independent of the watched scope, because the settings store can change
   the scope without a reload; the shared selector applies it.
2. **Window half** (`src/psy/`, manifest `gui/plugin.toml`, built to `dist/gui/`, the
   `./gui-experimental` entry) — a Psychoscript plugin for OpenCode Desktop 2.6 and later: the
   composer pill, the side panel, the settings page, the `provider-status.open` command, the
   diagnostics report, and the opt-in notifications. The window renders the view it reads from the
   `cache` store and redraws when it changes; it never fetches the status endpoint and never calls a server.
3. **Status domain** (`src/status/`) — types, fetch, normalisation, selectors and the shared poller
   (`poller.ts`) that the app half and the TUI part both run. The rule that unknown is never
   operational lives here. `diag.ts` holds the desktop's opt-in debug recording and its report.
4. **Live API contract check** (`scripts/api-contract.ts`, not shipped) — a separate scheduled tool
   that feeds the live payload through the real fetch, parser and scope selector. It reports an
   unreachable endpoint as inconclusive and fails only when the payload breaks the contract.
5. **TUI part** (`src/tui.tsx`, the `./tui` entry) — the CLI footer mark and the `/provider-status`
   service and model list. It runs the shared poller in the CLI process with the runtime's `fetch`.

There is no server part. The status is the same for everyone, so it does not depend on which
OpenCode server a session runs on: the desktop and the CLI each poll the public feed themselves, and
a window connected to a WSL or remote server shows the same status as a local one.

### Presentation rules

Whoever changes what the plugin shows owns these decisions, and can defend them:

- **Which surface carries which fact.** The pill answers "is Go healthy right now?" in one line; the
  panel answers "what exactly is wrong, since when, and which model?". Do not duplicate detail
  between them.
- **Which information is worth showing.** Overall state, per-service state, per-model state, the
  reason (`errors`, `upstream`, `latency`, `availability`, `monitoring`), time to first token and
  tokens per second, ongoing incidents with their latest update, the 7-day history, and the age of
  the last check. Cut what does not change a decision.
- **How severity reads at a glance.** One colour scale used consistently; unknown and stale never
  look healthy.
- **When the plugin may interrupt.** Notifications are opt-in, deduplicated across windows, and
  limited to the watched scope. The CLI has its own `tuiNotify` level so the two surfaces can differ.
- **The CLI carries the same two surfaces.** The footer mark is the pill's scope and mark without
  the `OpenCode` prefix, so it fits a terminal; `/provider-status` is the panel. Footer placement is
  per slot (`tuiHomeFooter`, `tuiPromptFooter`, both on by default), and the CLI reads the plugin
  options rather than the desktop settings store.

Before adding a surface or a field, say what it replaces or why the user needs it. A compact pill
that is always right beats a dashboard that is always in the way.

## The status feed

`https://status.opencode.ai/api/status` is the JSON snapshot behind <https://status.opencode.ai>:
public, no key, `Cache-Control: public, max-age=15`, and no CORS header. The desktop's app half
fetches it with the host's native HTTP client and the CLI with its runtime's `fetch`; a window never
fetches it.

The field table, the service and reason enumerations, the speed units and the staleness rules live in
[`docs/status-feed.md`](docs/status-feed.md). The parser and the contract check implement that file,
so change the payload handling and the document together.

The payload is untrusted input. An unknown state, a missing field or a failed fetch is `unknown`,
never `operational`.

## How the plugin loads

- From OpenCode Desktop 2.6 a window plugin is a Psychoscript plugin: a `plugin.toml` manifest plus
  plain JavaScript. The 2.2 GUI API (Solid, `@opencode/plugin/gui`, a CommonJS bundle) is gone, and
  a package that only ships it loads nothing in the window.
- The desktop app reads plugins only from `opencode.json(c)`. The TUI loads the TUI part from the
  same entry, with no server part needed, and it must be enabled in the Plugins dialog of the CLI
  before its footer and command appear.
- A plugin configured on the app's own server is a local plugin; one configured only on a WSL or
  remote server reaches the desktop as a remote plugin. Both get their own app half and their own
  in-memory store, and each window reads the copy it was loaded with, so the status works whichever
  config carries the plugin. With both configured, the desktop polls once per copy, and a session
  on that server runs the server's copy. Recommend `opencode.jsonc` on the desktop's machine and
  `cli.json`, which only the terminal reads, for the CLI on a WSL or remote machine.
- `./gui-experimental` is `dist/gui/plugin.toml` with `init.js`, `app.js` and `locales/` beside it,
  built by `scripts/build-gui.ts`. Each script is one plain bundle: the status domain is bundled in,
  the modules the app provides (`@opencode/plugin`, `@opencode/ui`) stay `require` calls.
- The manifest id is `provider-status`, and it prefixes commands, panel keys and stored keys. Ids in
  the `opencode` namespace and the app's own plugin ids are reserved. The TUI part declares its own
  id (`provider-status-tui`) and namespaces its commands the same way.
- The desktop half is default-deny. It declares `network`, which the app half needs for
  `Http.FetchAsync`, and nothing else. A new capability needs a reason a user can read, and appears
  in the README's permission section and the CHANGELOG in the same change.
- Window `setup` runs per window and is synchronous; the app half's `setup` runs once per process,
  before any window. They share data only through the plugin's `Store`.

## Product invariants

These describe what the plugin is; a change that breaks one is not a feature.

- **No scraping.** The status page's HTML is never parsed. The JSON endpoint is the only source; a
  missing field is handled, not worked around by reading the page.
- **No credentials.** The plugin never asks for an API key, a session token or a Console login.
- **One poller per process.** The desktop's app half and each CLI poll; windows render. No window
  fetches the status endpoint, calls a server or polls on its own schedule. The window has one
  5-second timer: it redraws the ages on screen, ends a refresh the app half never answered, and
  after 30 seconds without any view says so instead of staying blank. It makes no request. A window
  asks the app half for a poll only on a user action, or when it loads, gains focus or becomes visible
  with a last check older than the poll interval.
- **Never claim health the data does not support.** Unknown, stale and failed lookups are shown as
  unknown or stale, never as operational. The question mark means that there is no usable,
  current data. While there is, the scope is green, yellow or red: a watched service or model that the feed
  calls `unknown` makes it yellow, never green, and is named in the menu and panel.
- **The pill stays compact.** One line, readable without a tooltip. Detail belongs in the panel.
- **The debug recording only observes.** It is off by default (`debug` option, overridden by the settings
  page without a reload), lives in memory, polls and repairs nothing, and sends nothing. The
  report is written to the plugin's data folder only when the user asks for it, and holds no custom
  address, file path or session id. From the feed it holds only the states of the watched scope.
- **The watched scope is configuration, not code.** Services, models and display switches come from
  the plugin options and the settings store. Read `ctx.options` and the settings store where they
  are used; a changed option reloads the plugin.

## Engineering rules

- **Published behaviour is documented.** A new option or surface updates, in the same change, the
  README tables, the settings page, the relevant file under `docs/` and this file.
- **The window contract is experimental.** Pin `@opencode/plugin` to the version the plugin was
  built against, say so in the README, keep the plugin usable when a contribution cannot render, and
  do not bundle modules the app provides. A layout can only be judged in the app, so a change to
  what the window draws is verified there, not only by `test/gui.test.ts`.
- **Dependencies move deliberately.** `bun.lock` is committed; bump `@opencode/plugin` as its own
  change, with a CHANGELOG note.
- **Versioning is semver with a CHANGELOG entry.** Release steps live in
  [`docs/releasing.md`](docs/releasing.md); a published version number is never reused.
- **Commits use the project identity.** The repository and global git config supply author and
  committer; never override them with a personal address or an agent identity. Conventional Commits
  (`feat:`, `fix:`, `docs:`, `ci:`, `chore:`, `test:`, `refactor:`), one change per commit.
- **`main` is public history.** No amending, rebasing or force-pushing it, and a published tag is
  never moved; revert instead. Branch, open a pull request, squash-merge.

## Agent permissions

A deny-list: work is allowed by default and the exceptions are listed. The system config in
`/etc/opencode` owns the secret walls and `git push` as policies; this project adds its own.

- Allowed by default: `read`, `glob`, `grep`, `edit`, `shell`, `webfetch` and `websearch`. The
  `opencode.jsonc` rules are ordered and the last match wins, so exceptions come after the allow.
- Still ask: destructive or hard-to-reverse shell commands (`rm`, `sudo`, `git reset --hard`,
  `git clean`, `git branch -D`, `find -delete`), dependency changes (`bun add`, `bun remove`,
  `bun update`) and `opencode service restart`.
- Denied: the status page's HTML (`https://status.opencode.ai`), while `/api/status` stays
  fetchable. Secrets (`.env`, SSH and AWS files, GitHub CLI credentials and the OpenCode data
  folder) are denied by the system config, for reads, edits and the command text. That includes
  the server's own logs: ask the user for an excerpt instead.
- **Remote git is denied as a policy, not a permission.** No push, no remote change, no `gh` action
  that writes to GitHub (repo, PR, release, workflow, issue, label, secret, variable, ruleset, gist,
  api, auth), and no direct calls to `api.github.com`. A policy denial survives "Allow always" and
  any later rule.
- **Publishing is denied as a policy too:** `npm`/`pnpm`/`yarn`/`bun publish`, `unpublish`,
  `deprecate`, `dist-tag`, `owner`, `access`, `token`, `login`, `.npmrc` and `registry.npmjs.org`
  in the command text. This is not a full protection: a script that publishes internally is not
  caught, so the project holds no npm token.
- `external_directory` asks, except `/tmp/opencode/*`, the agent's scratch folder. An approval is
  durable, so the guarantee is a prompt, not a wall; it is never permission to edit outside the
  project. `glob` and `grep` are not gated by that rule, so they stay inside this folder by
  instruction.
- **Changing its own rules is the user's call.** The agent may rewrite `AGENTS.md`,
  `opencode.jsonc`, its own prompt or the source only when the user asks for it.

## The local/ folder

- All generated or private output lives in `local/`. Never write it anywhere else.
- `local/` is not versioned. The rest of the folder — instructions, configuration, source, `docs/`
  and package files — is the reusable project shell, which the repository tracks.
- `local/` is the only folder that may hold personal or sensitive data.

## Verification checklist

- `bun run typecheck` and `bun run build` pass, and the build emits `dist/gui/plugin.toml`,
  `dist/gui/init.js`, `dist/gui/app.js` and `dist/gui/locales/`.
- `bun test` passes; the domain tests need no network.
- `bun run check:api` against the live endpoint is green or inconclusive; a contract failure means
  the feed changed, and [`docs/status-feed.md`](docs/status-feed.md), the parser or the contract needs
  attention. It is not part of pull request CI, so an outage or a network problem never blocks a
  change.
- CI verifies typecheck, tests and build on Ubuntu, Windows and macOS.
- The plugin loads in **Settings → Extensions → Plugins**, the desktop asks for the `network`
  permission, and the pill appears in a session on the local server **and** in a session on a WSL or
  remote server. Its menu opens the panel, the panel and the settings page draw, and the check age
  moves on after a minute without a user action.
- The TUI loads in `opencode`: the footer mark appears, `/provider-status` lists services and models,
  and `tuiHomeFooter`, `tuiPromptFooter` and `tuiNotify` behave as configured.
- A fetch against the live endpoint returns a snapshot whose services and models match the watched
  scope; an unreachable endpoint shows the stale or unknown state instead of an error dialog.
- The README describes what the plugin actually does.
- The workspace invariant check, when the workspace provides one, still passes.

## Where to read more

| Topic | File |
| --- | --- |
| Data flow, refresh path, local and remote copies, source map | [`docs/architecture.md`](docs/architecture.md) |
| Feed contract: fields, enums, units, staleness | [`docs/status-feed.md`](docs/status-feed.md) |
| Version bump, staging, trusted publishing, tarball test | [`docs/releasing.md`](docs/releasing.md) |
| User-facing behaviour and every option | [`README.md`](README.md) |
| Contributor setup, tests, pull requests | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| Security reporting | [`SECURITY.md`](SECURITY.md) |
