import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { parsePayload } from "../src/status/parse"

/**
 * Run the real desktop bundles (`dist/gui/init.js` and `dist/gui/app.js`) against a fake host, the
 * way the desktop evaluates them: a script with `module` and `require`, whose `@opencode/plugin` is
 * the host's. This catches setup-time crashes and pins the invariants: the app half polls with the
 * host's HTTP client and shares its view through the in-memory store; the window only renders that
 * view, and never fetches or calls a server.
 *
 * `dist/` is not versioned, so a clean checkout has no bundle. Build it here, and rebuild it when the
 * source is newer, so the test never passes against a stale bundle after a local edit.
 */
const root = join(import.meta.dir, "..")
const bundle = join(root, "dist", "gui", "init.js")

function newest(path: string): number {
  const info = statSync(path)
  if (!info.isDirectory()) return info.mtimeMs

  return readdirSync(path).reduce((latest, name) => Math.max(latest, newest(join(path, name))), 0)
}

const inputs = [join(root, "src"), join(root, "gui"), join(root, "scripts", "build-gui.ts")]

if (!existsSync(bundle) || statSync(bundle).mtimeMs < Math.max(...inputs.map(newest))) {
  const build = Bun.spawnSync(["bun", "run", "build"], { cwd: root, stdout: "inherit", stderr: "inherit" })
  if (build.exitCode !== 0) throw new Error("bun run build failed; the GUI bundle test needs dist/gui/init.js")
}

const source = readFileSync(bundle, "utf8")
const appSource = readFileSync(join(root, "dist", "gui", "app.js"), "utf8")
const english: Record<string, string> = JSON.parse(readFileSync(join(root, "dist", "gui", "locales", "en.json"), "utf8"))

/** The app half's view: the snapshot is already normalised, as the poller stores it. */
function healthy(at: number) {
  return {
    fetchedAt: at,
    checkedAt: at,
    staleAfterSeconds: 180,
    intervalSeconds: 60,
    apiUrl: "https://status.opencode.ai/api/status",
    error: null,
    snapshot: parsePayload({
      updatedAt: at,
      since: at,
      stale: false,
      status: "operational",
      components: [{ service: "go", status: "operational", reason: "none", since: 0, models: [], breakdown: [], speed: {} }],
      incidents: [],
      notes: [],
      history: [],
    }),
  }
}

/** Nodes as plain data, so a test can read what a menu would draw. */
interface Node {
  kind: string
  content?: string | number
  id?: string
  grow?: number
  fill?: string
  checked?: boolean
  change?: (event: { checked: boolean }) => void
  options?: Array<{ value: string; label: string }>
  pick?: (event: { value: string }) => void
  submit?: (event: { text: string }) => void
  press?: () => void
  loading?: boolean
  children?: Array<Node | null | undefined>
}

const fakeUi = {
  col: (_props: unknown, children: Node[]): Node => ({ kind: "col", children }),
  box: (props: { grow?: number; fill?: string }): Node => ({ kind: "box", grow: props.grow, fill: props.fill }),
  row: (props: { onPress?: () => void }, children: Node[]): Node => ({ kind: "row", press: props.onPress, children }),
  text: (content: string | number): Node => ({ kind: "text", content }),
  icon: (name: string): Node => ({ kind: "icon", content: name }),
  button: (props: { text?: string; loading?: boolean; onPress?: () => void }): Node => ({
    kind: "button",
    content: props.text,
    loading: props.loading ?? false,
    press: props.onPress,
  }),
  divider: (): Node => ({ kind: "divider" }),
  spacer: (): Node => ({ kind: "spacer" }),
  switch: (props: { label?: string; checked: boolean; onChange?: (event: { checked: boolean }) => void }): Node => ({
    kind: "switch",
    content: props.label,
    checked: props.checked,
    change: props.onChange as Node["change"],
  }),
  select: (props: { value?: string; options: Array<{ value: string; label: string }>; onChange?: (event: { value: string }) => void }): Node => ({
    kind: "select",
    content: props.value,
    options: props.options,
    pick: props.onChange,
  }),
  field: (props: { editor: unknown; onSubmit?: (event: { text: string }) => void }): Node => ({ kind: "field", submit: props.onSubmit }),
  settingsRow: (props: { id: string; title: string }, control?: Node): Node => ({
    kind: "settingsRow",
    id: props.id,
    content: props.title,
    children: [control],
  }),
  settingsList: (_props: unknown, rows: Node[]): Node => ({ kind: "settingsList", children: rows }),
}

interface PanelSpec {
  id: string
  title: string
  render: (view: unknown, props: { sessionId: string }) => Node | null | undefined
}

function texts(node: Node | null | undefined): string[] {
  if (!node) return []
  return [...(node.kind === "text" || node.kind === "button" ? [String(node.content)] : []), ...(node.children ?? []).flatMap(texts)]
}

/** Everything the user can press: a button, or a row with a press handler. */
function pressables(node: Node | null | undefined): Node[] {
  if (!node) return []
  return [...(node.press ? [node] : []), ...(node.children ?? []).flatMap(pressables)]
}

interface Pill {
  id: string
  renderMenu?: (view: unknown, props: { sessionId: string; directory: string }) => Node | null | undefined
  show: (props: { sessionId: string; directory: string }) =>
    | { label: string; tone?: string; title?: string; rows?: Array<{ id: string; label: string; detail?: string; icon?: string; tone?: string }> }
    | undefined
}

/** A `Date` global whose `now()` follows the test clock. */
function clockDate(now: () => number) {
  const Real = Date
  return new Proxy(Real, {
    construct(_target, args) {
      return args.length === 0 ? new Real(now()) : new (Real as unknown as new (...values: unknown[]) => Date)(...args)
    },
    get(target, key) {
      if (key === "now") return now
      return Reflect.get(target, key)
    },
  })
}

