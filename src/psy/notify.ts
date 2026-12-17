import { serviceLabel, stateWord } from "../copy"
import { effectiveScope, notifyLevel } from "../status/options"
import { RANK, scopeStatus } from "../status/select"
import type { PrefsValue, ResolvedOptions, StatusView } from "../status/types"

export interface Notice {
  id: string
  title: string
  body: string
  variant: "default" | "error"
}

/**
 * What to tell the user, or `null`. Notifications are opt-in, limited to the watched scope, and only
 * for a state at or above the chosen level. The id names one incident (a new `since` is a new
 * incident), so the host can deduplicate the same alert across windows and reloads.
 *
 * Unknown and stale never notify: a failed lookup is not an outage, and a notification about it
 * would be noise.
 */
export function noticeFor(
  view: StatusView,
  options: ResolvedOptions,
  prefs: PrefsValue,
  t: (key: string) => string,
  pluginId: string,
): Notice | null {
  if (view.snapshot === null) return null

  const level = notifyLevel(options, prefs)
  if (level === "off") return null

  const scoped = scopeStatus(view.snapshot, effectiveScope(options, prefs))
  const threshold = level === "outage" ? RANK.outage : RANK.degraded

  if (RANK[scoped.state] < threshold) return null

  const subject = scoped.services.find((service) => RANK[service.state] >= threshold)
  if (!subject) return null

  return {
    id: `${pluginId}:${subject.service}:${subject.since ?? scoped.state}`,
    title: t("plugin.title"),
    body: `${serviceLabel(t, subject.service)} ${stateWord(t, subject.state)}`,
    variant: scoped.state === "outage" ? "error" : "default",
  }
}
