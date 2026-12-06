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
layout, the GUI SDK, RPC, hooks and the server part, use the global `opencode` skill and the V2 docs it
names.

### Components

1. **Server part** (`src/index.ts`) — one poller per OpenCode server: fetch
   `https://status.opencode.ai/api/status`, validate, normalise, cache the last good snapshot with
   its fetch time, and expose it over RPC (`snapshot`, `refresh`). Emit an event after each
   successful poll, so a window can refresh its copy of the cache. Respect `ctx.options` and clean up
   the timer. The cache stays independent of the watched scope, because the settings store can change
   the scope without reloading the server; the shared selector applies it, including for the event.
2. **RPC contract** (`src/rpc.ts`) — the only shape both sides share.
3. **GUI** (`src/gui.tsx`, the `./gui-experimental` entry) — the composer pill, the side panel, the
   settings page and the `provider-status.open` command. The window renders the cache; it never
   fetches the status endpoint itself.
4. **Status domain** (`src/status/`) — types, fetch, normalisation, selectors. The rule that unknown
   is never operational lives here.
5. **Live API contract check** (`scripts/api-contract.ts`, not shipped) — a separate scheduled tool
   that feeds the live payload through the real fetch, parser and scope selector. It reports an
   unreachable endpoint as inconclusive and fails only when the payload breaks the contract.
6. **TUI part** (`src/tui.tsx`, the `./tui` entry) — the CLI footer mark and the `/provider-status`
   service and model list. It is fed by the same server cache over RPC and never fetches the status
   endpoint itself.

### Presentation rules

Whoever changes what the plugin shows owns these decisions, and can defend them:

- **Which surface carries which fact.** The pill answers "is Go healthy right now?" in one line; the
  panel answers "what exactly is wrong, since when, and which model?". Do not duplicate detail
  between them.
- **Which information is worth showing.** Overall state, per-service state, per-model state, the
  reason (`errors`, `upstream`, `latency`, `availability`), time to first token and tokens per
  second, ongoing incidents with their latest update, the 7-day history, and the age of the last
  check. Cut what does not change a decision.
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
public, no key, `Cache-Control: public, max-age=15`, and no CORS header. Only the server part fetches
it.

The field table, the service and reason enumerations, the speed units and the staleness rules live in
[`docs/status-feed.md`](docs/status-feed.md). The parser and the contract check implement that file,
so change the payload handling and the document together.

The payload is untrusted input. An unknown state, a missing field or a failed fetch is `unknown`,
never `operational`.

## How the plugin loads

- The GUI is loaded from the plugin's server part; a plugin whose server part fails to load has no
  GUI.
- The desktop app reads plugins only from `opencode.json(c)`, and a plugin's GUI reaches every
  window only when it is configured in the global config. The TUI loads the TUI parts of the plugins
  its server loads; a package with only a TUI part goes in `cli.json`, which this package does not
  need because it has a server part.
- `./gui-experimental` must be one prebuilt CommonJS file, built with the `gui()` preset from
  `@opencode/plugin/gui/vite`.
- The GUI id is the server part's `id`, and it prefixes commands, panel keys and stored keys. Ids in
  the `opencode` namespace and the app's own plugin ids are reserved. The TUI part declares its own
  id (`provider-status-tui`) and namespaces its commands the same way.
- Window `setup` runs per window and is synchronous; `main` runs once per app and may be async.
- The status endpoint has no CORS header, so only the server part (Node) or `main` (Electron) may
  fetch it. A window reads the server's cache over RPC.

## Product invariants

These describe what the plugin is; a change that breaks one is not a feature.

- **No scraping.** The status page's HTML is never parsed. The JSON endpoint is the only source; a
  missing field is handled, not worked around by reading the page.
- **No credentials.** The plugin never asks for an API key, a session token or a Console login.
- **One poller per server.** The server part fetches and caches; windows render. No timer in a
  window, no status fetch from a window.
- **Never claim health the data does not support.** Unknown, stale and failed lookups are shown as
  unknown or stale, never as operational.
- **The pill stays compact.** One line, readable without a tooltip. Detail belongs in the panel.
- **The watched scope is configuration, not code.** Services, models and display switches come from
  the plugin options and the settings store. Read `ctx.options` and the settings store where they
  are used; a changed option reloads the plugin.

## Engineering rules

- **Published behaviour is documented.** A new option or surface updates, in the same change, the
  README tables, the settings page, the relevant file under `docs/` and this file.