/**
 * What the app half would have put in the store for a fetch that answered `reply`: the view itself on
 * success, and on failure a view with no snapshot and the error, as the poller writes it. `null` is
 * an app half that has not reported yet.
 */
type Reply = { ok: boolean; status: number; json?: unknown; text: string; error?: string } | null

function toView(reply: Reply): unknown {
  if (reply === null) return null
  if (reply.ok) return reply.json
  return {
    fetchedAt: null,
    checkedAt: Date.now(),
    staleAfterSeconds: 180,
    intervalSeconds: 60,
    apiUrl: "https://status.opencode.ai/api/status",
    snapshot: null,
    error: reply.error ?? `HTTP ${reply.status}`,
  }
}

/** The host's in-memory stores: one shared copy per name, with a `Changed` signal. */
function memoryStores() {
  const values = new Map<string, unknown>()
  const listeners = new Map<string, Array<() => void>>()
  const versions = new Map<string, number>()
  const memory = (name: string, initial: unknown) => {
    if (!values.has(name)) values.set(name, initial)
    return {
      Get: () => values.get(name),
      Set: (value: unknown) => {
        if (values.get(name) === value) return
        values.set(name, value)
        versions.set(name, (versions.get(name) ?? 0) + 1)
        for (const listener of listeners.get(name) ?? []) listener()
      },
      Version: () => versions.get(name) ?? 0,
      Changed: {
        Connect: (callback: () => void) => {
          listeners.set(name, [...(listeners.get(name) ?? []), callback])
          return { Disconnect: () => listeners.set(name, (listeners.get(name) ?? []).filter((entry) => entry !== callback)) }
        },
      },
    }
  }
  /** A write whose `Changed` never arrives. */
  const setSilently = (name: string, value: unknown) => {
    values.set(name, value)
    versions.set(name, (versions.get(name) ?? 0) + 1)
  }
  return { memory, values, setSilently }
}

async function mount(reply: Reply, initialPrefs: Record<string, unknown> = {}, now?: () => number, options: Record<string, unknown> = {}) {
  const pills: Pill[] = []
  const panels: PanelSpec[] = []
  const pages: PanelSpec[] = []
  const commands: Array<{ id: string; title: string; slash?: { name: string }; run: () => void }> = []
  const notices: Array<{ id?: string; title: string; body?: string; variant?: string }> = []
  const ticks: Array<() => void> = []
  let stored: Record<string, unknown> = { ...initialPrefs }
  const opened: string[] = []
  const logs: string[] = []
  const copied: string[] = []
  const files: Array<{ name: string; content: string }> = []
  const toasts: string[] = []
  const revealed: string[] = []
  const focus: Array<(focused: boolean) => void> = []
  const visibility: Array<(visible: boolean) => void> = []
  const disk: { error?: string } = {}
  const consoleLines: Array<{ plugin: string; level: string; message: string; count: number }> = []
  let refreshed = 0
  const stores = memoryStores()
  stores.memory("cache", null).Set(toView(reply))

  const services = {
    Store: {
      Value: () => ({
        Get: () => stored,
        Set: (value: Record<string, unknown>) => void (stored = value),
        Changed: { Connect: () => undefined },
      }),
      Memory: stores.memory,
    },
    I18n: { T: (key: string) => english[key] ?? key },
    System: { OpenExternal: () => undefined, CopyText: (text: string) => void copied.push(text), UtcOffset: () => 3600, Reveal: (path: string) => void revealed.push(path) },
    App: {
      VisibilityChanged: { Connect: (callback: (visible: boolean) => void) => void visibility.push(callback) },
      PluginDataDir: () => "C:\\data\\provider-status",
      WriteDataFileAsync: async (name: string, content: string) => {
        if (disk.error) throw new Error(disk.error)
        files.push({ name, content })
      },
    },
    Toast: {
      Success: (title: string, description?: string) => void toasts.push(`${title}|${description}`),
      Info: (title: string, description?: string) => void toasts.push(`${title}|${description}`),
    },
    Layout: { OpenPanel: (id: string) => void opened.push(id) },
    Notifications: { Notify: (spec: { id?: string; title: string; body?: string; variant?: string }) => void notices.push(spec) },
    Console: {
      Log: (...args: unknown[]) => void logs.push(args.join(" ")),
      Warn: (...args: unknown[]) => void logs.push(args.join(" ")),
      Error: (...args: unknown[]) => void logs.push(args.join(" ")),
      Lines: () => consoleLines,
    },
  }

  const ctx = {
    id: "provider-status",
    options,
    contract: "1.21",
    services,
    FocusChanged: { Connect: (callback: (focused: boolean) => void) => void focus.push(callback) },
    AddComposerPill: (spec: Pill) => {
      pills.push(spec)
      return { Refresh: () => void refreshed++ }
    },
    AddPanel: (spec: PanelSpec) => {
      panels.push(spec)
      return { Refresh: () => undefined }
    },
    AddSettingsPage: (spec: PanelSpec) => {
      pages.push(spec)
      return { Refresh: () => undefined }
    },
    CreateEditor: (initial?: string) => ({ Text: () => initial ?? "" }),
    AddCommand: (spec: { id: string; title: string; run: () => void }) => {
      commands.push(spec)
      return { Refresh: () => undefined }
    },
  }

  const module: { exports: { setup?: (ctx: unknown) => void } } = { exports: {} }
  const require = (id: string) => {
    if (id === "@opencode/plugin") return { defineWindow: (setup: (ctx: unknown) => void) => ({ setup }) }
    if (id === "@opencode/ui") return fakeUi
    throw new Error(`The app does not provide ${id}`)
  }

  const fakeSetInterval = (callback: () => void) => void ticks.push(callback)
  new Function("module", "require", "setInterval", "clearInterval", "Date", source)(
    module,
    require,
    fakeSetInterval,
    () => undefined,
    now ? clockDate(now) : Date,
  )
  module.exports.setup!(ctx)

  /** The app half writing a new view, as after its next poll. */
  const publish = (next: Reply) => stores.memory("cache", null).Set(toView(next))

  return {
    ticks,
    pills,
    panels,
    pages,
    commands,
    notices,
    saved: () => stored,
    opened,
    logs,
    copied,
    files,
    toasts,
    revealed,
    setFocus: (focused: boolean) => focus.forEach((callback) => callback(focused)),
    setVisible: (visible: boolean) => visibility.forEach((callback) => callback(visible)),
    disk,
    consoleLines,
    stores,
    refreshed: () => refreshed,
    publish,
    refreshAsked: () => stores.values.get("refresh"),
  }
}

