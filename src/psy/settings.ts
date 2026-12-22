import { serviceLabel } from "../copy"
import { formatAge } from "../status/format"
import { LIGHT_KEYS, mergeLights } from "../status/lights"
import {
  NOTIFY_LEVELS,
  SERVICE_IDS,
  debugEnabled,
  effectiveScope,
  notifyLevel,
  showHistory,
  showIncidents,
  showSpeed,
} from "../status/options"
import type { LightKey, PrefsValue, ResolvedOptions, ServiceId, StatusView } from "../status/types"

/**
 * The settings page. It edits overrides, not a copy of the options: a field the user never touched
 * stays absent, and the option keeps deciding it.
 */

export interface Ui {
  col(props: object, children?: unknown[]): unknown
  row(props: object, children?: unknown[]): unknown
  text(content: string | number, props?: object): unknown
  button(props: object): unknown
  switch(props: object): unknown
  select(props: object): unknown
  field(props: object): unknown
  settingsRow(props: object, control?: unknown): unknown
  settingsList(props: object, rows: unknown[]): unknown
}

export interface SettingsDeps {
  ui: Ui
  t: (key: string) => string
  now: () => number
  view: StatusView | undefined
  options: ResolvedOptions
  prefs: PrefsValue
  busy: boolean
  /** One editor per light, created once at setup: a field keeps its text between renders. */
  editors: Record<LightKey, { Text(): string }>
  setPrefs: (patch: PrefsValue) => void
  setLight: (key: LightKey, value: string) => void
  refresh: () => void
  saveDiagnostics: () => void
}

