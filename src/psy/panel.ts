import { reasonWord, serviceLabel, stateWord } from "../copy"
import { formatAge, formatStamp, formatTps, formatTtft } from "../status/format"
import { STATUS_PAGE_URL, showHistory, showIncidents, showSpeed } from "../status/options"
import { toneOf } from "../status/marks"
import { isStale, scopeStatus } from "../status/select"
import type { Incident, ModelHealth, ScopedService, Speed, StatusView } from "../status/types"

/**
 * The side panel, drawn from UI nodes. It answers what the pill cannot: which service or model, why,
 * since when, and whether it has been like this before. Every number keeps its unit and the age of
 * the last check stays visible, so stale data never reads as fresh.
 */

// `@opencode/ui` is injected so the panel can be tested without the host.
export interface Ui {
  box(props: object, children?: unknown[]): unknown
  col(props: object, children?: unknown[]): unknown
  row(props: object, children?: unknown[]): unknown
  text(content: string | number, props?: object): unknown
  icon(name: string, props?: object): unknown
  button(props: object): unknown
  divider(props?: object): unknown
}

export interface PanelDeps {
  ui: Ui
  t: (key: string) => string
  now: () => number
  openPage: (url: string) => void
  refresh: () => void
  busy: boolean
  scope: Parameters<typeof scopeStatus>[1]
  options: Parameters<typeof showSpeed>[0]
  prefs: Parameters<typeof showSpeed>[1]
}

const TOKEN: Record<string, string> = {
  success: "status-success",
  warning: "status-warning",
  danger: "status-danger",
  accent: "accent",
}

const color = (state: Parameters<typeof toneOf>[0]) => TOKEN[toneOf(state)] ?? "icon-weak"

function speedText(speed: Speed | null, enabled: boolean): string | null {
  if (!enabled || !speed) return null

  const parts: string[] = []
  const ttft = formatTtft(speed.ttft)
  const tps = formatTps(speed.tps)
  if (ttft) parts.push(`TTFT ${ttft}`)
  if (tps) parts.push(tps)

  return parts.length > 0 ? parts.join(" · ") : null
}