describe("the window bundle", () => {
  test("registers one composer pill and draws the shared view at setup", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })

    expect(pills.map((pill) => pill.id)).toEqual(["status"])
    expect(pills[0]!.show({ sessionId: "s", directory: "/" })?.tone).toBe("success")
  })

  test("the pill menu opens the panel, in every state", async () => {
    const props = { sessionId: "s", directory: "/" }

    for (const reply of [
      { ok: true, status: 200, json: healthy(Date.now()), text: "" },
      { ok: false, status: 0, text: "", error: "connection refused" },
    ]) {
      const { pills, opened } = await mount(reply)
      const menu = pills[0]!.renderMenu!({}, props)
      const open = pressables(menu).find((node) => texts(node).includes(english["pill.open"]!))

      expect(open).toBeDefined()
      open!.press!()
      expect(opened).toEqual(["status"])
    }
  })

  /** A feed in which Go is in the given state. */
  function unhealthy(state: "degraded" | "outage") {
    const view = healthy(Date.now())
    const snapshot = parsePayload({
      updatedAt: Date.now(),
      since: 1000,
      stale: false,
      status: state,
      components: [{ service: "go", status: state, reason: "errors", since: 1000, models: [], breakdown: [], speed: {} }],
      incidents: [],
      notes: [],
      history: [],
    })
    return { ...view, snapshot }
  }

  test("registers the open command, and it opens the panel", async () => {
    const { commands, opened } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })

    expect(commands.map((command) => command.id)).toEqual(["open", "diagnostics"])
    expect(commands[1]!.slash).toEqual({ name: "provider-status-diagnostics" })
    commands[0]!.run()
    expect(opened).toEqual(["status"])
  })

  test("sends no notification unless the user opted in", async () => {
    const { notices } = await mount({ ok: true, status: 200, json: unhealthy("outage"), text: "" })

    expect(notices).toEqual([])
  })

  test("notifies once about an outage in the watched scope, with an id the host can deduplicate", async () => {
    const { notices, publish } = await mount({ ok: true, status: 200, json: unhealthy("outage"), text: "" }, { notify: "degraded" })

    expect(notices).toHaveLength(1)
    expect(notices[0]!.variant).toBe("error")
    expect(notices[0]!.id).toContain("go")

    // The same incident arriving again (a reload, the next poll) says nothing new.
    publish({ ok: true, status: 200, json: { ...unhealthy("outage"), checkedAt: Date.now() + 1 }, text: "" })
    expect(notices).toHaveLength(1)
  })

  test("a notification level above the state stays silent, and a healthy feed never notifies", async () => {
    const quiet = await mount({ ok: true, status: 200, json: unhealthy("degraded"), text: "" }, { notify: "outage" })
    expect(quiet.notices).toEqual([])

    const fine = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" }, { notify: "degraded" })
    expect(fine.notices).toEqual([])
  })

  test("a failed poll is not an outage and sends no notification", async () => {
    const { notices } = await mount({ ok: false, status: 0, text: "", error: "connection refused" }, { notify: "degraded" })

    expect(notices).toEqual([])
  })

  test("the settings page writes overrides, never a copy of the options", async () => {
    const { pages, saved } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const draw = () => pages[0]!.render({}, {} as never)
    const find = (kind: string, label: string) => {
      const walk = (node: Node | null | undefined): Node[] =>
        node ? [...(node.kind === kind && node.content === label ? [node] : []), ...(node.children ?? []).flatMap(walk)] : []
      return walk(draw())[0]
    }

    expect(pages.map((page) => page.id)).toEqual(["status"])
    expect(saved()).toEqual({})

    // Switching one display option stores that option only.
    const speed = find("switch", english["settings.speed"]!)!
    expect(speed.checked).toBe(true)
    speed.change!({ checked: false })
    expect(saved()).toEqual({ showSpeed: false })
    expect(find("switch", english["settings.speed"]!)!.checked).toBe(false)

    // The notification level is a closed set: an unknown value is ignored.
    const select = (() => {
      const walk = (node: Node | null | undefined): Node[] =>
        node ? [...(node.kind === "select" ? [node] : []), ...(node.children ?? []).flatMap(walk)] : []
      return walk(draw())[0]!
    })()
    select.pick!({ value: "everything" })
    expect(saved()).toEqual({ showSpeed: false })
    select.pick!({ value: "outage" })
    expect(saved()).toEqual({ showSpeed: false, notify: "outage" })
  })

  test("the settings page keeps at least one service watched", async () => {
    const { pages, saved } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const walk = (node: Node | null | undefined): Node[] =>
      node ? [...(node.kind === "switch" ? [node] : []), ...(node.children ?? []).flatMap(walk)] : []
    const go = walk(pages[0]!.render({}, {} as never)).find((node) => node.content === "Go")!

    // `go` is the only watched service by default; switching it off must change nothing.
    go.change!({ checked: false })
    expect(saved()).toEqual({})
  })

  test("draws a panel with the service, the age of the check and the actions", async () => {
    const { panels } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const shown = texts(panels[0]!.render({}, { sessionId: "s" }))

    expect(panels.map((panel) => panel.id)).toEqual(["status"])
    expect(shown).toContain("Go")
    expect(shown.some((line) => line.startsWith("checked"))).toBe(true)
    expect(shown).toContain(english["panel.refresh"]!)
  })

  test("the history strip shares the panel's width instead of a fixed size per bucket", async () => {
    const at = Date.now()
    const view = healthy(at)
    const snapshot = parsePayload({
      updatedAt: at,
      since: at,
      stale: false,
      status: "operational",
      components: [{ service: "go", status: "operational", reason: "none", since: 0, models: [], breakdown: [], speed: {} }],
      incidents: [],
      notes: [],
      history: Array.from({ length: 56 }, (_, index) => ({
        start: at - (56 - index) * 3_600_000,
        services: { go: index === 10 ? "degraded" : "operational" },
        models: {},
      })),
    })
    const { panels } = await mount({ ok: true, status: 200, json: { ...view, snapshot }, text: "" })

    const walk = (node: Node | null | undefined): Node[] =>
      node ? [...(node.kind === "box" ? [node] : []), ...(node.children ?? []).flatMap(walk)] : []
    const bars = walk(panels[0]!.render({}, { sessionId: "s" }))

    expect(bars).toHaveLength(56)
    // Every bar takes an equal share, so the strip is as wide as the panel and never overflows it.
    expect(bars.every((bar) => bar.grow === 1)).toBe(true)
    // A degraded bucket never has the healthy colour.
    expect(bars[10]!.fill).not.toBe(bars[0]!.fill)
  })

  test("a stale or failed panel never reads as healthy", async () => {
    const stale = await mount({ ok: true, status: 200, json: healthy(Date.now() - 3_600_000), text: "" })
    expect(texts(stale.panels[0]!.render({}, { sessionId: "s" })).join(" ")).toContain(english["panel.stale"]!)

    const down = await mount({ ok: false, status: 0, text: "", error: "connection refused" })
    const lines = texts(down.panels[0]!.render({}, { sessionId: "s" })).join(" ")
    expect(lines).toContain("connection refused")
    expect(lines).not.toContain("Operational")
  })

  test("shows a healthy, fresh scope as healthy", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })

    expect(shown?.label).toContain("[Go]")
    expect(shown?.tone).toBe("success")
  })

  test("always has a menu: the watched service, and the age of the last check", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const rows = pills[0]!.show({ sessionId: "s", directory: "/" })?.rows ?? []

    expect(rows.map((row) => row.id)).toEqual(["go", "checked"])
  })

  test("one failed check keeps the colour of recent data and names the failure at once", async () => {
    let now = Date.now()
    const view = { ...healthy(now - 60_000), checkedAt: now, error: "HTTP 503" }
    const { pills, panels, ticks } = await mount({ ok: true, status: 200, json: view, text: "" }, {}, () => now)
    const pill = () => pills[0]!.show({ sessionId: "s", directory: "/" })!
    const lines = texts(panels[0]!.render({}, { sessionId: "s" }))

    expect(pill().label).toEndWith("🟢")
    expect(pill().rows!.map((row) => row.id)).toEqual(["go", "error", "checked", "last-good"])
    expect(lines).toContain(`${english["panel.failed"]}: HTTP 503`)
    expect(lines).toContain(`${english["panel.lastGood"]}: 1 min`)

    // Three minutes without a good answer: now there is no usable, current data.
    now += 120_001
    ticks[0]!()
    expect(pill().label).toEndWith("❔️")
    expect(pill().tone).toBe("warning")
  })

  test("the menu never shows stale data as healthy", async () => {
    const props = { sessionId: "s", directory: "/" }
    const fresh = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    expect(fresh.pills[0]!.show(props)!.rows![0]).toMatchObject({ id: "go", detail: "operational", icon: "circle-check", tone: "success" })

    const old = await mount({ ok: true, status: 200, json: healthy(Date.now() - 3_600_000), text: "" })
    const rows = old.pills[0]!.show(props)!.rows!
    expect(rows.map((row) => row.id)).toEqual(["go", "checked"])
    expect(rows[0]).toMatchObject({ detail: "operational · stale", icon: "status", tone: "warning" })
    expect(rows[1]!.tone).toBe("warning")
  })

  test("after a failed check the menu says so, tells the last check from the last good one, and leaves the reason to the panel", async () => {
    const now = Date.now()
    const view = { ...healthy(now - 720_000), checkedAt: now - 5000, error: "HTTP 503" }
    const { pills, panels } = await mount({ ok: true, status: 200, json: view, text: "" }, {}, () => now)
    const rows = pills[0]!.show({ sessionId: "s", directory: "/" })!.rows!

    expect(rows.map((row) => row.id)).toEqual(["go", "error", "checked", "last-good"])
    expect(rows[1]!.label).toBe(english["panel.failed"]!)
    // A long system message would run out of the menu's frame.
    expect(JSON.stringify(rows)).not.toContain("HTTP 503")
    expect(texts(panels[0]!.render({}, { sessionId: "s" }))).toContain(`${english["panel.failed"]}: HTTP 503`)
    expect(rows[2]!.label).toBe("checked 5 s")
    expect(rows[3]!.label).toBe("last good check 12 min")
  })

  test("says so when the feed has none of the watched services, instead of an empty menu", async () => {
    const view = healthy(Date.now())
    const feed = parsePayload({
      updatedAt: Date.now(),
      since: 0,
      stale: false,
      status: "operational",
      components: [{ service: "free", status: "operational", reason: "none", since: 0, models: [], breakdown: [], speed: {} }],
      incidents: [],
      notes: [],
      history: [],
    })
    const { pills } = await mount({ ok: true, status: 200, json: { ...view, snapshot: feed }, text: "" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })

    expect(shown?.rows?.map((row) => row.id)).toEqual(["empty", "checked"])
    expect(shown?.tone).not.toBe("success")
  })

  test("draws its menu with UI nodes, in every state", async () => {
    const props = { sessionId: "s", directory: "/" }

    const fresh = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    expect(texts(fresh.pills[0]!.renderMenu!({}, props))).toContain("Go")

    const down = await mount({ ok: false, status: 0, text: "", error: "connection refused" })
    expect(texts(down.pills[0]!.renderMenu!({}, props))).toContain(english["panel.failed"]!)
  })

  test("never shows a stale answer as healthy", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: healthy(Date.now() - 3_600_000), text: "" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })

    expect(shown?.tone).toBe("warning")
    expect(shown?.title).toContain("stale")
  })

  test("shows a failed poll as unknown, never as operational", async () => {
    const { pills } = await mount({ ok: false, status: 0, text: "", error: "connection refused" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })

    expect(shown).toBeDefined()
    expect(shown?.tone).not.toBe("success")
    expect(shown?.title).toContain("unknown")

    // The pill only says "unknown"; its menu says that the check failed, and the panel says why.
    expect(shown?.rows?.map((row) => row.label)[0]).toBe(english["panel.failed"]!)
  })

  test("reads the app half's view from the shared store, and redraws when it changes", async () => {
    const { pills, publish, refreshed } = await mount(null)
    const props = { sessionId: "s", directory: "/" }

    // Nothing true to say before the app half reports: the pill stays away.
    expect(pills[0]!.show(props)).toBeUndefined()

    const before = refreshed()
    publish({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    expect(refreshed()).toBeGreaterThan(before)
    expect(pills[0]!.show(props)?.tone).toBe("success")
  })

  test("an untrusted store value is not a view", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: { output: healthy(Date.now()) }, text: "" })

    expect(pills[0]!.show({ sessionId: "s", directory: "/" })).toBeUndefined()
  })

  test("notifies again only when a new poll arrives with a new incident", async () => {
    const { notices, publish } = await mount({ ok: true, status: 200, json: unhealthy("outage"), text: "" }, { notify: "degraded" })
    expect(notices).toHaveLength(1)

    // The next poll with the same incident says nothing new.
    const again = unhealthy("outage")
    publish({ ok: true, status: 200, json: { ...again, checkedAt: Date.now() + 60_000 }, text: "" })
    expect(notices).toHaveLength(1)
  })

  test("refresh asks the app half through the store and shows busy until the answer lands", async () => {
    let now = Date.now()
    const { panels, refreshAsked, publish, ticks } = await mount(
      { ok: true, status: 200, json: healthy(now), text: "" },
      {},
      () => now,
    )
    const draw = () => panels[0]!.render({}, { sessionId: "s" })
    const refresh = () => pressables(draw()).find((node) => texts(node).includes(english["panel.refresh"]!))

    expect(refreshAsked()).toBe(0)
    expect(refresh()!.loading).toBe(false)
    refresh()!.press!()
    expect(refreshAsked()).toBe(now)
    expect(refresh()!.loading).toBe(true)

    // The answer ends the busy state.
    publish({ ok: true, status: 200, json: healthy(now + 1), text: "" })
    expect(refresh()!.loading).toBe(false)

    // An answer that never comes ends it too, after a while.
    refresh()!.press!()
    now += 25_001
    ticks[0]!()
    expect(refresh()!.loading).toBe(false)
  })

  test("old data at load asks for a poll at once, and the pill says it is checking, never healthy", async () => {
    const now = Date.now()
    const window = await mount({ ok: true, status: 200, json: healthy(now - 600_000), text: "" }, {}, () => now)
    const pill = () => window.pills[0]!.show({ sessionId: "s", directory: "/" })!

    expect(window.refreshAsked()).toBe(now)
    expect(pill().label).toEndWith("…")
    expect(pill().tone).not.toBe("success")
    expect(pill().title).toContain(english["panel.checking"]!)

    window.publish({ ok: true, status: 200, json: healthy(now), text: "" })
    expect(pill().tone).toBe("success")
  })

  test("a poll that fails or never answers ends the checking state as stale", async () => {
    let now = Date.now()
    const old = healthy(now - 600_000)
    const failed = await mount({ ok: true, status: 200, json: old, text: "" }, {}, () => now)
    const label = (window: typeof failed) => window.pills[0]!.show({ sessionId: "s", directory: "/" })!.label

    failed.publish({ ok: true, status: 200, json: { ...old, checkedAt: now, error: "HTTP 503" }, text: "" })
    expect(label(failed)).toEndWith("❔️")

    const silent = await mount({ ok: true, status: 200, json: old, text: "" }, {}, () => now)
    expect(label(silent)).toEndWith("…")
    now += 25_001
    silent.ticks[0]!()
    expect(label(silent)).toEndWith("❔️")
  })

  test("coming back to the window asks only for data older than the interval, once at a time", async () => {
    let now = Date.now()
    const window = await mount({ ok: true, status: 200, json: healthy(now), text: "" }, {}, () => now)
    const pill = () => window.pills[0]!.show({ sessionId: "s", directory: "/" })!

    now += 60_000
    window.setFocus(true)
    window.setVisible(true)
    expect(window.refreshAsked()).toBe(0)

    // Older than the interval but not stale: the last state stays on screen while the poll runs.
    now += 1
    window.setFocus(false)
    expect(window.refreshAsked()).toBe(0)
    window.setVisible(true)
    const asked = now
    expect(window.refreshAsked()).toBe(asked)
    expect(pill().tone).toBe("success")

    now += 1000
    window.setFocus(true)
    expect(window.refreshAsked()).toBe(asked)

    // The answer, even a failed one, is recent: the next focus does not ask again.
    window.publish({ ok: true, status: 200, json: { ...healthy(now), error: "HTTP 503" }, text: "" })
    window.setFocus(true)
    expect(window.refreshAsked()).toBe(asked)
  })

  test("says so when the app half never reports, instead of staying blank", async () => {
    let now = Date.now()
    const { pills, ticks } = await mount(null, {}, () => now)
    const props = { sessionId: "s", directory: "/" }

    ticks[0]!()
    expect(pills[0]!.show(props)).toBeUndefined()

    now += 30_001
    ticks[0]!()
    const shown = pills[0]!.show(props)
    expect(shown?.tone).not.toBe("success")
    expect(shown?.rows?.[0]?.label).toBe(english["panel.noData"])
  })

  const report = (window: { commands: Array<{ id: string; run: () => void }>; copied: string[] }) => {
    window.commands.find((command) => command.id === "diagnostics")!.run()
    return window.copied.at(-1)!
  }

  test("the diagnostics report works without a recording, and asks for no poll", async () => {
    const window = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    window.ticks[0]!()
    const text = report(window)

    expect(text).toContain("recording: off")
    expect(text).toContain("endpoint: official")
    expect(text).not.toContain("recording-on")
    expect(text).not.toContain("components")
    expect(window.refreshAsked()).toBe(0)
  })

  test("the report is saved as a file and copied, and stays on the clipboard when saving fails", async () => {
    const at = Date.UTC(2026, 11, 22, 13, 30, 5)
    const window = await mount({ ok: true, status: 200, json: healthy(at), text: "" }, {}, () => at)
    const text = report(window)
    await new Promise((resolve) => setTimeout(resolve, 0))

    const name = "provider-status-2026-12-22-143005.txt"
    expect(window.files).toEqual([{ name, content: text }])
    expect(window.toasts).toEqual([`${english["settings.debug.saved"]}|C:\\data\\provider-status\\${name}`])
    expect(window.revealed).toEqual([`C:\\data\\provider-status\\${name}`])

    window.disk.error = "denied"
    report(window)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(window.copied).toHaveLength(2)
    expect(window.files).toHaveLength(1)
    expect(window.revealed).toHaveLength(1)
    expect(window.toasts.at(-1)).toBe(`${english["settings.debug.notSaved"]}|denied`)
  })

  /** Go is operational in the feed, with models in the given states. */
  function withModels(at: number, states: Record<string, string>) {
    const breakdown = Object.entries(states).map(([id, status]) => ({ id, status, reason: status === "unknown" ? "monitoring" : "none", speed: {} }))
    const snapshot = parsePayload({
      updatedAt: at,
      since: at,
      stale: false,
      status: "operational",
      components: [{ service: "go", status: "operational", reason: "none", since: 0, models: [], breakdown, speed: {} }],
      incidents: [],
      notes: [],
      history: [],
    })
    return { ...healthy(at), snapshot }
  }

  test("a model the feed calls unknown is yellow, not a question mark, and the menu names it", async () => {
    const props = { sessionId: "s", directory: "/" }
    const json = withModels(Date.now(), { "glm-5.3": "operational", "glm-5.3-fast": "unknown" })

    const all = await mount({ ok: true, status: 200, json, text: "" })
    const shown = all.pills[0]!.show(props)!
    expect(shown.label).toEndWith("🟡")
    expect(shown.tone).toBe("warning")
    expect(shown.rows!.map((row) => row.id)).toEqual(["go", "model-go-glm-5.3-fast", "checked"])
    expect(shown.rows![1]).toMatchObject({ label: "glm-5.3-fast", detail: "unknown" })
    expect(shown.rows![1]!.tone).not.toBe("success")

    // A user who does not watch this model does not hear about it.
    const picked = await mount({ ok: true, status: 200, json, text: "" }, { allModels: false, models: ["glm-5.3"] })
    expect(picked.pills[0]!.show(props)!.tone).toBe("success")

    // It is not an incident either: the service itself is fine.
    const alerting = await mount({ ok: true, status: 200, json, text: "" }, { notify: "degraded" })
    expect(alerting.notices).toEqual([])
  })

  test("the menu names three affected models and counts the rest", async () => {
    const json = withModels(Date.now(), { a: "unknown", b: "unknown", c: "unknown", d: "unknown", e: "unknown" })
    const { pills } = await mount({ ok: true, status: 200, json, text: "" })
    const rows = pills[0]!.show({ sessionId: "s", directory: "/" })!.rows!

    expect(rows.map((row) => row.label).slice(1, -1)).toEqual(["a", "b", "c", "+2"])
  })

  test("the menu names the worst models first, so the count never hides an outage", async () => {
    const json = withModels(Date.now(), { a: "unknown", b: "unknown", c: "degraded", d: "unknown", e: "outage" })
    const { pills } = await mount({ ok: true, status: 200, json, text: "" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })!

    expect(shown.label).toEndWith("🔴")
    expect(shown.rows!.map((row) => row.label).slice(1, -1)).toEqual(["e", "c", "a", "+2"])
  })

  test("the recording tells which models are not operational, once per change", async () => {
    const at = Date.now()
    const json = withModels(at, { "glm-5.3-fast": "unknown" })
    const window = await mount({ ok: true, status: 200, json, text: "" }, {}, undefined, { debug: true })
    window.publish({ ok: true, status: 200, json: { ...json, checkedAt: at + 1 }, text: "" })
    expect(report(window).match(/ health /g)).toHaveLength(1)
    expect(report(window)).toContain('health state="degraded" services="go=operational" notOperational="go/glm-5.3-fast=unknown/monitoring"')

    window.publish({ ok: true, status: 200, json: withModels(at + 2, { "glm-5.3-fast": "operational" }), text: "" })
    expect(report(window)).toContain('notOperational="none"')
  })

  test("the recording tells what the host drew as the pill, without naming the session", async () => {
    let now = Date.now()
    const window = await mount({ ok: true, status: 200, json: healthy(now), text: "" }, {}, () => now, { debug: true })
    const draw = (sessionId: string) => window.pills[0]!.show({ sessionId, directory: "/secret" })

    draw("ses_one")
    draw("ses_one")
    now += 200_000
    draw("ses_two")
    const text = report(window)

    // Tab 1 was not drawn again after its data went stale: that is the fault this looks for.
    expect(text).toContain(`tab 1: "OpenCode · Go · operational", ${new Date(now - 200_000).toISOString()} (200 s ago)`)
    expect(text).toContain('tab 2: "OpenCode · Go · operational · stale"')
    expect(text.match(/pill-drawn/g)).toHaveLength(2)
    expect(text).not.toContain("ses_")
    expect(text).not.toContain("secret")
  })

  test("a recording shows a change the window never heard about, and does not repair it", async () => {
    const at = Date.now()
    const window = await mount({ ok: true, status: 200, json: healthy(at), text: "" }, {}, undefined, { debug: true })

    window.stores.setSilently("cache", healthy(at + 60_000))
    window.ticks[0]!()
    window.ticks[0]!()
    const text = report(window)

    expect(text.match(/change-missed/g)).toHaveLength(1)
    expect(text).toContain(`window view:\n  store version: 1\n  checked: ${new Date(at).toISOString()}`)
    expect(text).toContain(`store view:\n  store version: 2\n  checked: ${new Date(at + 60_000).toISOString()}`)
  })

  test("the switch on the settings page starts and clears the recording without a reload", async () => {
    const window = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const walk = (node: Node | null | undefined): Node[] =>
      node ? [...(node.kind === "switch" ? [node] : []), ...(node.children ?? []).flatMap(walk)] : []
    const toggle = () => walk(window.pages[0]!.render({}, {} as never)).find((node) => node.content === english["settings.debug.recording"])!

    expect(toggle().checked).toBe(false)
    toggle().change!({ checked: true })
    expect(window.saved()).toEqual({ debug: true })
    expect(report(window)).toContain("recording-on")
    // The current health is recorded at once, not with the next poll.
    expect(report(window)).toContain('health state="operational"')

    // A changed scope is a changed health, also without a new poll. The feed here has no PAYG.
    const watch = (label: string, checked: boolean) =>
      walk(window.pages[0]!.render({}, {} as never)).find((node) => node.content === label)!.change!({ checked })
    watch(english["service.payg"]!, true)
    watch(english["service.go"]!, false)
    expect(report(window)).toContain('health state="unknown" services="" notOperational="none"')

    toggle().change!({ checked: false })
    expect(report(window)).not.toContain("recording-on")
  })

  test("the report carries only this plugin's console lines", async () => {
    const window = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    window.consoleLines.push(
      { plugin: "provider-status", level: "warn", message: "own line\ntraceback", count: 2 },
      { plugin: "other", level: "warn", message: "foreign line", count: 1 },
    )
    const text = report(window)

    expect(text).toContain("warn: own line (x2)")
    expect(text).not.toContain("traceback")
    expect(text).not.toContain("foreign line")
  })

  test("declares the network capability for the app half, and no server access", () => {
    const manifest = readFileSync(join(root, "dist", "gui", "plugin.toml"), "utf8")

    expect(manifest).toMatch(/^capabilities\s*=\s*\["network"\]$/m)
    expect(manifest).toMatch(/^app\s*=\s*"app\.js"$/m)
    expect(manifest).toMatch(/^id\s*=\s*"provider-status"/m)
  })

  test("the window has one timer, never fetches and never calls a server", () => {
    expect(source.match(/\bsetInterval\b/g)).toHaveLength(1)
    expect(source).not.toMatch(/\bsetTimeout\b/)
    expect(source).not.toMatch(/\bfetch\(|FetchAsync|RpcAsync|OnEvent/)
    expect(source).not.toMatch(/\bXMLHttpRequest\b|\bWebSocket\b/)
  })
})