export function renderSettings(d: SettingsDeps) {
  const { ui, t } = d
  const scope = effectiveScope(d.options, d.prefs)
  const level = notifyLevel(d.options, d.prefs)

  const heading = (text: string) => ui.text(text, { color: "text-strong", weight: "semibold" })
  const note = (text: string) => ui.text(text, { color: "text-weak" })

  /** Models the current snapshot lists for the watched services. */
  const knownModels = (): string[] => {
    const snapshot = d.view?.snapshot
    if (!snapshot) return []

    const watched = new Set<string>(scope.services)
    const ids = new Set<string>()

    for (const service of snapshot.services) {
      if (!watched.has(service.service)) continue
      for (const model of service.models) ids.add(model.id)
    }

    return [...ids].sort((a, b) => a.localeCompare(b))
  }

  const toggle = (id: string, title: string, checked: boolean, onChange: (on: boolean) => void, description?: string) =>
    ui.settingsRow(
      { id, title, description },
      ui.switch({ checked, label: title, onChange: (event: { checked?: boolean }) => onChange(event.checked === true) }),
    )

  const toggleService = (service: ServiceId) => {
    const next = scope.services.includes(service) ? scope.services.filter((id) => id !== service) : [...scope.services, service]

    // At least one service stays watched; otherwise there is nothing to report.
    if (next.length === 0) return
    d.setPrefs({ services: next })
  }

  const toggleAllModels = (on: boolean) => {
    if (on) d.setPrefs({ allModels: true })
    else d.setPrefs({ allModels: false, models: knownModels() })
  }

  const toggleModel = (id: string, on: boolean) => {
    const current = scope.models === "all" ? knownModels() : [...scope.models]
    const next = on ? [...new Set([...current, id])] : current.filter((model) => model !== id)

    if (next.length === 0) return
    d.setPrefs({ allModels: false, models: next })
  }

  const allModels = scope.models === "all"
  const models = knownModels()

  const modelRows: unknown[] = [
    toggle("models-all", t("settings.models.all"), allModels, toggleAllModels, t("settings.models.all.description")),
  ]
  if (!allModels) {
    for (const id of models) {
      modelRows.push(toggle(`model-${id}`, id, scope.models !== "all" && scope.models.includes(id), (on) => toggleModel(id, on)))
    }
  }

  const lights = mergeLights(d.options.lights, d.prefs.lights)
  const checkedAt = d.view?.checkedAt ?? null
  const checked = checkedAt === null ? t("panel.never") : `${t("panel.checked")} ${formatAge(Math.max(0, d.now() - checkedAt))}`

  return ui.col({ pad: 16, gap: 16, scrollY: true }, [
    heading(t("settings.scope")),
    ui.settingsList(
      { id: "scope" },
      SERVICE_IDS.map((service) =>
        toggle(`service-${service}`, serviceLabel(t, service), scope.services.includes(service), () => toggleService(service)),
      ),
    ),
    note(t("settings.scope.description")),

    heading(t("settings.models")),
    ui.settingsList({ id: "models" }, modelRows),
    !allModels && models.length === 0 ? note(t("settings.models.waiting")) : null,

    heading(t("settings.display")),
    ui.settingsList({ id: "display" }, [
      toggle("speed", t("settings.speed"), showSpeed(d.options, d.prefs), (on) => d.setPrefs({ showSpeed: on }), t("settings.speed.description")),
      toggle(
        "incidents",
        t("settings.incidents"),
        showIncidents(d.options, d.prefs),
        (on) => d.setPrefs({ showIncidents: on }),
        t("settings.incidents.description"),
      ),
      toggle("history", t("settings.history"), showHistory(d.options, d.prefs), (on) => d.setPrefs({ showHistory: on }), t("settings.history.description")),
    ]),

    heading(t("settings.lights")),
    ui.settingsList(
      { id: "lights" },
      LIGHT_KEYS.map((key) =>
        ui.settingsRow(
          { id: `light-${key}`, title: t(`settings.lights.${key}`) },
          // Enter saves; an emptied field falls back through the options to the default.
          ui.field({
            editor: d.editors[key],
            placeholder: lights[key],
            w: 160,
            onSubmit: (event: { text?: string }) => d.setLight(key, event.text ?? ""),
          }),
        ),
      ),
    ),
    note(t("settings.lights.description")),

    heading(t("settings.alerts")),
    ui.settingsList({ id: "alerts" }, [
      ui.settingsRow(
        { id: "notify", title: t("settings.notify"), description: t("settings.notify.description") },
        ui.select({
          value: level,
          options: NOTIFY_LEVELS.map((value) => ({ value, label: t(`settings.notify.${value}`) })),
          onChange: (event: { value?: string }) => {
            const picked = NOTIFY_LEVELS.find((value) => value === event.value)
            if (picked) d.setPrefs({ notify: picked })
          },
        }),
      ),
    ]),

    heading(t("settings.data")),
    ui.settingsList({ id: "data" }, [
      ui.settingsRow({ id: "endpoint", title: t("settings.endpoint") }, ui.text(d.options.apiUrl, { color: "text-weak" })),
      ui.settingsRow({ id: "interval", title: t("settings.interval") }, ui.text(formatAge(d.options.intervalSeconds * 1000), { color: "text-weak" })),
      ui.settingsRow(
        { id: "checked", title: t("settings.checked") },
        ui.row({ gap: 8, align: "center" }, [
          ui.text(checked, { color: "text-weak" }),
          ui.button({ text: t("settings.refresh"), size: "small", loading: d.busy, onPress: d.refresh }),
        ]),
      ),
    ]),
    note(t("settings.note")),

    heading(t("settings.debug")),
    ui.settingsList({ id: "debug" }, [
      toggle(
        "debug-recording",
        t("settings.debug.recording"),
        debugEnabled(d.options, d.prefs),
        (on) => d.setPrefs({ debug: on }),
        t("settings.debug.recording.description"),
      ),
      ui.settingsRow(
        { id: "debug-report", title: t("settings.debug.report"), description: t("settings.debug.report.description") },
        ui.button({ text: t("settings.debug.save"), size: "small", onPress: d.saveDiagnostics }),
      ),
    ]),

    heading(t("settings.cli")),
    note(t("settings.cli.note")),
  ])
}