export function renderPanel(view: StatusView | undefined, d: PanelDeps) {
  const { ui, t } = d
  const age = (from: number | null) => (from === null ? null : formatAge(Math.max(0, d.now() - from)))

  const scoped = view?.snapshot ? scopeStatus(view.snapshot, d.scope) : undefined
  const stale = view ? isStale(view, d.now()) : true
  const state = scoped?.state ?? "unknown"
  const checked = age(view?.checkedAt ?? null)

  const heading = (text: string) => ui.text(text, { color: "text-strong", weight: "semibold" })
  const muted = (text: string) => ui.text(text, { color: "text-weak" })

  const head = ui.row({ gap: 8, align: "center" }, [
    ui.icon(state === "operational" && !stale ? "circle-check" : "status", { color: stale ? TOKEN.warning : color(state) }),
    ui.text(stateWord(t, state), { color: "text-strong" }),
    muted(checked ? `${t("panel.checked")} ${checked}` : t("panel.never")),
    ui.button({ text: t("panel.openPage"), variant: "ghost", size: "small", onPress: () => d.openPage(STATUS_PAGE_URL) }),
    ui.button({ text: t("panel.refresh"), size: "small", loading: d.busy, onPress: d.refresh }),
  ])

  const notes: unknown[] = []

  if (!view || view.snapshot === null) {
    // No error and no snapshot means the first poll is still running; that is not a failure.
    const reason = !view || view.checkedAt === null ? t("panel.noData") : view.error ? t("panel.noSnapshot") : t("panel.checking")
    notes.push(ui.text(reason, { color: "text-base" }))
    if (view?.error) notes.push(muted(`${t("panel.unavailable")} (${view.error}). ${t("panel.failedHint")}`))
    notes.push(muted(`${view?.apiUrl || "no endpoint"} · fetched ${age(view?.fetchedAt ?? null) ?? "never"}`))

    return ui.col({ pad: 12, gap: 10, scrollY: true }, [head, ...notes])
  }

  if (stale) {
    const good = age(view.fetchedAt)
    notes.push(ui.text(good ? `${t("panel.stale")} ${t("panel.lastGood")}: ${good}.` : t("panel.stale"), { color: TOKEN.warning }))
  }
  // Text in a column wraps, so a long system message stays inside the panel.
  if (view.error) {
    const good = age(view.fetchedAt)
    notes.push(muted(`${t("panel.failed")}: ${view.error}`))
    // The stale note above already has this age.
    if (!stale && good) notes.push(muted(`${t("panel.lastGood")}: ${good}`))
  }

  const withSpeed = showSpeed(d.options, d.prefs)
  const children: unknown[] = [head, ...notes, heading(t("panel.services"))]

  for (const service of scoped?.services ?? []) children.push(...serviceBlock(service, withSpeed))

  if (showIncidents(d.options, d.prefs)) {
    children.push(heading(t("panel.incidents")))
    const incidents = scoped?.incidents ?? []
    if (incidents.length === 0) children.push(muted(t("panel.noIncidents")))
    for (const incident of incidents) children.push(...incidentBlock(incident))
  }

  const history = scoped?.history ?? []
  if (showHistory(d.options, d.prefs) && history.length > 0) {
    children.push(heading(t("panel.history")))
    // One bar per bucket. They share the row's width (`grow`), so the strip is as wide as the panel
    // whatever the sidebar's width, and the bars thin out instead of running over the edge.
    children.push(
      ui.row(
        { w: "full", gap: 2, opacity: stale ? 0.5 : 1 },
        history.map((cell) =>
          ui.box({ grow: 1, minW: 1, h: 18, radius: 2, fill: color(cell.state), help: formatStamp(cell.start) ?? "" }),
        ),
      ),
    )
  }

  return ui.col({ pad: 12, gap: 10, scrollY: true }, children)

  function serviceBlock(service: ScopedService, speed: boolean): unknown[] {
    const parts = [stateWord(t, service.state)]
    if (service.reason !== "none") parts.push(reasonWord(t, service.reason))
    const since = age(service.since)
    if (since) parts.push(`${t("panel.since")} ${since}`)
    const rate = speedText(service.speed, speed)
    if (rate) parts.push(rate)

    return [
      ui.row({ gap: 8, align: "center" }, [
        ui.icon("status", { color: color(service.state) }),
        ui.text(serviceLabel(t, service.service), { color: "text-strong" }),
        muted(parts.join(" · ")),
      ]),
      ...service.models.map((model) => modelRow(model, speed)),
    ]
  }

  function modelRow(model: ModelHealth, speed: boolean) {
    const parts = [stateWord(t, model.state)]
    if (model.reason !== "none") parts.push(reasonWord(t, model.reason))
    const rate = speedText(model.speed, speed)
    if (rate) parts.push(rate)

    return ui.row({ gap: 8, align: "center", pl: 20 }, [
      ui.icon("status", { color: color(model.state) }),
      ui.text(model.id, { color: "text-base" }),
      muted(parts.join(" · ")),
    ])
  }

  function incidentBlock(incident: Incident): unknown[] {
    const parts = [stateWord(t, incident.state)]
    if (incident.reason !== "none") parts.push(reasonWord(t, incident.reason))
    const running = age(incident.startedAt)
    if (running) parts.push(`${t("panel.for")} ${running}`)

    const lines: unknown[] = [
      ui.row({ gap: 8, align: "center" }, [
        ui.icon("status", { color: color(incident.state) }),
        ui.text(serviceLabel(t, incident.service), { color: "text-strong" }),
        muted(parts.join(" · ")),
      ]),
    ]
    if (incident.models.length > 0) lines.push(muted(`${t("panel.affected")}: ${incident.models.join(", ")}`))
    if (incident.note) {
      const stamp = formatStamp(incident.note.at)
      lines.push(ui.text(stamp ? `${incident.note.body} · ${stamp}` : incident.note.body, { color: "text-base" }))
    }

    return lines
  }
}