/** Runs the real app half (`dist/gui/app.js`) against a fake host with a scripted HTTP client. */
async function mountApp(answers: Array<{ ok: boolean; status: number; json?: unknown; text?: string; error?: string }>, options: Record<string, unknown> = {}) {
  const stores = memoryStores()
  let prefs: Record<string, unknown> = {}
  const requests: Array<{ url: string }> = []
  const ticks: Array<() => void> = []
  let disposing: ((reason?: string) => void) | undefined
  let stopped = 0

  const ctx = {
    id: "provider-status",
    options,
    contract: "1.21",
    services: {
      Http: {
        FetchAsync: async (request: { url: string }) => {
          requests.push(request)
          const answer = answers[Math.min(requests.length - 1, answers.length - 1)]!
          return { headers: {}, text: "", ...answer }
        },
      },
      // `Changed` never reaches the app half here: the watch has to see the switch.
      Store: { Memory: stores.memory, Value: () => ({ Get: () => prefs, Changed: { Connect: () => undefined } }) },
      Console: { Log: () => undefined, Warn: () => undefined, Error: () => undefined },
    },
    Disposing: { Connect: (callback: () => void) => void (disposing = callback) },
  }

  const module: { exports: { setup?: (ctx: unknown) => void } } = { exports: {} }
  const require = (id: string) => {
    if (id === "@opencode/plugin") return { defineApp: (setup: (ctx: unknown) => void) => ({ setup }) }
    throw new Error(`The app does not provide ${id}`)
  }
  new Function("module", "require", "setInterval", "clearInterval", appSource)(
    module,
    require,
    (callback: () => void) => {
      ticks.push(callback)
      return ticks.length
    },
    () => void stopped++,
  )
  module.exports.setup!(ctx)
  await new Promise((resolve) => setTimeout(resolve, 0))

  return {
    requests,
    ticks,
    view: () => stores.values.get("cache") as { snapshot: unknown; error: string | null; fetchedAt: number | null } | null,
    askRefresh: (at: number) => stores.memory("refresh", 0).Set(at),
    /** A window's write the app half sees in the value but never hears about through `Changed`. */
    askRefreshSilently: (at: number) => void stores.values.set("refresh", at),
    dispose: (reason?: string) => disposing?.(reason),
    setPrefs: (next: Record<string, unknown>) => void (prefs = next),
    recording: () => stores.values.get("diag-app") as { beat: number | null; events: Array<{ event: string; data?: Record<string, unknown> }> } | null,
    stopped: () => stopped,
  }
}

