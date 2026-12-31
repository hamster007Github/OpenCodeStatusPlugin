import { reasonWord, scopeLabel, serviceLabel, stateWord } from "../copy"
import { createRecorder, formatReport, parseDiagState, reportFileName } from "../status/diag"
import { formatAge } from "../status/format"
import { LIGHT_KEYS, mergeLights } from "../status/lights"
import { statusMark, toneOf } from "../status/marks"
import { debugEnabled, effectiveScope, resolveOptions } from "../status/options"
import { parseView } from "../status/parse"
import { noticeFor } from "./notify"
import { CACHE_STORE, DIAG_STORE, REFRESH_STORE } from "./stores"
import { renderPanel } from "./panel"
import { renderSettings } from "./settings"
import { isStale, RANK, scopeStatus } from "../status/select"
import type { LightKey, PrefsValue, StatusView } from "../status/types"

/**
 * The window half for the Psychoscript desktop (OpenCode 2.6 and later).
 *
 * It is plain JavaScript once bundled: the host provides `@opencode/plugin` and runs `setup` once per
 * window. The window only renders: the app half (`app.ts`) polls the feed and puts its view in the
 * plugin's in-memory store, and every window reads that store. No server is involved, so a window
 * connected to a WSL or remote server shows the same status as a local one.
 *
 * The host's contract types are not part of this project's tsconfig (they declare globals that clash
 * with Bun's), so the context is typed loosely here.
 */
const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

/**
 * The build declares `var __out = {}` before the bundle and ends it with `module.exports =
 * __out.half`. That hands the half to the host without depending on how a bundler lowers an export.
 */
declare const __out: { half?: unknown }
/** The package version, filled in by the build. */
declare const __PLUGIN_VERSION__: string

const PANEL_ID = "status"
/** How often the window redraws the ages on screen ("checked 36 s") and re-evaluates staleness. */
const REDRAW_MS = 5000
/** A refresh that the app half has not answered by then stops showing as busy. */
const REFRESH_TIMEOUT_MS = 25000
/** With no view from the app half by then, the window says so instead of staying blank. */
const COLD_TIMEOUT_MS = 30000
/** The pill's mark while old data waits for a poll this window asked for. */
const CHECKING_MARK = "…"
/** How many models that are not operational the pill's menu names; the panel lists all of them. */
const MENU_MODELS = 3
/** A redraw that comes later than this is a gap in the debug recording. */
const REDRAW_GAP_MS = 15000
/** How many of the plugin's own console lines a report carries. */
const REPORT_CONSOLE_LINES = 50

