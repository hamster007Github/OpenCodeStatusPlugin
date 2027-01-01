# Architecture

How the plugin gets the status from the feed to the screen. The feed itself (fields, enumerations,
units, staleness) is described in [`status-feed.md`](status-feed.md); what the user sees and every
option are in the [README](../README.md).

## Overview

There is no server part. The status is the same for everyone, so the desktop and the CLI each poll
the public feed themselves, and no OpenCode server is involved. Why, and what it replaced:
[Decision: no server part](#decision-no-server-part).

```mermaid
flowchart TD
  feed[("status.opencode.ai/api/status")]

  subgraph desktop["OpenCode Desktop (one process)"]
    app["App half<br/>one per plugin copy<br/>poll, validate, keep last good"]
    cache[("Store.Memory 'cache'<br/>the view")]
    refresh[("Store.Memory 'refresh'<br/>poll-now requests")]
    win["Every window<br/>pill, panel, settings page, command"]
  end

  subgraph cli["opencode CLI (one per process)"]
    tui["TUI part<br/>poll, validate, keep last good"]
    tuiui["Footer mark,<br/>/provider-status"]
  end

  feed -- "Http.FetchAsync (network capability)" --> app
  app -- "writes" --> cache
  cache -- "Changed, read" --> win
  win -- "writes on Refresh" --> refresh
  refresh -- "Changed or 2 s watch" --> app

  feed -- "fetch" --> tui
  tui --> tuiui
```

- **The app half** (`src/psy/app.ts`) runs once per desktop process, before any window. It fetches
  the feed with the host's HTTP client, because the endpoint sends no CORS header, and writes the
  view to the plugin's in-memory store `cache`.
- **A window** (`src/psy/init.ts`) only reads `cache`, and redraws when it changes. It never fetches
  the endpoint and never calls a server.
- **The TUI part** (`src/tui.tsx`, `src/tui/data.ts`) runs the same poller in the CLI process with
  the runtime's `fetch`, and reads the plugin options instead of the desktop's settings store.

## Decision: no server part

Accepted for 0.3.0, 2026-12-21.

**Context.** The status of OpenCode's hosted services is the same for every user and every server.
Up to 0.2.x a server part polled the feed and the desktop windows read it over the plugin RPC. In a
session on a WSL or remote server that failed with `Remote plugin cannot target server "local"` or
`RPC is unavailable`, so the pill there never showed a status. The feed sends no CORS header, so a
window cannot fetch it directly.

**Options.**

1. **Client-side pollers (chosen).** The desktop's app half fetches the feed with the host's HTTP
   client (`network` capability) and shares the view through `Store.Memory`; windows only render it.
   The CLI's TUI part polls with its own `fetch`.
2. **Server part with RPC (0.2.x).** A plugin on the OpenCode server polls, caches and serves the
   view over RPC to the windows and the TUI.

**Decision.** Option 1. The status does not depend on the server, so routing it through one only
added a failure mode: the RPC path broke for remote plugins and depended on what the remote server
had installed. Without a server part, a window shows the same status whichever server its session
runs on, and the desktop needs `network` instead of `server-write`.

**Consequences.**

- Works in host, WSL and remote sessions alike; verified in host and WSL sessions and in the CLI.
- One poll per desktop plugin copy and one per CLI process, instead of one per server. With the
  plugin in both the Windows and the WSL config the desktop polls twice. The feed allows this
  (`max-age=15`, polling every 60 s).
- The refresh request travels through a store, and the host does not promise that `Changed` reaches
  the app half, so the app half also watches the value every 2 seconds.
- The poller abandons a request the host never settles, for example while a remote server
  reconnects.
- Breaking change: the `opencode-status-plugin/rpc` export and the server entry are gone.

## Refresh

A window cannot fetch, so "Check now" asks the app half through a store.

```mermaid
sequenceDiagram
  participant W as Window
  participant R as Store 'refresh'
  participant A as App half
  participant F as Status feed
  participant C as Store 'cache'

  W->>W: busy = true (spinner)
  W->>R: Set(timestamp)
  alt Changed reaches the app half
    R-->>A: Changed
  else it does not
    A->>R: Get() on the 2-second watch, value is new
  end
  A->>F: poll (joins one already in flight)
  F-->>A: payload or error
  A->>C: Set(view)
  C-->>W: Changed, new checkedAt
  W->>W: busy = false
```

The host does not promise that `Changed` fires in the app half for a window's write, so the app half
also compares the value every 2 seconds. That reads memory and requests nothing, and each new value
polls once, whichever path sees it first. A window that hears nothing within 25 seconds stops showing
the spinner.

**Old data asks for itself.** When a window loads, gains focus or becomes visible, and the last check is
older than the poll interval, it sends the same request without a click. One request at a time: the
answer, even a failed one, counts as a recent check. While the data is stale and the request runs, the
pill shows `…` in the warning tone; without an answer it returns to the stale mark after 25 seconds.
The debug recording notes each of these requests as `refresh-old`, with the event and the age.

## Local and remote copies

The desktop reads plugins from `opencode.json(c)` on each server it connects to. A copy configured on
the app's own server is a local plugin; one configured only on a WSL or remote server reaches the
desktop as a remote plugin.

```mermaid
flowchart LR
  subgraph desktop["OpenCode Desktop"]
    subgraph local["Local copy (Windows config)"]
      la["App half"] --> lc[("cache")]
    end
    subgraph remote["Remote copy (WSL config)"]
      ra["App half"] --> rc[("cache")]
    end
    hw["Host session window"]
    ww["WSL session window"]
  end
  feed[("status feed")]

  feed --> la
  feed --> ra
  lc --> hw
  rc --> ww
```

- Each copy has its own app half and its own store, and a window reads the copy it was loaded with.
  The status works whichever config carries the plugin; with both configured, the desktop polls once
  per copy.
- With both configured, a WSL session runs the WSL copy, not the Windows one (observed with Desktop
  2.6.6: a command that only the Windows copy had was missing there). The copies can differ in version
  and options, and after a switch the pill can briefly show the other copy's old view. The README
  therefore recommends `opencode.jsonc` on the desktop's machine and `cli.json` for the CLI elsewhere.
- The remote copy's request still goes from the desktop straight to the feed, not through the WSL or
  remote server.

## The poller

`src/status/poller.ts` is shared by the app half and the TUI part.

- **A plain interval.** It polls at start and on every tick of a `setInterval`, so a machine that
  was suspended polls again on its first tick after waking.
- **One poll at a time.** A refresh or a tick joins a poll already in flight instead of starting a
  second one.
- **A poll that never answers is abandoned.** After `abandonAfterSeconds` (30 in the desktop, above
  its 20-second fetch timeout; 60 by default) the next tick or refresh records "the status request
  did not answer" and starts a new poll, and the late answer of the old one is ignored. A promise the
  host lost, for example while a remote server reconnected, cannot silence the poller.
- **Last good snapshot.** A failed attempt keeps the previous snapshot and records the error, so the
  surfaces name the failure. The snapshot counts until it is older than `staleAfterSeconds`, then the
  selectors call it stale. An error never turns into health.

## Debug recording

`src/status/diag.ts` keeps what each desktop half did in a ring buffer of 500 entries. It is off by
default; the `debug` option sets the start value and the settings page overrides it.

- **The switch needs no reload.** A reload can clear the fault that is being looked for. The app half
  reads the `prefs` store on `Changed` and on its 2-second watch, the window on its 5-second tick.
- **App half:** setup, dispose, every poll with trigger, duration, HTTP status and error, every write to
  `cache`, and gaps of its watch timer. It shares them, with a heartbeat every 10 seconds, through the
  in-memory store `diag-app`. The store is `null` while the recording is off.
- **Window half:** every view it loaded, gaps of its timer, focus, visibility and refresh requests, and
  `change-missed`: the `cache` store has a newer version than the one the window loaded.
- **The pill:** `pill-drawn` for every change of what the host drew, and the time of the last draw per
  session tab. The tabs are numbered, their session ids never reach the report.
- **The health:** `health` for every change of the watched state, with the services and the models that are
  not operational. It explains a mark that the service alone does not.
- **It only observes.** A missed change is recorded, not repaired, and the report triggers no poll.
- **The report** compares the window's view with the store's view, and adds both buffers and the plugin's
  own console lines. It replaces custom addresses and file paths, and never contains the snapshot. The user's command copies it and
  saves it in the plugin's data folder (`App.WriteDataFileAsync`); if saving fails, the copy remains. The
  downloads folder is not used, because `Workspace.SaveDownloadAsync` needs `workspace-write`.

## Facts the code keeps

- **The poller keeps a bounded snapshot, the surface applies the scope.** The settings page changes
  the watched scope without a reload, so the poller cannot be the only place that knows it. The view
  keeps every service in the feed, the ongoing incidents and 56 history buckets; the window and the
  CLI narrow that to their scope through the same selector.
- **The payload is untrusted.** Unknown states, unknown reasons, missing fields and non-numeric
  speeds degrade to `unknown` or to no value. A response that does not look like a status document
  keeps the previous snapshot and records the error; the view is stale once that snapshot is older than
  `staleAfterSeconds`. The `cache` store is parsed by the window too.
- **The window has one timer.** Every 5 seconds it redraws the check age, ends a refresh that was
  never answered, and says so when no view arrived within 30 seconds. It makes no request.
- **The origin's model list is `breakdown[]`.** `models[]` exists but is empty; both are read so a
  change upstream does not blank the panel.

## Source map

| Path | What it is |
| --- | --- |
| `gui/plugin.toml` | The desktop half's Psychoscript manifest; `./gui-experimental` points at its built copy in `dist/gui/`. |
| `src/psy/app.ts` | The app half: the desktop's poller and the `cache`, `refresh` and `diag-app` stores. |
| `src/psy/init.ts`, `panel.ts`, `settings.ts`, `notify.ts` | The window half: setup, pill and command; side panel; settings page; notifications. |
| `src/psy/stores.ts` | The store names both halves share. |
| `src/tui.tsx` | The `./tui` entry. |
| `src/tui/` | CLI controller (its poller), footer mark, detail dialogs, notifications and copy. |
| `src/status/` | The status domain: types, fetch, the shared poller, parsing, watched-scope selectors, formatting, the shared severity mark and the debug recording (`diag.ts`). |
| `src/copy.ts` | Translator-based labels shared by the window and the CLI. |
| `src/i18n.ts` | The English and German dictionaries; the build writes them to `dist/gui/locales/`, and the CLI reads them directly. |
| `scripts/build-gui.ts` | Builds `init.js` and `app.js`, one plain bundle each; the modules the app provides stay `require` calls. |
| `scripts/api-contract.ts` | The live API contract check; not shipped. |
