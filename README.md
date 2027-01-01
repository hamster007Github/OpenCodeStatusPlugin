# OpenCodeStatusPlugin

[![CI](https://github.com/hamster007Github/OpenCodeStatusPlugin/actions/workflows/ci.yml/badge.svg)](https://github.com/hamster007Github/OpenCodeStatusPlugin/actions/workflows/ci.yml)

Provider status for OpenCode Go, inside OpenCode Desktop.

OpenCode Go can degrade or go down in the middle of a session, and nothing in the desktop app tells
you. This plugin polls the official OpenCode status feed and shows the parts you care about — Go and
its models — where you already look: a compact pill above the composer, a side panel with the
detail, and a settings page that decides what is shown.

## What it shows

| Surface | Content |
| --- | --- |
| Composer pill | One line: `OpenCode [scope] mark` — `OpenCode [Go] 🟢` operational, `OpenCode [Go] 🟡` degraded or partly unknown, `OpenCode [Go] 🔴` outage, `OpenCode [Go] ❔️` unknown or stale. Its menu lists the watched services with their state and reason, names models that are not operational, marks stale data, says when the last check failed, and opens the panel. |
| Side panel | Per-service and per-model state with the reason (`errors`, `upstream`, `latency`, `availability`, `monitoring`), the time since the current state began, median time to first token and tokens per second, ongoing incidents with their latest update, the 7-day history strip, the age of the last check, the reason of a failed check, and a stale warning. |
| Settings page | Which services and models are watched, whether speed, incidents and history are shown, when the plugin may notify, and the debug recording. |
| CLI/TUI | Footer mark `[Go] 🟢` — the desktop pill without the `OpenCode` prefix, because terminal width is limited — in both the home footer and the session prompt footer (each can be turned off) and `/provider-status`, which lists the watched services and drills into their models. Incidents are one more entry. |
| Command | `provider-status.open` opens the panel from the command palette. The side panel's **+** menu lists it too. `provider-status.diagnostics`, or `/provider-status-diagnostics` in the composer, saves a [diagnostics report](#report-a-problem). |

The pill is one line: the product, the watched scope and a mark. It never carries a number, a unit
or a model id: those need room, a baseline and a unit, and they live in the panel.

Deliberately not shown:

- **Models in the pill menu.** A model's state means little without its reason and speed, and the
  panel shows both with units. The menu answers "which service is not healthy" and gets out of the
  way.
- **Per-service history strips.** One strip for the watched scope answers "was it like this
  before?"; six would double the panel and repeat the answer.
- **Resolved incidents.** The 7-day strip covers the past. The status page keeps the full list, and
  the panel links to it.
- **The feed's overall `status`.** It counts services the user does not watch. The pill and the
  panel derive their state from the watched scope only, so a free-tier outage does not alarm a Go
  user.

## Screenshots

**Desktop.** The pill sits above the composer and answers one question in one line — which scope,
which state. The arrow marks what this plugin adds to the app.

<a href="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/desktop-pill.png">
  <img src="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/desktop-pill.png"
       alt="Composer with the pill OpenCode [Go] and a green mark above the prompt, the pill marked with an arrow"
       width="640">
</a>

The panel behind it carries the detail: per service and per model, with the reason, the time since the
state began, median time to first token, tokens per second, ongoing incidents and the 7-day strip.

<a href="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/desktop-panel.png">
  <img src="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/desktop-panel.png"
       alt="Provider status panel listing Go models with state, TTFT and tokens per second, plus ongoing incidents and a 7-day history strip"
       width="760">
</a>

**CLI.** The footer mark is the pill's scope and mark without the `OpenCode` prefix, because terminal
width is limited. The arrow marks it; `5.3K (1%)` and `ctrl+p commands` belong to the app.

<a href="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/tui-footer.png">
  <img src="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/tui-footer.png"
       alt="Terminal footer with [Go] and a green mark next to the app's context usage and key hint, the plugin mark marked with an arrow"
       width="760">
</a>

`/provider-status` is the panel's terminal counterpart:

<a href="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/tui-provider-status.png">
  <img src="https://raw.githubusercontent.com/hamster007Github/OpenCodeStatusPlugin/main/docs/images/tui-provider-status.png"
       alt="/provider-status list of the watched services and models with state, TTFT and tokens per second"
       width="760">
</a>

## Severity

One scale, used by every surface:

| State | Pill mark | Reads as |
| --- | --- | --- |
| `operational` | 🟢 green | nothing to do |
| `degraded` | 🟡 yellow | slower, partly failing, or the feed calls a watched model `unknown` |
| `outage` | 🔴 red | not usable |
| `unknown` | `❔️` | no usable data: no successful check yet, or the feed lacks the watched services |
| stale | `❔️` | no good answer for `staleAfterSeconds` (3 minutes by default) |
| stale, checking | `…` | desktop: the data is old and a new check is running |

`❔️` means that the plugin has no usable, current data. While it has, the pill is green, yellow or red. A
single failed check does not change that: the menu and the panel name it at once, and the mark follows
only when no check succeeds within `staleAfterSeconds`. The
feed can call a single model `unknown` (reason `monitoring`) while the service is operational, and does
not say why. That weighs as much as a degradation: the pill is yellow and its menu names the model. It
does not send a notification.
To ignore such a model, watch only the models you use.

The pill shows the mark only; the words are in its accessible name, its menu rows and the panel, so
colour is reinforcement and never the only signal. `unknown` and stale data never use the green
mark. Each mark is configuration (`lights`), so the pill can show words or another symbol set
instead.

## Data source

[`https://status.opencode.ai/api/status`](https://status.opencode.ai/api/status) is the JSON
snapshot behind <https://status.opencode.ai>. It is public, needs no key and is cached by the origin
for 15 seconds.

The endpoint sends no CORS header, so a browser window cannot call it directly. In OpenCode Desktop
the plugin's app half polls it once per app, through the app's own HTTP client, and every window
reads that result; in the CLI the TUI part polls it itself. No OpenCode server is involved, so a
session on a WSL or remote server shows the same status as a local one. The status page's HTML is
never parsed.

Every field, the service and reason enumerations, the speed units, the history buckets and the
staleness rules are documented in [`docs/status-feed.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/status-feed.md).

## Requirements

- OpenCode Desktop **2.6 or later**. From 2.6 the desktop loads window plugins written for its
  Psychoscript runtime; the older desktop plugin API this package used before 0.2.0 is gone, so an
  earlier desktop does not load the window part. The Psychoscript contract is experimental and may
  change between releases.
- OpenCode 2.x for the CLI/TUI part. On the machine that runs OpenCode Desktop the same
  plugin entry loads it; on a WSL or remote server use `cli.json`, see [Install](#install).
- This build was made against `@opencode/plugin` **2.6.1**.
- The plugin listed in the **global** `opencode.jsonc`: the desktop app reads plugins only from
  `opencode.json(c)`, and the global config is the one every window and every project sees.
- For development: Bun 1.x.

## Platforms

Windows, macOS and Linux. The plugin has no native code: the desktop part is two JavaScript bundles
the app loads, and the CLI part is one `fetch` plus the TUI API.

| Platform | Status |
| --- | --- |
| Windows | developed and verified here: pill, panel, settings page, live feed; CI verifies the build and tests |
| Linux, macOS | CI verifies the build and tests on Ubuntu and macOS; a load in the desktop app is not yet verified |

Notes:

- The global config lives at `~/.config/opencode/opencode.json(c)` (or
  `$XDG_CONFIG_HOME/opencode/opencode.json(c)`) on every platform.
- Linux needs a colour emoji font (Noto Color Emoji is standard on desktop distributions) for the
  default marks. Without one, set `lights` to text, for example
  `{"operational":"OK","degraded":"WARN","outage":"DOWN","unknown":"?","stale":"?"}`.
- Notifications follow the app's notification settings and need a notification daemon on Linux.

## Install

Add it to the **global** config, with the command or by editing the file:

```sh
opencode plugin add opencode-status-plugin
```

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "plugins": ["opencode-status-plugin"],
}
```

The CLI on the same machine reads this entry too; it needs no `cli.json` entry.

### WSL and remote servers

The status does not depend on where a session runs. Configure the plugin where it is displayed:

| You want the status in | Add the plugin to |
| --- | --- |
| OpenCode Desktop, for local, WSL and remote sessions | `opencode.jsonc` on the machine that runs the desktop |
| The CLI inside WSL or on a remote machine | `~/.config/opencode/cli.json` there, **not** its `opencode.jsonc` |

```jsonc
// ~/.config/opencode/cli.json inside WSL or on the remote machine
{
  "plugins": [{ "package": "opencode-status-plugin", "options": { "services": ["go"] } }]
}
```

Only the terminal reads `cli.json`. An entry in the `opencode.jsonc` of a WSL or remote server is
offered to the desktop as well: sessions on that server then run that server's copy of the desktop
part, with its own version, options and status data. The copies do not share anything, so after a
switch the pill can briefly show an old status as `❔️`, and an update on one side does not reach the
other.

List the plugin in one place only. A second entry in the project config loads another instance with
the same id, and the desktop app reports the plugin as failed.

### Permission the desktop asks for

The desktop part declares one capability, `network`, because its app half fetches the public status
feed (`https://status.opencode.ai/api/status`, or your `apiUrl`) through the app's HTTP client. It
sends no credentials, calls no OpenCode server and reaches for nothing else. Without the permission
no status arrives, and after 30 seconds the pill says so; it never shows health it did not fetch.

Up to 0.2.x the plugin asked for `server-write` instead, to read a cache kept by its server part.
That part is gone in 0.3.0.

## Update

A configured plugin does not update itself. OpenCode checks unpinned npm plugins when its server
starts, but it keeps the installed version until you ask it to update:

```sh
opencode plugin check                            # is anything outdated?
opencode plugin update                           # every outdated package plugin
opencode plugin update opencode-status-plugin    # just this one
opencode plugin list                             # what is installed
```

An entry pinned to an exact version (`"opencode-status-plugin@0.1.1"`) is skipped by both commands:
drop the version, or run `opencode plugin add opencode-status-plugin@0.2.2`. A local path is never
updated by the CLI, because you edit that directory yourself.

Plugin changes reload without a restart. If the CLI still shows the old version, restart the shared
service and check it:

```sh
opencode service restart
opencode service status
```

In Desktop, **Settings → Extensions → Plugins** shows the installed version, and its **Reload** button
loads a plugin again after a failed start. The per-plugin switch there only hides the desktop UI; to
turn the plugin off entirely, add `"-provider-status"` to `plugins`.

## Configuration

Options are passed in the plugin entry. OpenCode reloads the plugin when they change.

| Option | Default | Meaning |
| --- | --- | --- |
| `services` | `["go"]` | Services to watch: `console`, `logs`, `inference`, `go`, `payg`, `free`. Unknown names are dropped; an empty result falls back to `go`. |
| `models` | `"all"` | `"all"`, or an array of model ids to watch within the selected services. `[]` means `"all"`. |
| `showSpeed` | `true` | Show median time to first token and tokens per second in the panel. |
| `showIncidents` | `true` | Show ongoing incidents and their latest update. |
| `showHistory` | `true` | Show the 7-day history strip in the panel. |
| `intervalSeconds` | `60` | Poll interval, clamped to 30–3600 seconds. The origin caches for 15 seconds, so faster buys nothing. |
| `staleAfterSeconds` | `180` | Age at which a snapshot is stale and the pill shows `❔️`, clamped to at least the poll interval. |
| `notify` | `"off"` | `"off"`, `"degraded"` or `"outage"`: a system notification when the watched scope reaches that state. |
| `tuiHomeFooter` | `true` | Show the status mark in the CLI home footer. |
| `tuiPromptFooter` | `true` | Show it in the session prompt footer as well. |
| `tuiNotify` | `"off"` | `"off"`, `"degraded"` or `"outage"`: a terminal notification for the watched scope. Separate from `notify`. |
| `apiUrl` | the official endpoint | Override for testing against a mirror. HTTPS only, or plain HTTP on `localhost`/`127.0.0.1`. |
| `lights` | `{"operational": "🟢",`<br>`"degraded": "🟡",`<br>`"outage": "🔴",`<br>`"unknown": "❔️",`<br>`"stale": "❔️"}` | The mark the pill shows for each state. Any text or symbol works; `stale` covers old data. |
| `debug` | `false` | Desktop only: keep a debug recording in memory for the [diagnostics report](#report-a-problem). |

```jsonc
{
  "plugins": [
    {
      "package": "opencode-status-plugin",
      "options": {
        "services": ["go", "inference"],
        "models": ["deepseek-v4.1-flash", "glm-5.3-flash"],
        "showSpeed": true,
        "notify": "outage",
        "tuiPromptFooter": true,
        "tuiNotify": "degraded",
        "lights": { "degraded": "WARN", "outage": "DOWN" }
      }
    }
  ],
}
```

**Settings → Extensions → Provider status** edits the same scope, switches and pill marks per app,
and takes precedence over the options. The settings store holds overrides only: a field you never
touched stays absent, so a changed option still applies. At least one service and one model always
stay watched.

Notifications are opt-in. They are limited to the watched scope, and the app deduplicates them by
event id, so several open windows notify once.

The CLI reads the plugin options only. Its footer placement and notification level are not part of
the desktop settings store; set `tuiHomeFooter`, `tuiPromptFooter` and `tuiNotify` in the plugin
entry. The CLI copy is English-only in this version.

The CLI has two footer slots: `home.footer.status` on the start screen, and `prompt.footer.status`
inside a session. If OpenCode restores a session on launch, you are not on the home screen; close
its tab (`Ctrl+X`, then `W`) to get back to home. Both slots show the same `[Go] 🟢` mark once the
first poll has answered.

## Report a problem

If the desktop shows an old or unknown status although the feed is fine, a diagnostics report shows
where the update got lost.

1. Switch on **Settings → Extensions → Provider status → Debug recording**, or set `"debug": true`.
   The recording has to run *before* the fault appears. It is off by default, and it survives a
   restart of the app only as a setting: the recorded events live in memory.
2. When the fault is visible, do **not** press **Check now** and do not reload the plugin; both can
   clear it. Type `/provider-status-diagnostics` in the composer, or run **Provider status: save
   diagnostics** from the command palette. The report is on the clipboard and in the
   plugin's data folder, which opens, as `provider-status-<date>-<time>.txt`. Delete old reports there
   yourself.
3. Read the text, then paste it into the issue. Mention whether the window was minimised, the computer
   slept, or the network changed.

The report holds check times, errors, timer gaps, focus and visibility changes of the window, what the
pill showed, the states of the watched services and of their models that are not operational, and the
plugin's own console lines. Nothing is sent anywhere. Addresses other than the official endpoint and
file paths are replaced, and session tabs are only numbered, but read it before you post it. The CLI has no recording.

## How it works

The desktop and the CLI each poll the public feed themselves; no OpenCode server is involved. In the
desktop, an app half polls once per app and shares the result with every window, which only renders
it. In the CLI, the TUI part polls by itself. The diagrams, the refresh path, the local and remote
plugin copies and a source map are in
[`docs/architecture.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/architecture.md).

## Development

```sh
bun install          # creates bun.lock; commit it
bun run typecheck
bun test
bun run build        # emits dist/gui/: plugin.toml, init.js, app.js and locales/
bun run dev          # rebuilds dist/gui/ on every change
```

For local development, point your **global** config at this folder instead of the published
package:

```jsonc
// ~/.config/opencode/opencode.jsonc
{
  "plugins": [{ "package": "C:/path/to/OpenCodeStatusPlugin", "options": { "services": ["go"] } }],
}
```

List it in one place only (see Install), then open **Settings → Extensions → Plugins** and check that
it loaded. Start the app with `--plugin-hot` to reload the
desktop part on every build.

The desktop part is two plain scripts, `init.js` (window half) and `app.js` (app half), plus the
manifest and the locales. The build bundles `src/psy/` and the status domain into them and leaves the
modules the app provides (`@opencode/plugin` and `@opencode/ui`) as `require` calls.
`test/gui.test.ts` runs both bundles against a fake host. It does not replace loading the plugin in
the app, which is the only place its layout shows.

The TUI part is loaded from `./src/tui.tsx`; it has no separate bundle. Run `opencode` with the
plugin in the global config to see the footer and `/provider-status`.

### Live API check

`bun run check:api` fetches the live endpoint and passes the response through the same
`fetchStatus` → `parsePayload` → `scopeStatus` path the CLI uses. It reports contract drift and
exits:

- `0` when the shape holds, or when the endpoint or the network is unreachable (inconclusive),
- `1` only when the endpoint answers with a payload that no longer matches the contract.

A scheduled **API contract** workflow runs it daily and on demand. It is deliberately separate from
pull request CI: a status outage or a GitHub network problem must never block a change.

## Releasing

The version lives in `package.json` and must be bumped for every publish, because npm refuses a
duplicate version. Notes go in `CHANGELOG.md`; the full runbook is
[`docs/releasing.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/releasing.md).

```sh
bun run typecheck && bun test && bun run build && bun run check:api
bun pm pack --dry-run      # the tarball: src, dist, README, LICENSE, CHANGELOG
```

Publishing needs npm ≥ 11.15 and Node ≥ 22.14. The maintainer account uses a security key as its
second factor, so a release goes through `npm stage publish` and an approval in the browser instead of
a terminal one-time password; later releases run in the manual **Publish** workflow with npm Trusted
Publishing (OIDC). Both paths, the trusted-publisher setup, the tarball smoke test and the
post-publish checks are in [`docs/releasing.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/releasing.md).

## Not yet verified

- [ ] A load in OpenCode Desktop on Linux or macOS
- [ ] A session on a remote server other than WSL (WSL sessions are verified)

## Contributing

Issues and pull requests are welcome. Keep the payload handling defensive, keep the pill compact,
and run `bun run typecheck` and `bun test` before opening a pull request. See
[CONTRIBUTING.md](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/CONTRIBUTING.md),
[SECURITY.md](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/SECURITY.md) and
[CODE_OF_CONDUCT.md](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/CODE_OF_CONDUCT.md).
The architecture is in
[`docs/architecture.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/architecture.md),
the feed contract in
[`docs/status-feed.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/status-feed.md),
the release runbook in
[`docs/releasing.md`](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/docs/releasing.md).

## License

MIT — see [LICENSE](https://github.com/hamster007Github/OpenCodeStatusPlugin/blob/main/LICENSE).