- **The GUI API is experimental.** Pin `@opencode/plugin` to the version the plugin was built
  against, say so in the README, keep the plugin usable when a contribution cannot render, and do
  not bundle modules the app provides.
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

The global `~/.config/opencode/opencode.jsonc` and `~/.config/opencode/AGENTS.md` are the
baseline. Read, edit and shell are allowed there except the explicit denies; this project only adds
restrictions on top of them.

- **Project restrictions:** reads under `~/.ssh` are denied (stricter than the global
  `id_*`/`*.pem` rule); the status page's HTML is denied while
  `https://status.opencode.ai/api/status` stays fetchable; external paths ask, except the server's
  `log`, `tool-output` and `shell` directories; `git * push *` and every `gh` write are policies.
- **Secret walls:** reads and edits of `*.env*`, `~/.ssh` key material, `~/.aws`, GitHub CLI
  credentials, the OpenCode `auth.json`, Docker config and `/mnt` are denied; host, NAS and restic
  secrets are denied by shell policy. `.env.example` stays readable. Shell access to key material
  is not gated by the current rules; the global AGENTS rules forbid it regardless.
- **Remote git is denied as a policy, not a permission.** No push, no remote change, no `gh` action
  that writes to GitHub (repo, PR, release, workflow, issue, label, secret, variable, ruleset, gist,
  api). A policy denial survives "Allow always" and any later rule.
- **The build loop is not restated here.** `bun install`, `bun run typecheck`, `bun test`,
  `bun run build`, `bun run dev`, `bun outdated`, read-only git inspection and read-only server
  introspection run under the global default allow.
- **Ask first, even without a rule:** adding a dependency, installing a toolchain, restarting the
  service, and loading or updating a plugin. The configuration does not gate these; the rule is on
  the agent.
- **Commits ask; publishing is denied.** `git commit` is an ask rule; npm/bun/pnpm/yarn/cargo
  publishing and `twine upload` are denied.
- **The server's own artifacts are readable, not editable:** `~/.local/share/opencode/log`,
  `tool-output` and `shell`. Use `read`/`grep` rather than shell, which is denied for that tree.
- **`external_directory` asks,** so access outside this folder needs an approval. An approval is
  durable, so the guarantee is a prompt, not a wall; it is never permission to edit outside the
  project.
- **Changing its own rules is the user's call.** The agent may rewrite `AGENTS.md`,
  `opencode.jsonc`, its own prompt or the source only when the user asks for it, and never to
  loosen a permission or a rule.

## The local/ folder

- All generated or private output lives in `local/`. Never write it anywhere else.
- `local/` is not versioned. The rest of the folder — instructions, configuration, source, `docs/`
  and package files — is the reusable project shell, which the repository tracks.
- `local/` is the only folder that may hold personal or sensitive data.

## Verification checklist

- `bun run typecheck` and `bun run build` pass, and the build emits one CommonJS file at
  `dist/gui-experimental.cjs`.
- `bun test` passes; the domain tests need no network.
- `bun run check:api` against the live endpoint is green or inconclusive; a contract failure means
  the feed changed, and [`docs/status-feed.md`](docs/status-feed.md), the parser or the contract needs
  attention. It is not part of pull request CI, so an outage or a network problem never blocks a
  change.
- CI verifies typecheck, tests and build on Ubuntu, Windows and macOS.
- The plugin loads in **Settings → Extensions → Plugins**, and the pill appears in a session.
- The TUI loads in `opencode`: the footer mark appears, `/provider-status` lists services and models,
  and `tuiHomeFooter`, `tuiPromptFooter` and `tuiNotify` behave as configured.
- A fetch against the live endpoint returns a snapshot whose services and models match the watched
  scope; an unreachable endpoint shows the stale or unknown state instead of an error dialog.
- The README describes what the plugin actually does.
- The workspace invariant check, when the workspace provides one, still passes.

## Where to read more

| Topic | File |
| --- | --- |
| Feed contract: fields, enums, units, staleness | [`docs/status-feed.md`](docs/status-feed.md) |
| Version bump, staging, trusted publishing, tarball test | [`docs/releasing.md`](docs/releasing.md) |
| User-facing behaviour and every option | [`README.md`](README.md) |
| Contributor setup, tests, pull requests | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| Security reporting | [`SECURITY.md`](SECURITY.md) |
