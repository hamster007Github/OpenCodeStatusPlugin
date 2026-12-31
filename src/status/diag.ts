import { DEFAULT_API_URL } from "./options"
import type { StatusView } from "./types"

/**
 * The opt-in debug recording: what each desktop half did, in memory, and the text report made from it.
 *
 * It exists for faults that appear once in a while in operation. It records times and outcomes,
 * and from the feed only the states of the watched scope. It sends nothing: the user copies the report.
 */

export type DiagData = Record<string, string | number | boolean | null | undefined>

export interface DiagEntry {
  at: number
  event: string
  data?: DiagData
}

/** What the app half shares with the windows: its events, and when its timer last ran. */
export interface DiagState {
  beat: number | null
  events: DiagEntry[]
}

/** Roughly two and a half hours of an app half that polls once a minute. */
export const DIAG_LIMIT = 500

export interface Recorder {
  on(): boolean
  /** Switches the recording; returns whether that changed anything. Switching off drops all entries. */
  set(on: boolean): boolean
  record(event: string, data?: DiagData): void
  /** Call on every run of a repeating timer: a run that comes much too late is recorded. */
  tick(): void
  /** When the timer last ran, or `null` while the recording is off or it has not run yet. */
  lastTick(): number | null
  entries(): DiagEntry[]
}

