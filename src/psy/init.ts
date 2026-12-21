import { reasonWord, scopeLabel, serviceLabel, stateWord } from "../copy"
import { formatAge } from "../status/format"
import { LIGHT_KEYS, mergeLights } from "../status/lights"
import { statusMark, toneOf } from "../status/marks"
import { effectiveScope, resolveOptions } from "../status/options"
import { parseView } from "../status/parse"
import { noticeFor } from "./notify"
import { CACHE_STORE, REFRESH_STORE } from "./stores"
import { renderPanel } from "./panel"
import { renderSettings } from "./settings"
import { isStale, scopeStatus } from "../status/select"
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

const PANEL_ID = "status"
/** How often the window redraws the ages on screen ("checked 36 s") and re-evaluates staleness. */
const REDRAW_MS = 5000
/** A refresh that the app half has not answered by then stops showing as busy. */
const REFRESH_TIMEOUT_MS = 25000
/** With no view from the app half by then, the window says so instead of staying blank. */
const COLD_TIMEOUT_MS = 30000

__out.half = plugin.defineWindow((ctx: any) => {
  const { Store, I18n, Console } = ctx.services
  const t = (key: string): string => I18n.T(key)
  const prefs = Store.Value("prefs", {})
  const cache = Store.Memory(CACHE_STORE, null) as {
    Get(): unknown
    Changed: { Connect(callback: () => void): { Disconnect?(): void } }
  }
  const refreshStore = Store.Memory(REFRESH_STORE, 0) as { Set(value: number): void }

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

  const redrawAll = () => {
    pill?.Refresh()
    panel?.Refresh()
    settings?.Refresh()
  }

  /** Takes the app half's latest view. The store is untrusted like everything else: it is parsed. */
  const load = () => {
    const next = parseView(cache.Get())
    if (next) {
      const changed = next.checkedAt !== view?.checkedAt
      view = next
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
    panel?.Refresh()
    settings?.Refresh()
  }

  const busy = () => refreshingSince !== 0

  Console.Log(`provider-status window half set up, contract ${ctx.contract}, options ${JSON.stringify(ctx.options)}`)
  const watching = cache.Changed.Connect(load)
  load()

  // The ages on screen and the stale check are functions of the clock, so the tick redraws them. It
  // also ends a refresh the app half never answered, and says so when no view arrived at all. It reads
  // nothing and fetches nothing.
  const redraw = setInterval(() => {
    const now = Date.now()
    if (refreshingSince !== 0 && now - refreshingSince > REFRESH_TIMEOUT_MS) refreshingSince = 0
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

  prefs.Changed.Connect(redrawAll)

  pill = ctx.AddComposerPill({
    id: "status",
    order: 20,
    show: () => model(),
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
        refresh: () => void call("refresh"),
        busy,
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

  // One editor per light, created once: a field keeps its text between renders. It starts with the
  // user's own override, never with the default, so an untouched field stays empty.
  const editors = Object.fromEntries(
    LIGHT_KEYS.map((key) => [key, ctx.CreateEditor(((prefs.Get() ?? {}) as PrefsValue).lights?.[key] ?? "")]),
  ) as Record<LightKey, { Text(): string }>

  const savePrefs = (patch: PrefsValue) => prefs.Set({ ...((prefs.Get() ?? {}) as PrefsValue), ...patch })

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
        busy,
        editors,
        setPrefs: savePrefs,
        setLight: (key, value) => {
          const current = ((prefs.Get() ?? {}) as PrefsValue).lights ?? {}
          savePrefs({ lights: { ...current, [key]: value } as PrefsValue["lights"] })
        },
        refresh: () => void call("refresh"),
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
      const state = scoped?.state ?? "unknown"
      const brand = t("pill.brand")
      const name = scopeLabel(t, scope.services)

      const words = [brand, name, stateWord(t, state)]
      if (stale) words.push(t("state.stale"))

      return {
        label: `${brand} [${name}] ${statusMark(state, stale, lights)}`,
        icon: "status",
        // Unknown and stale never look healthy.
        tone: stale ? "warning" : toneOf(state),
        title: words.join(" · "),
        rows: menuRows(view, scoped, scope.services),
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
   */
  function menuRows(current: StatusView, scoped: ReturnType<typeof scopeStatus> | undefined, watched: readonly string[]) {
    const rows: Array<{ id: string; label: string; detail?: string; icon: string; tone?: string }> = []

    // SPIKE (0.3.0): one line per live app-half copy (heartbeat younger than 30 s), and a count.
    const now = Date.now()
    const live = Object.entries(spike.Get() ?? {}).filter(([, copy]) => now - copy.at < 30_000)
    rows.push({
      id: "spike-count",
      label: `app halves alive: ${live.length}`,
      icon: "status",
      tone: live.length === 1 ? "success" : "warning",
    })
    for (const [id, copy] of live) {
      rows.push({
        id: `spike-${id}`,
        label: `${id}: ${copy.ok ? `ok, ${copy.services} services` : `failed: ${copy.error}`}`,
        detail: `HTTP ${copy.status} · polls ${copy.polls} · up ${formatAge(now - copy.started)}`,
        icon: "status",
        tone: copy.ok ? "success" : "danger",
      })
    }

    if (!scoped) {
      rows.push({ id: "error", label: current.error ?? t("state.unknown"), icon: "status", tone: "warning" })
    } else if (scoped.services.length === 0) {
      rows.push({ id: "empty", label: `${watched.join(", ")} · ${t("pill.noMatch")}`, icon: "status", tone: "warning" })
    } else {
      rows.push(...serviceRows(scoped.services))
    }

    rows.push({
      id: "checked",
      label: current.fetchedAt === null ? t("panel.never") : `${t("panel.checked")} ${formatAge(Date.now() - current.fetchedAt)}`,
      icon: "status",
    })

    return rows
  }

  /** One row per watched service, with its state and reason. */
  function serviceRows(services: NonNullable<ReturnType<typeof scopeStatus>>["services"]) {
    return services.map((service) => ({
      id: service.service,
      label: serviceLabel(t, service.service),
      detail:
        service.reason === "none"
          ? stateWord(t, service.state)
          : `${stateWord(t, service.state)} · ${reasonWord(t, service.reason)}`,
      icon: service.state === "operational" ? "circle-check" : "status",
      tone: toneOf(service.state),
    }))
  }
})
