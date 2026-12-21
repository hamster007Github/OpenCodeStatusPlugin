import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { parsePayload } from "../src/status/parse"

/**
 * Run the real window bundle (`dist/gui/init.js`) against a fake host, the way the desktop evaluates
 * it: a script with `module` and `require`, whose `@opencode/plugin` is the host's. This catches
 * setup-time crashes and pins the invariants the window has to keep: it reads the server's cache over
 * RPC, from the app's own server, and it never fetches the status endpoint or runs a timer.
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
const english: Record<string, string> = JSON.parse(readFileSync(join(root, "dist", "gui", "locales", "en.json"), "utf8"))

/** The server's cache: the snapshot is already normalised, as the RPC returns it. */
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
  children?: Array<Node | null | undefined>
}

const fakeUi = {
  col: (_props: unknown, children: Node[]): Node => ({ kind: "col", children }),
  box: (props: { grow?: number; fill?: string }): Node => ({ kind: "box", grow: props.grow, fill: props.fill }),
  row: (props: { onPress?: () => void }, children: Node[]): Node => ({ kind: "row", press: props.onPress, children }),
  text: (content: string | number): Node => ({ kind: "text", content }),
  icon: (name: string): Node => ({ kind: "icon", content: name }),
  button: (props: { text?: string; onPress?: () => void }): Node => ({ kind: "button", content: props.text, press: props.onPress }),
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
    | { label: string; tone?: string; title?: string; rows?: Array<{ id: string; label: string }> }
    | undefined
}

type Reply = unknown | ((index: number) => unknown)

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

