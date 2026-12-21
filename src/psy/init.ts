import { reasonWord, scopeLabel, serviceLabel, stateWord } from "../copy"
import { formatAge } from "../status/format"
import { LIGHT_KEYS, mergeLights } from "../status/lights"
import { statusMark, toneOf } from "../status/marks"
import { effectiveScope, resolveOptions } from "../status/options"
import { parseView } from "../status/parse"
import { noticeFor } from "./notify"
import { renderPanel } from "./panel"
import { renderSettings } from "./settings"
import { isStale, scopeStatus } from "../status/select"
import type { LightKey, PrefsValue, StatusView } from "../status/types"

/**
 * The window half for the Psychoscript desktop (OpenCode 2.6 and later).
 *
 * It is plain JavaScript once bundled: the host provides `@opencode/plugin` and runs `setup` once per
 * window. The window only renders the server's cache. It reads it over RPC and never fetches the
 * status endpoint. The server's `changed` event, a reconnect, the first load and the redraw tick's
 * quiet-cache check are the triggers; the window never polls the status feed.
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

const RPC_ID = "provider-status"
const PANEL_ID = "status"
/** The server polls about once a minute; a reload more often than this adds nothing. */
const MIN_RELOAD_MS = 5000
/** How often the window redraws its ages and checks whether its cache read has gone quiet. */
const REDRAW_MS = 5000
/** Extra time past one poll interval before an event-less window re-reads the server's cache. */
const SYNC_GRACE_MS = 15000
/** How many redraw ticks a failed read backs off, at most. */
const MAX_BACKOFF_TICKS = 4
const TIMEOUT_SECONDS = 20

// The poller lives on the app's own server, and the status is app-wide. A window connected to another
// server (a WSL or remote one) still reads this cache, so that server does not need the plugin.
const APP_SERVER = "local"

__out.half = plugin.defineWindow((ctx: any) => {
  const { Server, Store, I18n, Console } = ctx.services
  const t = (key: string): string => I18n.T(key)
  const prefs = Store.Value("prefs", {})
  // SPIKE (0.3.0): what the app half saw, shared through the in-memory store.
  const spike = Store.Memory("spike-copies", {}) as {
    Get(): Record<string, { at: number; started: number; ok: boolean; status: number; error: string | null; services: number; polls: number }>
    Changed: { Connect(callback: () => void): unknown }
  }

  let view: StatusView | undefined
  let pill: { Refresh(): void } | undefined
  let panel: { Refresh(): void } | undefined
  let settings: { Refresh(): void } | undefined
  let busy = false
  /** Local time of the last successful cache read. Zero until the first answer. */
  let loadedAt = 0
  /** Consecutive failed reads, and redraw ticks to skip before retrying. */
  let failures = 0
  let backoffTicks = 0

  const unreachable = (reason: string): StatusView => ({
    fetchedAt: null,
    checkedAt: Date.now(),
    staleAfterSeconds: 180,
    intervalSeconds: 60,
    apiUrl: "",
    snapshot: null,
    error: reason,
  })

  /** The last notice this window sent, so a reload of the same cache does not repeat it. */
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

  const call = async (method: "snapshot" | "refresh") => {
    busy = method === "refresh"
    if (busy) panel?.Refresh()

    let ok = false
    try {
      const res = await Server.RpcAsync(RPC_ID, method, {}, { server: APP_SERVER, timeout: TIMEOUT_SECONDS })
      // The envelope is untrusted like the document inside it: accept the view as the body, or
      // wrapped in `output`, and nothing else.
      const next = res.ok ? (parseView(res.json) ?? parseView(res.json?.output)) : null

      if (next) {
        view = next
        loadedAt = Date.now()
        ok = true
        announce(next)
      } else {
        // The reason belongs in the plugin console: the pill only says "unknown". Log the shape, never
        // the whole body.
        Console.Warn(
          `provider-status ${method} failed: ok=${res.ok} status=${res.status} error=${res.error ?? "-"}`,
          `body=${String(res.text ?? "").slice(0, 200)}`,
        )
        if (!view || view.snapshot === null) view = unreachable(res.error ?? `the server answered ${res.status} without a status document`)
      }
    } catch (cause) {
      Console.Error(`provider-status ${method} threw:`, cause instanceof Error ? cause.message : String(cause))
      if (!view || view.snapshot === null) {
        view = unreachable(cause instanceof Error && cause.message ? cause.message : "the OpenCode server did not answer")
      }
    }

    if (ok) {
      failures = 0
      backoffTicks = 0
    } else {
      failures++
      backoffTicks = Math.min(MAX_BACKOFF_TICKS, failures - 1)
    }

    busy = false
    pill?.Refresh()
    panel?.Refresh()
    settings?.Refresh()
  }

  Console.Log(`provider-status window half set up, contract ${ctx.contract}, options ${JSON.stringify(ctx.options)}`)
  void call("snapshot")

  // The server emits after each successful poll. The event type's exact spelling belongs to the
  // host, so match on the RPC id instead of a fixed prefix, and log what arrives to learn it.
  // The ages on screen ("checked 36 s") and the stale check are functions of the clock, so the tick
  // redraws them. It also heals what events cannot: a first read that failed (for example while the
  // app's own server was still booting its location after an idle eviction, which a WSL-connected
  // window sees because no local session keeps that location warm) is retried, and a cache that has
  // not been refreshed for one poll interval plus a grace period is re-read once. It only reads the
  // server's cache over RPC; it never fetches the status endpoint.
  const redraw = setInterval(() => {
    pill?.Refresh()
    panel?.Refresh()
    settings?.Refresh()

    if (busy) return
    const now = Date.now()
    const intervalMs = Math.max(1, view?.intervalSeconds ?? 60) * 1000
    const cold = loadedAt === 0
    const overdue = !cold && now - loadedAt > intervalMs + SYNC_GRACE_MS
    if (!cold && !overdue && failures === 0) return
    if (backoffTicks > 0) {
      backoffTicks--
      return
    }
    void call("snapshot")
  }, REDRAW_MS)
  ctx.Disposing?.Connect(() => clearInterval(redraw))

  const seen = new Set<string>()
  let lastReload = 0

  Server.OnEvent("", { server: APP_SERVER }).Connect((event: { type: string; data?: Record<string, unknown> }) => {
    // Learn the spelling: each distinct type is logged once, so the plugin console shows which one the
    // server's `changed` arrives as. Capped, so a busy server cannot fill the console.
    if (!seen.has(event.type) && seen.size < 80) {
      seen.add(event.type)
      Console.Log("provider-status saw event type:", event.type)
    }

    // The spelling is the host's. Accept the id in the type, a plugin or RPC event, or the id in the
    // payload, and reload at most every few seconds so a broad match cannot flood the server.
    const data = event.data ?? {}
    const exact =
      event.type.includes(RPC_ID) || [data.id, data.rpc, data.rpcId, data.plugin, data.pluginId].includes(RPC_ID)
    const loose = /rpc|plugin/i.test(event.type)
    if (!exact && !loose) return

    // Only the broad guess is throttled. An unrelated plugin event must never swallow the real one,
    // or the pill would wait for the next tick of the server's poll.
    if (!exact) {
      const now = Date.now()
      if (now - lastReload < MIN_RELOAD_MS) return
      lastReload = now
    }

    void call("snapshot")
  })

  Server.Connected.Connect((up: boolean) => {
    if (up) void call("snapshot")
  })

  spike.Changed.Connect(() => pill?.Refresh())

  prefs.Changed.Connect(() => {
    pill?.Refresh()
    panel?.Refresh()
    settings?.Refresh()
  })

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