__out.half = plugin.defineWindow((ctx: any) => {
  const { Store, I18n, Console } = ctx.services
  const t = (key: string): string => I18n.T(key)
  const prefs = Store.Value("prefs", {})
  const cache = Store.Memory(CACHE_STORE, null) as {
    Get(): unknown
    Version?(): number
    Changed: { Connect(callback: () => void): { Disconnect?(): void } }
  }
  const refreshStore = Store.Memory(REFRESH_STORE, 0) as { Set(value: number): void }
  const appDiag = Store.Memory(DIAG_STORE, null) as { Get(): unknown }

  /** This window's part of the debug recording. It only observes: a fault it sees is not repaired. */
  const recorder = createRecorder({ gapMs: REDRAW_GAP_MS })
  const syncDebug = () => {
    if (recorder.set(debugEnabled(resolveOptions(ctx.options), (prefs.Get() ?? {}) as PrefsValue))) {
      pillDraws.clear()
      lastHealth = undefined
    }
    // The recording may just have started, or the watched scope changed: neither waits for the next poll.
    if (view) recordHealth(view)
  }
  /** The watched states as last recorded, so that only a change is an event. */
  let lastHealth: string | undefined
  /** What the host last drew as the pill, per session. The report numbers the sessions and never names them. */
  const pillDraws = new Map<string, { tab: number; shown: string; at: number }>()
  /** The store version this window drew from, and the newest one it recorded as missed. */
  let loadedVersion: number | undefined
  let missedVersion: number | undefined

  let view: StatusView | undefined
  let pill: { Refresh(): void } | undefined
  let panel: { Refresh(): void } | undefined
  let settings: { Refresh(): void } | undefined
  /** When this window asked for a refresh that has not landed yet, or zero. */
  let refreshingSince = 0
  const startedAt = Date.now()

  /** The last notice this window sent, so a redraw of the same view does not repeat it. */
  let lastNotice: string | null = null

  /** Tells the user about a new incident in the watched scope, if they opted in. */
  const announce = (current: StatusView) => {
    try {
      const notice = noticeFor(current, resolveOptions(ctx.options), (prefs.Get() ?? {}) as PrefsValue, t, ctx.id)

      // Healthy again: the next incident may notify.
      if (!notice) {
        lastNotice = null
        return
      }
      if (notice.id === lastNotice) return
      lastNotice = notice.id

      // The same `id` in another window is deduplicated by the host.
      ctx.services.Notifications.Notify({ id: notice.id, title: notice.title, body: notice.body, variant: notice.variant })
    } catch (cause) {
      Console.Warn("provider-status notification failed:", cause instanceof Error ? cause.message : String(cause))
    }
  }

  /** Records which watched services and models are not operational: it explains the pill's mark. */
  const recordHealth = (current: StatusView) => {
    if (!recorder.on() || !current.snapshot) return
    const scoped = scopeStatus(current.snapshot, effectiveScope(resolveOptions(ctx.options), (prefs.Get() ?? {}) as PrefsValue))
    const services = scoped.services.map((service) => `${service.service}=${service.state}`).join(", ")
    const models = scoped.models
      .filter((model) => model.state !== "operational")
      .map((model) => `${model.service}/${model.id}=${model.state}/${model.reason}`)
      .join(", ")
    const health = `${scoped.state} ${services} ${models}`
    if (health === lastHealth) return
    lastHealth = health
    recorder.record("health", { state: scoped.state, services, notOperational: models || "none" })
  }

  const redrawAll = () => {
    pill?.Refresh()
    panel?.Refresh()
    settings?.Refresh()
  }

  /** Takes the app half's latest view. The store is untrusted like everything else: it is parsed. */
  const load = () => {
    loadedVersion = cache.Version?.()
    const stored = cache.Get()
    const next = parseView(stored)
    recorder.record("load", { version: loadedVersion, checkedAt: next?.checkedAt, accepted: next !== null })
    if (next) {
      const changed = next.checkedAt !== view?.checkedAt
      view = next
      recordHealth(next)
      if (changed) {
        refreshingSince = 0
        announce(next)
      }
    }
    redrawAll()
  }

  /** Asks the app half for a poll now; the answer arrives as a store change. */
  const refresh = () => {
    refreshingSince = Date.now()
    refreshStore.Set(refreshingSince)
    recorder.record("refresh-asked")
    redrawAll()
  }

  const busy = () => refreshingSince !== 0

  /**
   * Asks for a poll when the user comes back to data older than one poll interval, instead of leaving an
   * old status on screen until the next interval. A session on a WSL or remote server can run that
   * server's own copy of the plugin, whose data may be old after a switch. One request at a time; an
   * attempt that just failed is recent as well, so a dead network is not asked on every focus.
   */
  const refreshIfOld = (reason: string) => {
    // Without a view the app half is only starting, and it polls at start by itself.
    if (busy() || !view) return
    const age = view.checkedAt === null ? null : Date.now() - view.checkedAt
    if (age !== null && age <= view.intervalSeconds * 1000) return
    recorder.record("refresh-old", { reason, ms: age })
    refresh()
  }

  Console.Log(`provider-status window half set up, contract ${ctx.contract}, options ${JSON.stringify(ctx.options)}`)
  syncDebug()
  recorder.record("setup")
  const watching = cache.Changed.Connect(load)
  load()
  refreshIfOld("load")

  // The ages on screen and the stale check are functions of the clock, so the tick redraws them. It
  // also ends a refresh the app half never answered, and says so when no view arrived at all. It reads
  // nothing and fetches nothing.
  const redraw = setInterval(() => {
    const now = Date.now()
    syncDebug()
    recorder.tick()
    if (recorder.on()) {
      const version = cache.Version?.()
      if (version !== loadedVersion && version !== missedVersion) {
        missedVersion = version
        recorder.record("change-missed", { version, loaded: loadedVersion })
      }
    }
    if (refreshingSince !== 0 && now - refreshingSince > REFRESH_TIMEOUT_MS) {
      refreshingSince = 0
      recorder.record("refresh-unanswered")
    }
    if (!view && now - startedAt > COLD_TIMEOUT_MS) {
      view = {
        fetchedAt: null,
        checkedAt: null,
        staleAfterSeconds: 180,
        intervalSeconds: 60,
        apiUrl: "",
        snapshot: null,
        error: t("panel.noData"),
      }
    }
    redrawAll()
  }, REDRAW_MS)
  ctx.Disposing?.Connect(() => {
    clearInterval(redraw)
    watching?.Disconnect?.()
  })

  prefs.Changed.Connect(() => {
    syncDebug()
    redrawAll()
  })
  ctx.FocusChanged?.Connect((focused: boolean) => {
    recorder.record("focus", { focused })
    if (focused) refreshIfOld("focus")
  })
  ctx.services.App?.VisibilityChanged?.Connect((visible: boolean) => {
    recorder.record("visibility", { visible })
    if (visible) refreshIfOld("visible")
  })

  /** This plugin's own console lines: a second channel, should the shared store itself be at fault. */
  const consoleLines = (): Array<{ level: string; message: string; count: number }> => {
    try {
      const lines = Console.Lines() as Array<{ plugin: string; level: string; message: string; count: number }>
      return lines.filter((line) => line.plugin === ctx.id).slice(-REPORT_CONSOLE_LINES)
    } catch {
      return []
    }
  }

  /**
   * Saves the report in the plugin's data folder and puts it on the clipboard. It polls nothing and
   * repairs nothing, so a fault stays visible. The clipboard comes first: it still works when saving
   * fails. The downloads folder would need `workspace-write`; the plugin's own folder needs nothing.
   */
  const saveDiagnostics = async () => {
    const options = resolveOptions(ctx.options)
    const { App, System, Toast } = ctx.services
    const now = Date.now()
    const text = formatReport({
      now,
      version: __PLUGIN_VERSION__,
      contract: String(ctx.contract),
      recording: recorder.on(),
      intervalSeconds: options.intervalSeconds,
      staleAfterSeconds: options.staleAfterSeconds,
      apiUrl: options.apiUrl,
      window: { view, version: loadedVersion, lastTick: recorder.lastTick(), events: recorder.entries(), pills: [...pillDraws.values()] },
      store: { view: parseView(cache.Get()), version: cache.Version?.() },
      app: parseDiagState(appDiag.Get()),
      console: consoleLines(),
    })
    System.CopyText(text)

    let path: string | undefined
    let error: string | undefined
    try {
      // Newer than the pinned contract types, so an older app may not have it.
      if (typeof App?.WriteDataFileAsync !== "function") throw new Error("this OpenCode version cannot save plugin files")
      const name = reportFileName(now, System.UtcOffset(now))
      const saved: unknown = await App.WriteDataFileAsync(name, text)
      if (saved === false) throw new Error("the app did not save the file")
      error = (saved as { error?: string } | null | undefined)?.error
      const folder = String(App.PluginDataDir())
      path = `${folder}${folder.includes("\\") ? "\\" : "/"}${name}`
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
    }

    if (path && !error) {
      Toast?.Success(t("settings.debug.saved"), path)
      try {
        System.Reveal(path)
      } catch (cause) {
        Console.Warn("provider-status report folder not opened:", cause instanceof Error ? cause.message : String(cause))
      }
    } else {
      Console.Warn("provider-status report not saved:", error ?? "no path returned")
      Toast?.Info(t("settings.debug.notSaved"), error)
    }
  }

  pill = ctx.AddComposerPill({
    id: "status",
    order: 20,
    show: (props?: { sessionId?: string }) => {
      const shown = model()
      if (recorder.on()) {
        const session = props?.sessionId ?? ""
        const before = pillDraws.get(session)
        const tab = before?.tab ?? pillDraws.size + 1
        const text = shown?.title ?? "hidden"
        // Only a change is an event; the report has the time of the last draw.
        if (before?.shown !== text) recorder.record("pill-drawn", { tab, shown: text })
        pillDraws.set(session, { tab, shown: text, at: Date.now() })
      }
      return shown
    },
    // The popover is drawn from UI nodes, not from `rows`: a click then opens the same list the pill
    // reports, in the host's own menu frame.
    renderMenu: () => renderMenu(model()),
  })

  panel = ctx.AddPanel({
    id: PANEL_ID,
    title: t("panel.title"),
    description: t("panel.description"),
    icon: "status",
    order: 20,
    render: () => {
      const options = resolveOptions(ctx.options)
      const overrides = (prefs.Get() ?? {}) as PrefsValue
      return renderPanel(view, {
        ui,
        t,
        now: () => Date.now(),
        openPage: (url) => ctx.services.System.OpenExternal(url),
        refresh,
        busy: busy(),
        scope: effectiveScope(options, overrides),
        options,
        prefs: overrides,
      })
    },
  })

  ctx.AddCommand({
    id: "open",
    title: t("command.open"),
    keywords: "status provider go health",
    run: () => ctx.services.Layout.OpenPanel(PANEL_ID),
  })

  ctx.AddCommand({
    id: "diagnostics",
    title: t("command.diagnostics"),
    keywords: "status provider debug report log",
    slash: { name: "provider-status-diagnostics" },
    run: saveDiagnostics,
  })

  // One editor per light, created once: a field keeps its text between renders. It starts with the
  // user's own override, never with the default, so an untouched field stays empty.
  const editors = Object.fromEntries(
    LIGHT_KEYS.map((key) => [key, ctx.CreateEditor(((prefs.Get() ?? {}) as PrefsValue).lights?.[key] ?? "")]),
  ) as Record<LightKey, { Text(): string }>

  const savePrefs = (patch: PrefsValue) => {
    prefs.Set({ ...((prefs.Get() ?? {}) as PrefsValue), ...patch })
    syncDebug()
  }

  settings = ctx.AddSettingsPage({
    id: "status",
    title: t("settings.title"),
    description: t("settings.description"),
    icon: "status",
    render: () => {
      const options = resolveOptions(ctx.options)
      return renderSettings({
        ui,
        t,
        now: () => Date.now(),
        view,
        options,
        prefs: (prefs.Get() ?? {}) as PrefsValue,
        busy: busy(),
        editors,
        setPrefs: savePrefs,
        setLight: (key, value) => {
          const current = ((prefs.Get() ?? {}) as PrefsValue).lights ?? {}
          savePrefs({ lights: { ...current, [key]: value } as PrefsValue["lights"] })
        },
        refresh,
        saveDiagnostics,
      })
    },
  })

  /** What the pill shows now, or `undefined` while there is nothing true to say. */
  function model() {
      // Before the first answer there is nothing true to say, so the pill stays away.
      if (!view) return undefined
      if (view.snapshot === null && view.error === null) return undefined

      const options = resolveOptions(ctx.options)
      const overrides = (prefs.Get() ?? {}) as PrefsValue
      const scope = effectiveScope(options, overrides)
      const lights = mergeLights(options.lights, overrides.lights)
      const scoped = view.snapshot ? scopeStatus(view.snapshot, scope) : undefined
      const stale = isStale(view, Date.now())
      const checking = stale && busy()
      const state = scoped?.state ?? "unknown"
      const brand = t("pill.brand")
      const name = scopeLabel(t, scope.services)

      const words = [brand, name, stateWord(t, state)]
      if (stale) words.push(t("state.stale"))
      if (checking) words.push(t("panel.checking"))

      return {
        label: `${brand} [${name}] ${checking ? CHECKING_MARK : statusMark(state, stale, lights)}`,
        icon: "status",
        // Unknown and stale never look healthy.
        tone: stale ? "warning" : toneOf(state),
        title: words.join(" · "),
        rows: menuRows(view, scoped, scope.services, stale),
      }
  }

  const TOKEN: Record<string, string> = {
    success: "status-success",
    warning: "status-warning",
    danger: "status-danger",
    accent: "accent",
  }

  /** The menu's content: one line per row, its icon in the severity colour. */
  function renderMenu(shown: ReturnType<typeof model>) {
    if (!shown) return undefined

    // `col` stacks the rows; a `box` lays its children on top of each other.
    return ui.col(
      { pad: 8, gap: 6, align: "start" },
      shown.rows.map((row) =>
        ui.row({ gap: 8 }, [
          ui.icon(row.icon, { color: TOKEN[row.tone ?? ""] ?? "icon-weak" }),
          ui.text(row.label, { color: "text-chrome" }),
          row.detail ? ui.text(row.detail, { color: "text-weak" }) : null,
        ]),
      ).concat([
        // The action stands apart from the status rows above it.
        ui.divider({ w: "full" }),
        // The pill answers "is Go healthy?"; the panel answers "what exactly?". This opens it, with
        // the side region, so nobody has to find the sidebar toggle.
        // A row in the same shape as the ones above, so icon and text line up with them.
        ui.row(
          {
            w: "full",
            gap: 8,
            align: "center",
            py: 4,
            hover: "surface-hover",
            cursor: "pointer",
            role: "button",
            label: t("pill.open"),
            onPress: () => ctx.services.Layout.OpenPanel(PANEL_ID),
          },
          [
            ui.icon("status", { color: "text-interactive" }),
            ui.text(t("pill.open"), { color: "text-interactive", weight: "medium" }),
            ui.spacer({ grow: 1 }),
            ui.icon("chevron-right", { color: "text-interactive" }),
          ],
        ),
      ]),
    )
  }

  /**
   * The menu always has rows, so a click always opens something. A missing answer says why, a scope the
   * feed does not know says which services it looked for, and the age of the last check closes the list.
   * After a failed check the old rows stay, and the age of the last good check follows. The reason can be
   * a long system message, so the panel shows it: the menu's frame does not wrap its rows.
   */
  function menuRows(
    current: StatusView,
    scoped: ReturnType<typeof scopeStatus> | undefined,
    watched: readonly string[],
    stale: boolean,
  ) {
    const rows: Array<{ id: string; label: string; detail?: string; icon: string; tone?: string }> = []

    if (!scoped) {
      // Without any check yet, `error` is this window's own notice that it still waits.
      const label = current.checkedAt === null ? current.error : t("panel.failed")
      rows.push({ id: "error", label: label ?? t("state.unknown"), icon: "status", tone: "warning" })
    } else if (scoped.services.length === 0) {
      rows.push({ id: "empty", label: `${watched.join(", ")} · ${t("pill.noMatch")}`, icon: "status", tone: "warning" })
    } else {
      rows.push(...serviceRows(scoped.services, stale))
      // The models behind a mark the service row does not explain. The reason is in the panel: a model id
      // with it would run out of the menu's frame.
      // The worst come first, so the count at the end never hides the model that sets the mark.
      const affected = scoped.models
        .filter((model) => model.state !== "operational")
        .sort((a, b) => RANK[b.state] - RANK[a.state])
      for (const model of affected.slice(0, MENU_MODELS)) {
        rows.push({
          id: `model-${model.service}-${model.id}`,
          label: model.id,
          detail: stateWord(t, model.state),
          icon: "status",
          tone: stale ? "warning" : toneOf(model.state),
        })
      }
      if (affected.length > MENU_MODELS) rows.push({ id: "more-models", label: `+${affected.length - MENU_MODELS}`, icon: "status" })
    }

    // Without a snapshot the first row already says so.
    if (scoped && current.error !== null) {
      rows.push({ id: "error", label: t("panel.failed"), icon: "status", tone: "warning" })
    }

    const age = (at: number) => formatAge(Math.max(0, Date.now() - at))
    rows.push({
      id: "checked",
      label: current.checkedAt === null ? t("panel.never") : `${t("panel.checked")} ${age(current.checkedAt)}`,
      icon: "status",
      tone: stale ? "warning" : undefined,
    })
    if (current.error !== null && current.fetchedAt !== null) {
      rows.push({ id: "last-good", label: `${t("panel.lastGood")} ${age(current.fetchedAt)}`, icon: "status", tone: "warning" })
    }

    return rows
  }

  /** One row per watched service, with its state and reason. */
  function serviceRows(services: NonNullable<ReturnType<typeof scopeStatus>>["services"], stale: boolean) {
    return services.map((service) => ({
      id: service.service,
      label: serviceLabel(t, service.service),
      detail: [
        stateWord(t, service.state),
        service.reason === "none" ? null : reasonWord(t, service.reason),
        stale ? t("state.stale") : null,
      ]
        .filter(Boolean)
        .join(" · "),
      // Stale data never looks healthy: no green check, a warning tone.
      icon: service.state === "operational" && !stale ? "circle-check" : "status",
      tone: stale ? "warning" : toneOf(service.state),
    }))
  }
})