export function createRecorder(input: { gapMs: number; limit?: number; now?: () => number; initial?: DiagEntry[] }): Recorder {
  const now = input.now ?? Date.now
  const limit = input.limit ?? DIAG_LIMIT
  let entries = (input.initial ?? []).slice(-limit)
  let enabled = false
  let since = 0
  let ticked: number | null = null

  const record = (event: string, data?: DiagData) => {
    if (!enabled) return
    entries.push(data ? { at: now(), event, data } : { at: now(), event })
    if (entries.length > limit) entries = entries.slice(-limit)
  }

  return {
    on: () => enabled,
    set(on) {
      if (on === enabled) return false
      enabled = on
      ticked = null
      since = now()
      if (on) record("recording-on")
      else entries = []
      return true
    },
    record,
    tick() {
      if (!enabled) return
      const at = now()
      const gap = at - (ticked ?? since)
      if (gap > input.gapMs) record("timer-gap", { ms: gap })
      ticked = at
    },
    lastTick: () => ticked,
    entries: () => entries.slice(),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Reads the shared state back. A store value is data like any other: what does not fit is dropped. */
export function parseDiagState(input: unknown): DiagState | null {
  if (!isRecord(input) || !Array.isArray(input.events)) return null

  const events: DiagEntry[] = []
  for (const entry of input.events) {
    if (!isRecord(entry) || typeof entry.at !== "number" || !Number.isFinite(entry.at) || typeof entry.event !== "string") continue
    events.push({ at: entry.at, event: entry.event, ...(isRecord(entry.data) ? { data: entry.data as DiagData } : {}) })
  }
  return { beat: typeof input.beat === "number" ? input.beat : null, events }
}

/**
 * Takes addresses and file paths out of a text: a report is made to be posted in public. It removes too
 * much rather than too little; only the official endpoint stays readable.
 */
export function redact(text: string, apiUrl: string): string {
  let out = text.replace(/https?:\/\/[^\s"'<>)]+/gi, (url) => (url.startsWith(DEFAULT_API_URL) ? DEFAULT_API_URL : "<url>"))

  if (apiUrl !== DEFAULT_API_URL) {
    try {
      out = out.replaceAll(new URL(apiUrl).hostname, "<host>")
    } catch {
      // Not an address, so there is no host name to hide.
    }
  }
  return out
    .replace(/\b[a-z]:[\\/][^"'\n:]*/gi, "<path>")
    .replace(/\\\\[^"'\n:]*/g, "<path>")
    .replace(/\/(?:home|Users|root|mnt)\/[^"'\n:]*/g, "<path>")
}

/** `provider-status-2026-12-22-143005.txt`, in local time, so reports sort by age and never collide. */
export function reportFileName(now: number, utcOffsetSeconds: number): string {
  const [date, time] = new Date(now + utcOffsetSeconds * 1000).toISOString().split("T") as [string, string]
  return `provider-status-${date}-${time.slice(0, 8).replaceAll(":", "")}.txt`
}

export interface ReportInput {
  now: number
  version: string
  contract: string
  recording: boolean
  intervalSeconds: number
  staleAfterSeconds: number
  apiUrl: string
  /** What the window draws from, and the store version it loaded. */
  window: {
    view: StatusView | undefined
    version: number | undefined
    lastTick: number | null
    events: DiagEntry[]
    /** The pill as the host last drew it, per session tab. A tab in the background is not drawn. */
    pills: Array<{ tab: number; shown: string; at: number }>
  }
  /** What the shared store holds right now, which is newer when the window missed a change. */
  store: { view: StatusView | null; version: number | undefined }
  app: DiagState | null
  console: Array<{ level: string; message: string; count: number }>
}

export function formatReport(input: ReportInput): string {
  const stamp = (at: number | null) =>
    at === null || !Number.isFinite(new Date(at).getTime())
      ? "never"
      : `${new Date(at).toISOString()} (${Math.round((input.now - at) / 1000)} s ago)`

  const view = (current: StatusView | null | undefined, version: number | undefined) =>
    current
      ? [
          `  store version: ${version ?? "?"}`,
          `  checked: ${stamp(current.checkedAt)}`,
          `  fetched: ${stamp(current.fetchedAt)}`,
          `  error: ${current.error ?? "none"}`,
          `  snapshot: ${current.snapshot ? `yes, marked stale by the feed: ${current.snapshot.stale}` : "no"}`,
        ]
      : [`  store version: ${version ?? "?"}`, "  no view"]

  const list = (entries: DiagEntry[]) =>
    entries.length === 0
      ? ["  none"]
      : entries.map((entry) => {
          const data = Object.entries(entry.data ?? {})
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => ` ${key}=${typeof value === "string" ? JSON.stringify(value) : value}`)
          const at = new Date(entry.at)
          return `  ${Number.isFinite(at.getTime()) ? at.toISOString() : "?"} ${entry.event}${data.join("")}`
        })

  const lines = [
    "provider-status diagnostics",
    `time: ${stamp(input.now)}`,
    `plugin: ${input.version}, contract ${input.contract}`,
    `recording: ${input.recording ? "on" : "off, so there is no history"}`,
    `interval: ${input.intervalSeconds} s, stale after ${input.staleAfterSeconds} s`,
    `endpoint: ${input.apiUrl === DEFAULT_API_URL ? "official" : "custom"}`,
    "",
    "window view:",
    ...view(input.window.view, input.window.version),
    "store view:",
    ...view(input.store.view, input.store.version),
    "",
    `window timer last ran: ${input.recording ? stamp(input.window.lastTick) : "not recorded"}`,
    `app half heartbeat: ${input.recording ? stamp(input.app?.beat ?? null) : "not recorded"}`,
    "",
    "pill as last drawn:",
    ...(input.window.pills.length === 0 ? ["  none"] : input.window.pills.map((pill) => `  tab ${pill.tab}: ${JSON.stringify(pill.shown)}, ${stamp(pill.at)}`)),
    "",
    "app half events:",
    ...list(input.app?.events ?? []),
    "window events:",
    ...list(input.window.events),
    "",
    "plugin console:",
    // Only the first line of a message: the rest is a traceback with file paths.
    ...(input.console.length === 0
      ? ["  none"]
      : input.console.map((line) => `  ${line.level}: ${line.message.split("\n")[0]}${line.count > 1 ? ` (x${line.count})` : ""}`)),
  ]
  return `${redact(lines.join("\n"), input.apiUrl)}\n`
}