const feed = {
  updatedAt: Date.now(),
  since: 0,
  stale: false,
  status: "operational",
  components: [{ service: "go", status: "operational", reason: "none", since: 0, models: [], breakdown: [], speed: {} }],
  incidents: [],
  notes: [],
  history: [],
}

describe("the app half", () => {
  test("polls the feed once at start with the host's HTTP client and shares the view", async () => {
    const { requests, view, ticks } = await mountApp([{ ok: true, status: 200, json: feed }])

    expect(requests.map((request) => request.url)).toEqual(["https://status.opencode.ai/api/status"])
    expect(view()?.snapshot).not.toBeNull()
    expect(view()?.error).toBeNull()
    // The poll interval and the refresh watch.
    expect(ticks).toHaveLength(2)
  })

  test("its watch answers a refresh that Changed never delivered, once per request", async () => {
    const { requests, ticks, askRefreshSilently } = await mountApp([{ ok: true, status: 200, json: feed }])
    const watch = ticks[1]!

    watch()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests).toHaveLength(1)

    askRefreshSilently(Date.now())
    watch()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests).toHaveLength(2)

    watch()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests).toHaveLength(2)
  })

  test("polls on every interval tick and when a window asks for a refresh", async () => {
    const { requests, ticks, askRefresh } = await mountApp([{ ok: true, status: 200, json: feed }])

    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests).toHaveLength(2)

    askRefresh(Date.now())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests).toHaveLength(3)
  })

  test("a failed poll keeps the last good snapshot and records the error, never health", async () => {
    const { ticks, view } = await mountApp([
      { ok: true, status: 200, json: feed },
      { ok: false, status: 503, error: "HTTP 503" },
    ])
    const good = view()?.fetchedAt

    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(view()?.snapshot).not.toBeNull()
    expect(view()?.fetchedAt).toBe(good!)
    expect(view()?.error).toBe("HTTP 503")
  })

  test("a body that is not a status document is an error, not a view of health", async () => {
    const { view } = await mountApp([{ ok: true, status: 200, json: { hello: "world" } }])

    expect(view()?.snapshot).toBeNull()
    expect(view()?.error).toContain("status document")
  })

  test("parses a JSON body the host left as text", async () => {
    const { view } = await mountApp([{ ok: true, status: 200, text: JSON.stringify(feed) }])

    expect(view()?.snapshot).not.toBeNull()
  })

  test("records its polls only while the debug recording is on", async () => {
    const quiet = await mountApp([{ ok: true, status: 200, json: feed }])
    quiet.ticks[1]!()
    expect(quiet.recording()).toBeNull()

    const { recording, dispose } = await mountApp([{ ok: false, status: 503, error: "HTTP 503" }], { debug: true })
    expect(recording()!.events.map((entry) => entry.event)).toEqual(["recording-on", "setup", "poll-start", "poll-end", "cache-set"])
    expect(recording()!.events[2]!.data).toEqual({ poll: 1, trigger: "start" })
    expect(recording()!.events[3]!.data).toMatchObject({ ok: false, status: 503, error: "HTTP 503" })

    dispose("reload")
    expect(recording()!.events.at(-1)).toMatchObject({ event: "dispose", data: { reason: "reload" } })
  })

  test("its watch follows the debug switch without a reload", async () => {
    const { ticks, setPrefs, recording } = await mountApp([{ ok: true, status: 200, json: feed }])

    setPrefs({ debug: true })
    ticks[1]!()
    expect(recording()!.events[0]!.event).toBe("recording-on")
    expect(recording()!.beat).not.toBeNull()

    setPrefs({ debug: false })
    ticks[1]!()
    expect(recording()).toBeNull()
  })

  test("stops its timers when the plugin goes away", async () => {
    const { dispose, stopped } = await mountApp([{ ok: true, status: 200, json: feed }])

    dispose()
    expect(stopped()).toBe(2)
  })
})