async function mount(reply: Reply, initialPrefs: Record<string, unknown> = {}, now?: () => number) {
  const rpc: Array<{ id: string; method: string; options: Record<string, unknown> }> = []
  const events: Array<{ prefix: string; options: unknown }> = []
  const listeners: Array<(event: { type: string }) => void> = []
  const pills: Pill[] = []
  const panels: PanelSpec[] = []
  const pages: PanelSpec[] = []
  const commands: Array<{ id: string; title: string; run: () => void }> = []
  const notices: Array<{ id?: string; title: string; body?: string; variant?: string }> = []
  const ticks: Array<() => void> = []
  let stored: Record<string, unknown> = { ...initialPrefs }
  const opened: string[] = []
  const logs: string[] = []
  let refreshed = 0

  const services = {
    Server: {
      RpcAsync: async (id: string, method: string, _input: unknown, options: Record<string, unknown>) => {
        const index = rpc.length
        rpc.push({ id, method, options })
        return typeof reply === "function" ? (reply as (index: number) => unknown)(index) : reply
      },
      OnEvent: (prefix: string, options: unknown) => {
        events.push({ prefix, options })
        return { Connect: (callback: (event: { type: string }) => void) => void listeners.push(callback) }
      },
      Connected: { Connect: () => undefined },
    },
    Store: {
      Value: () => ({
        Get: () => stored,
        Set: (value: Record<string, unknown>) => void (stored = value),
        Changed: { Connect: () => undefined },
      }),
      Memory: (_name: string, initial: unknown) => ({ Get: () => initial, Set: () => undefined, Changed: { Connect: () => undefined } }),
    },
    I18n: { T: (key: string) => english[key] ?? key },
    System: { OpenExternal: () => undefined },
    Layout: { OpenPanel: (id: string) => void opened.push(id) },
    Notifications: { Notify: (spec: { id?: string; title: string; body?: string; variant?: string }) => void notices.push(spec) },
    Console: {
      Log: (...args: unknown[]) => void logs.push(args.join(" ")),
      Warn: (...args: unknown[]) => void logs.push(args.join(" ")),
      Error: (...args: unknown[]) => void logs.push(args.join(" ")),
    },
  }

  const ctx = {
    id: "provider-status",
    options: {},
    services,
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
  // The first read is asynchronous: let it land.
  await new Promise((resolve) => setTimeout(resolve, 0))

  return { ticks, rpc, events, listeners, pills, panels, pages, commands, notices, saved: () => stored, opened, logs, refreshed: () => refreshed }
}

describe("the window bundle", () => {
  test("registers one composer pill and reads the cache at setup", async () => {
    const { rpc, pills } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })

    expect(pills.map((pill) => pill.id)).toEqual(["status"])
    expect(rpc.map((call) => [call.id, call.method])).toEqual([["provider-status", "snapshot"]])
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

    expect(commands.map((command) => command.id)).toEqual(["open"])
    commands[0]!.run()
    expect(opened).toEqual(["status"])
  })

  test("sends no notification unless the user opted in", async () => {
    const { notices } = await mount({ ok: true, status: 200, json: unhealthy("outage"), text: "" })

    expect(notices).toEqual([])
  })

  test("notifies once about an outage in the watched scope, with an id the host can deduplicate", async () => {
    const { notices, listeners } = await mount({ ok: true, status: 200, json: unhealthy("outage"), text: "" }, { notify: "degraded" })

    expect(notices).toHaveLength(1)
    expect(notices[0]!.variant).toBe("error")
    expect(notices[0]!.id).toContain("go")

    // The same incident arriving again (a reload, the next poll) says nothing new.
    listeners[0]!({ type: "provider-status.changed" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(notices).toHaveLength(1)
  })

  test("a notification level above the state stays silent, and a healthy feed never notifies", async () => {
    const quiet = await mount({ ok: true, status: 200, json: unhealthy("degraded"), text: "" }, { notify: "outage" })
    expect(quiet.notices).toEqual([])

    const fine = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" }, { notify: "degraded" })
    expect(fine.notices).toEqual([])
  })

  test("an unreachable server is not an outage and sends no notification", async () => {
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

  test("reads the app's own server and listens to it, whatever server the window is on", async () => {
    const { rpc, events } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })

    for (const call of rpc) expect(call.options.server).toBe("local")
    expect(events.map((entry) => entry.options)).toEqual([{ server: "local" }])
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
    expect(texts(down.pills[0]!.renderMenu!({}, props))).toContain("connection refused")
  })

  test("accepts the view wrapped in an output envelope", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: { output: healthy(Date.now()) }, text: "" })

    expect(pills[0]!.show({ sessionId: "s", directory: "/" })?.tone).toBe("success")
  })

  test("never shows a stale answer as healthy", async () => {
    const { pills } = await mount({ ok: true, status: 200, json: healthy(Date.now() - 3_600_000), text: "" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })

    expect(shown?.tone).toBe("warning")
    expect(shown?.title).toContain("stale")
  })

  test("shows an unreachable server as unknown, never as operational", async () => {
    const { pills, logs } = await mount({ ok: false, status: 0, text: "", error: "connection refused" })
    const shown = pills[0]!.show({ sessionId: "s", directory: "/" })

    expect(shown).toBeDefined()
    expect(shown?.tone).not.toBe("success")
    expect(shown?.title).toContain("unknown")

    // The pill only says "unknown", so the reason is in its menu and in the plugin console.
    expect(shown?.rows?.map((row) => row.label)[0]).toBe("connection refused")
    expect(logs.join("\n")).toContain("connection refused")
  })

  test("reloads on the server's event and ignores unrelated ones", async () => {
    const { rpc, listeners } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    expect(rpc).toHaveLength(1)

    for (const listener of listeners) listener({ type: "session.updated" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(1)

    for (const listener of listeners) listener({ type: "rpc.provider-status.changed" })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(2)
  })

  test("finds the server's event whichever way the host spells it", async () => {
    const spellings = [
      { type: "plugin.event", data: {} },
      { type: "something.changed", data: { rpcId: "provider-status" } },
      { type: "provider-status.changed" },
    ]

    for (const event of spellings) {
      const { rpc, listeners } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
      for (const listener of listeners) listener(event)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(rpc).toHaveLength(2)
    }
  })

  test("a burst of events reloads once, and every new event type is logged once", async () => {
    const { rpc, listeners, logs } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })

    for (let index = 0; index < 5; index++) for (const listener of listeners) listener({ type: "plugin.other" })
    for (let index = 0; index < 3; index++) for (const listener of listeners) listener({ type: "session.updated" })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(rpc).toHaveLength(2)
    expect(logs.filter((line) => line.includes("session.updated"))).toHaveLength(1)
    expect(logs.filter((line) => line.includes("plugin.other"))).toHaveLength(1)
  })

  test("an unrelated plugin event never swallows the server's own event", async () => {
    const { rpc, listeners } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })

    for (const listener of listeners) listener({ type: "plugin.other" })
    for (const listener of listeners) listener({ type: "rpc.provider-status.changed" })
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The initial read, the broad guess, and the exact event.
    expect(rpc).toHaveLength(3)
  })

  test("declares the capability its RPC call needs, and the id the server part uses", () => {
    // The host refuses `Server.RpcAsync` for a plugin that does not declare `server-write`.
    const manifest = readFileSync(join(root, "dist", "gui", "plugin.toml"), "utf8")

    expect(source).toContain("RpcAsync")
    expect(manifest).toMatch(/^capabilities\s*=\s*\[[^\]]*"server-write"/m)
    expect(manifest).toMatch(/^id\s*=\s*"provider-status"/m)
  })

  test("a fresh cache needs no request from the redraw tick", async () => {
    const { ticks, rpc, pills } = await mount({ ok: true, status: 200, json: healthy(Date.now()), text: "" })
    const before = rpc.length

    expect(ticks).toHaveLength(1)
    expect(pills).toHaveLength(1)
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(before)
  })

  test("retries a failed cold read on the redraw tick and recovers", async () => {
    const at = Date.now()
    const replies = [
      { ok: false, status: 400, json: null, error: "rpc.unavailable", text: "RPC is unavailable: provider-status" },
      { ok: true, status: 200, json: healthy(at), text: "" },
    ]
    const { rpc, ticks, pills } = await mount((index: number) => replies[index] ?? replies[1]!)
    const props = { sessionId: "s", directory: "/" }

    expect(rpc).toHaveLength(1)
    expect(pills[0]!.show(props)?.tone).not.toBe("success")

    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(2)
    expect(pills[0]!.show(props)?.tone).toBe("success")

    // Once the cache is loaded the tick goes back to redrawing only.
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(2)
  })

  test("re-reads the cache after a poll interval without an event, so missed events and an idle app server heal", async () => {
    let now = Date.now()
    const { rpc, ticks } = await mount(
      () => ({ ok: true, status: 200, json: healthy(now), text: "" }),
      {},
      () => now,
    )

    expect(rpc).toHaveLength(1)

    // Exactly one interval plus the grace period is not yet overdue.
    now += 60_000 + 15_000
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(1)

    now += 1
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(2)
  })

  test("backs off retries while reads keep failing, then recovers", async () => {
    const failure = { ok: false, status: 400, json: null, error: "rpc.unavailable", text: "" }
    const ok = { ok: true, status: 200, json: healthy(Date.now()), text: "" }
    const replies = [failure, failure, failure, ok]
    const { rpc, ticks } = await mount((index: number) => replies[Math.min(index, replies.length - 1)]!)

    expect(rpc).toHaveLength(1)

    // First failure retries on the next tick; the second skips one tick before retrying.
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(2)

    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(2)

    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(3)

    // Third failure skips two ticks; then the next attempt succeeds.
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(3)
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(3)
    ticks[0]!()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc).toHaveLength(4)
  })

  test("has one timer, never fetches the status endpoint, and only reads the cache over RPC", () => {
    expect(source.match(/\bsetInterval\b/g)).toHaveLength(1)
    expect(source).not.toMatch(/\bsetTimeout\b/)
    expect(source).not.toMatch(/\bfetch\(/)
    expect(source).not.toMatch(/\bXMLHttpRequest\b|\bWebSocket\b/)
  })
})
