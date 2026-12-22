import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { DEFAULT, SLIDER_MAX, SLIDER_MIN, defaultTrigger, fromPercent, thresholds } from "./thresholds"
import { cacheShare, emptyStats, perSecond, tally, toolCalls, topTools, unfinished, waitTime, writeTime, type Stats, type StoredMessage } from "./stats"

interface Row { id: string; tokens: number }
interface Group { id: string; tokens: number; count: number; items: { label: string; tokens: number }[] }
interface Panel { exact: boolean; local?: boolean; used: number; limit: number; trigger: number; rows: Row[]; deferred: Row[]; groups: Group[] }
interface Entry { panel?: Panel; error?: string; loading: boolean; version: string; compactedAt?: number; model?: { providerID: string; id: string }; cache?: { input: number; cacheRead: number; cacheWrite: number } }
interface Option { tokens: number; buffer: string | null }
interface Info { output?: number; input: string[]; efforts: string[] }
/** Totals of the full pages already read, then of everything. */
interface Totals { done: Stats; cursor?: string; all: Stats; version: string; loading: boolean }

const COLORS: Record<string, UiColor> = {
  messages: ui.hex("#2F7DE1"),
  mcpTools: ui.hex("#F0743E"),
  systemTools: ui.hex("#12B08C"),
  systemPrompt: ui.hex("#EFA30F"),
  agents: ui.hex("#9B6BDF"),
  skills: ui.hex("#858585"),
  mcpInstructions: ui.hex("#6F7F8F"),
  buffer: ui.hex("#B9B9B9"),
  free: "surface-3",
}
type UiColor = Parameters<typeof ui.box>[0] extends { fill?: infer C } ? C : never

const WIDTH = 376
const MAX_ITEMS = 40
const POPOVER = "panel"
const TAB = "tab"
const PAGE = 200
const TRIGGER = "context-panel-trigger"
const FONT = { size: 13, lineHeight: 18 } as const

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Models = ctx.GetService("Models")
  const Popover = ctx.GetService("Popover")
  const Commands = ctx.GetService("Commands")
  const Toast = ctx.GetService("Toast")
  const Theme = ctx.GetService("Theme")
  const Layout = ctx.GetService("Layout")
  const I18n = ctx.GetService("I18n")
  const changed = ctx.CreateSignal()
  const entries = new Map<string, Entry>()
  const open = new Set<string>()
  const totals = new Map<string, Totals>()
  const infos = new Map<string, Info>()
  /** Where the slider is being dragged, in percent of the window. */
  let draft: number | undefined
  let saving = false
  /** The latest choice made while another was being saved. */
  let queued: { session: Session; option: Option } | undefined

  const key = (s: Session) => `${s.serverId}:${s.id}`
  const k = (n: number) => {
    if (n < 1000) return I18n.Number(n)
    if (n >= 999_500) return `${I18n.Number(Number((n / 1_000_000).toFixed(2)))} M`
    const value = n / 1000
    return `${I18n.Number(Number(value.toFixed(value < 1000 ? 1 : 0)))} k`
  }
  /** One decimal always, so the column lines up: "33,8 %", "1,0 %". */
  const pct = (n: number, limit: number) => {
    const tenths = limit > 0 ? Math.round((n / limit) * 1000) : 0
    if (tenths === 0 && n > 0) return `< ${I18n.Number(0.1)} %`
    const decimal = I18n.Number(0.5).replace(/[^.,٫]/g, "") || "."
    return `${I18n.Number(Math.floor(tenths / 10))}${decimal}${I18n.Number(tenths % 10)} %`
  }

  const versionOf = (s: Session) => `${s.messagesVersion}:${s.providerId ?? ""}/${s.modelId ?? ""}`

  async function load(session: Session, force = false) {
    const id = key(session)
    const version = versionOf(session)
    const previous = entries.get(id)
    if (previous?.loading || (!force && previous?.version === version && previous.panel)) return
    if (entries.size > 20 && !previous) entries.clear()
    const entry: Entry = { ...previous, loading: true, version, error: undefined }
    entries.set(id, entry)
    changed.Fire()
    const target = { server: session.serverId, directory: session.directory, timeout: 15 }
    try {
      const res = await Server.RequestAsync("GET", `/api/experimental/session/${session.id}/context/usage?includeText=true`, null, target)
      const usage = res.json?.data ?? res.json
      if (!res.ok || !usage?.window) throw new Error(res.status === 404 ? I18n.T("error.old") : I18n.T("error.load"))
      const rpc = await Server.RpcAsync("context-panel", "analyze", { usage }, target)
      const panel = rpc.json?.output ?? rpc.json
      if (!rpc.ok || !Array.isArray(panel?.rows)) throw new Error(I18n.T("error.server"))
      entry.panel = panel as Panel
      entry.model = usage.window.model
      entry.cache = usage.cache?.session
      const ref = usage.buckets?.find((b: { id: string }) => b.id === "compaction")?.items?.[0]?.ref?.messageID
      entry.compactedAt = undefined
      if (ref) {
        const message = await Server.RequestAsync("GET", `/api/session/${session.id}/message/${ref}`, null, target)
        const created = (message.json?.data ?? message.json)?.time?.created
        if (typeof created === "number") entry.compactedAt = created
      }
    } catch (error) {
      entry.error = error instanceof Error ? error.message : String(error)
    }
    entry.loading = false
    changed.Fire()
    // A message that landed while this ran is picked up here.
    const now = Sessions.Get(session.id, session.serverId)
    if (!entry.error && now && !now.busy && Popover.IsOpen(POPOVER) && versionOf(now) !== version) void load(now)
  }

  /** Reads the session's messages page by page; full pages are counted once and kept. */
  async function loadTotals(session: Session, force = false) {
    const id = key(session)
    const version = session.busy ? "" : versionOf(session)
    const previous = force ? undefined : totals.get(id)
    if (totals.get(id)?.loading || previous?.version === version) return
    if (totals.size > 20 && !previous) totals.clear()
    const entry: Totals = { done: previous?.done ?? emptyStats(), cursor: previous?.cursor, all: previous?.all ?? emptyStats(), version, loading: true }
    totals.set(id, entry)
    const target = { server: session.serverId, directory: session.directory, timeout: 15 }
    for (;;) {
      // A cursor carries its own order.
      const query = entry.cursor ? `cursor=${encodeURIComponent(entry.cursor)}` : "order=asc"
      const res = await Server.RequestAsync("GET", `/api/session/${session.id}/message?limit=${PAGE}&${query}`, null, target)
      const page = res.json?.data as StoredMessage[] | undefined
      if (!res.ok || !Array.isArray(page)) break
      const counted = tally(entry.done, page)
      entry.all = counted
      const next = res.json?.cursor?.next
      if (page.length < PAGE || typeof next !== "string") break
      // A reply still being written must be counted again later.
      if (page.some(unfinished)) break
      entry.done = counted
      entry.cursor = next
    }
    entry.loading = false
    changed.Fire()
  }

  const modelKey = (session: Session, model: { providerID: string; id: string }) => `${session.serverId}:${model.providerID}/${model.id}`

  async function loadInfo(session: Session, model: { providerID: string; id: string }) {
    const id = modelKey(session, model)
    if (infos.has(id)) return
    infos.set(id, { input: [], efforts: [] })
    const res = await Server.RequestAsync("GET", "/api/model", null, { server: session.serverId, directory: session.directory, timeout: 15 })
    const found = res.json?.data?.find?.((m: { providerID: string; id: string }) => m.providerID === model.providerID && m.id === model.id)
    if (!found) return
    infos.set(id, { output: found.limit?.output, input: found.capabilities?.input ?? [], efforts: (found.variants ?? []).map((v: { id: string }) => v.id) })
    changed.Fire()
  }

  async function choose(session: Session, option: Option) {
    const panel = entries.get(key(session))?.panel
    if (!panel) return
    if (saving) {
      queued = { session, option }
      return
    }
    saving = true
    changed.Fire()
    const target = { server: session.serverId, directory: session.directory, timeout: 10 }
    const res = await Server.RpcAsync("context-panel", "setBuffer", { buffer: option.buffer }, target)
    let applied = false
    // The server watches its configuration file; wait until it reports the new threshold.
    for (let i = 0; res.ok && i < 12 && !applied && !queued; i++) {
      await task.wait(0.25)
      const usage = await Server.RequestAsync("GET", `/api/experimental/session/${session.id}/context/usage`, null, target)
      const trigger = (usage.json?.data ?? usage.json)?.window?.compactionTrigger
      applied = typeof trigger === "number" && Math.abs(trigger - option.tokens) <= panel.limit * 0.0005 + 1
    }
    saving = false
    if (res.ok && queued) {
      const next = queued
      queued = undefined
      return choose(next.session, next.option)
    }
    queued = undefined
    if (!res.ok) Toast.Show({ title: I18n.T("save.failed"), description: res.json?.message ?? res.error, variant: "error" })
    else if (!applied) Toast.Show({ title: I18n.T("save.overridden"), description: I18n.T("save.overridden.detail") })
    await load(session, true)
    // Dropped only now, so the slider never jumps back to the old value in between.
    if (!saving) draft = undefined
    changed.Fire()
  }

  const text = (value: string, props: Record<string, unknown> = {}) => ui.text(value, { ...FONT, color: "text-chrome", ...props })
  const figure = (value: string, w: number, color = "text-chrome") =>
    ui.row({ w, justify: "end", shrink: false }, [text(value, { tabular: true, noWrap: true, color })])

  function line(row: Row, limit: number, share = true) {
    return ui.row({ key: `row-${row.id}`, w: "full", h: 24, gap: 12, align: "center" }, [
      ui.box({ w: 10, h: 10, radius: 2.5, shrink: false, fill: COLORS[row.id] ?? "surface-4" }),
      ui.row({ grow: 1, minW: 0, shrink: true }, [text(I18n.T(`row.${row.id}`), { truncate: true, minW: 0, shrink: true })]),
      figure(k(row.tokens), 56, "text-muted"),
      figure(share ? pct(row.tokens, limit) : "—", 52, share ? "text-chrome" : "text-muted"),
    ])
  }

  /** `aligned` keeps the free room before the buffer, so the buffer starts where the slider below stands. */
  function bar(panel: Panel, width = WIDTH - 32, h = 5, aligned = false) {
    const parts = panel.rows.filter((r) => r.id !== "free" && r.tokens > 0 && !(aligned && r.id === "buffer"))
    const buffer = aligned ? panel.limit - Math.max(panel.used, draft === undefined ? panel.trigger : fromPercent(draft, panel.limit).tokens) : 0
    const scale = width / Math.max(1, panel.limit)
    return ui.row(
      { w: "full", h, radius: h / 2, clip: h / 2, gap: 1, fill: "surface-3", role: "img", label: I18n.T("bar", { used: k(panel.used), limit: k(panel.limit) }) },
      [
        ...parts.map((r) => ui.box({ key: `bar-${r.id}`, w: Math.max(2, r.tokens * scale - 1), h, shrink: r.id === "messages", fill: COLORS[r.id] })),
        ...(buffer > 0 ? [ui.box({ grow: 1 }), ui.box({ key: "bar-buffer", w: Math.max(2, buffer * scale), h, shrink: false, fill: COLORS.buffer })] : []),
      ],
    )
  }

  function group(g: Group) {
    const expanded = open.has(g.id)
    const head = ui.row(
      {
        key: `group-${g.id}`, w: "full", h: 26, gap: 10, align: "center", radius: 4, hover: "surface-hover", role: "button", focusable: true,
        label: `${I18n.T(`group.${g.id}`)}, ${g.count}`,
        onPress: () => {
          if (expanded) open.delete(g.id)
          else open.add(g.id)
          changed.Fire()
        },
      },
      [
        ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "icon-weak" }),
        ui.row({ grow: 1, minW: 0 }, [text(I18n.T(`group.${g.id}`))]),
        figure(I18n.Number(g.count), 44, "text-muted"),
      ],
    )
    if (!expanded) return [head]
    const rows = g.items.slice(0, MAX_ITEMS).map((item, i) =>
      ui.row({ key: `item-${g.id}-${i}`, w: "full", h: 22, pl: 22, gap: 8, align: "center" }, [
        ui.row({ grow: 1, minW: 0, shrink: true }, [text(g.id === "messageDetail" ? I18n.T(`bucket.${item.label}`) : item.label, { size: 12, color: "text-muted", truncate: true, minW: 0, shrink: true })]),
        figure(k(item.tokens), 62, "text-muted"),
      ]),
    )
    if (g.items.length > MAX_ITEMS) rows.push(ui.row({ key: `more-${g.id}`, pl: 22 }, [text(I18n.T("more", { n: g.items.length - MAX_ITEMS }), { size: 12, color: "text-faint" })]))
    return [head, ...rows]
  }

  const gap = (h: number) => ui.box({ h, w: "full" })
  const ago = (ms: number) => {
    const minutes = Math.round((Date.now() - ms) / 60_000)
    if (minutes < 60) return I18n.RelativeTime(-Math.max(1, minutes), "minute")
    if (minutes < 1440) return I18n.RelativeTime(-Math.round(minutes / 60), "hour")
    return I18n.RelativeTime(-Math.round(minutes / 1440), "day")
  }

  const compactButton = (session: Session, id: string) =>
    ui.button({
      key: id,
      text: I18n.T("compact"),
      size: "small",
      disabled: session.busy || !Server.CanWrite(),
      onPress: () => {
        Popover.Close()
        Commands.Run("session.compact")
      },
    })

  const footnote = (entry: Entry, panel: Panel) => (entry.compactedAt ? I18n.T("compacted", { when: ago(entry.compactedAt) }) : I18n.T(panel.exact ? "exact" : "estimated"))

  function body(session: Session, entry: Entry | undefined) {
    const panel = entry?.panel
    if (!panel) return [text(entry?.error ?? I18n.T("loading"), { color: "text-muted", wrap: true })]
    if (panel.limit <= 0) return [text(I18n.T("error.limit"), { color: "text-muted", wrap: true })]
    const { options, selected } = thresholds(panel.limit, panel.trigger)
    return [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        text(I18n.T("used", { pct: I18n.Number(Math.round((panel.used / panel.limit) * 100)) }), { size: 14 }),
        text(`${k(panel.used)} / ${k(panel.limit)}`, { color: "text-muted", tabular: true }),
      ]),
      gap(8),
      bar(panel),
      gap(8),
      ui.row({ w: "full", h: 30, gap: 8, align: "center", justify: "between" }, [
        text(I18n.T("threshold"), { weight: "medium" }),
        ui.select({
          key: "context-panel-threshold",
          w: 136,
          label: I18n.T("threshold"),
          value: selected,
          disabled: saving || !Server.CanWrite(),
          options: options.map((o) => ({ value: o.value, label: o.value === DEFAULT ? I18n.T("threshold.default", { tokens: k(o.tokens) }) : k(o.tokens) })),
          onChange: (ev) => {
            const option = ev.value === selected ? undefined : options.find((o) => o.value === ev.value)
            if (option) void choose(session, option)
          },
        }),
      ]),
      text(I18n.T("threshold.help"), { size: 12, lineHeight: 16, color: "text-muted", wrap: true }),
      gap(8),
      ...panel.rows.filter((r) => r.tokens > 0 && r.id !== "buffer" && r.id !== "free").map((r) => line(r, panel.limit)),
      gap(8),
      ...panel.rows.filter((r) => r.id === "buffer" || r.id === "free").map((r) => line(r, panel.limit)),
      ...(panel.deferred.some((r) => r.tokens > 0) ? [gap(6), ...panel.deferred.filter((r) => r.tokens > 0).map((r) => line(r, panel.limit, false))] : []),
      gap(6),
      ...panel.groups.flatMap(group),
      gap(8),
      ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
        text(footnote(entry, panel), { size: 12, color: "text-muted", truncate: true, shrink: true, minW: 0 }),
        compactButton(session, "context-panel-compact"),
      ]),
      ...(entry.error ? [gap(4), text(entry.error, { size: 12, color: "status-danger", wrap: true })] : []),
    ]
  }

  ctx.AddPopover({
    id: POPOVER,
    title: I18n.T("title"),
    width: WIDTH,
    render: () => {
      const session = Sessions.Routed()
      if (!session) return null
      return ui.col({ key: "context-panel", w: WIDTH, maxH: 640, scrollY: true, pad: 16, radius: 12, fill: "surface-1", shadow: "floating", role: "region", label: I18n.T("title") }, [
        ui.row({ w: "full", h: 24, align: "center", justify: "between" }, [
          text(I18n.T("title"), { size: 14 }),
          ui.button({ key: "context-panel-open", text: I18n.T("details"), help: I18n.T("open"), helpSide: "top", size: "small", variant: "ghost", onPress: openTab }),
        ]),
        gap(8),
        ...body(session, entries.get(key(session))),
      ])
    },
  })

  function openTab() {
    Popover.Close()
    Layout.OpenPanel(TAB)
  }

  const card = (id: string, children: UiNode[]) => ui.col({ key: `card-${id}`, w: "full", pad: 16, radius: 10, fill: "surface-1", border: "border-weak" }, children)
  const heading = (value: string) => text(value, { size: 14, weight: "medium" })

  /** Label over value, as many per line as fit. */
  function cells(id: string, width: number, items: [label: string, value: string][]) {
    const perLine = Math.max(2, Math.min(items.length, Math.floor((width + 12) / 142)))
    const w = Math.floor((width - 12 * (perLine - 1)) / perLine)
    const lines: UiNode[] = []
    for (let i = 0; i < items.length; i += perLine)
      lines.push(
        ui.row({ key: `${id}-${i}`, w: "full", gap: 12 }, items.slice(i, i + perLine).map(([label, value]) =>
          ui.col({ w, minW: 0, gap: 2 }, [text(label, { size: 12, color: "text-muted", truncate: true }), text(value, { size: 14, weight: "medium", tabular: true, wrap: true })]),
        )),
      )
    return ui.col({ key: id, w: "full", gap: 12 }, lines)
  }

  function modelCard(session: Session, entry: Entry, panel: Panel, width: number) {
    const model = entry.model ?? { providerID: session.providerId ?? "", id: session.modelId ?? "" }
    const known = Models.Get(model.providerID, model.id)
    const info = infos.get(modelKey(session, model))
    const provider = known.providerName ?? model.providerID
    const output = info?.output ?? known.outputLimit
    const items: [string, string][] = [[I18n.T("model.window"), k(panel.limit)]]
    if (output) items.push([I18n.T("model.output"), k(output)])
    if (info?.input.length) items.push([I18n.T("model.input"), info.input.map((x) => (["text", "image", "audio", "video", "pdf"].includes(x) ? I18n.T(`input.${x}`) : x)).join(", ")])
    if (info?.efforts.length) items.push([I18n.T("model.effort"), info.efforts.join(", ")])
    return card("model", [
      ui.row({ w: "full", gap: 8, align: "start", justify: "between" }, [
        ui.col({ grow: 1, minW: 0, shrink: true, gap: 2 }, [
          text(known.modelName ?? (model.id || I18n.T("model.unknown")), { size: 15, lineHeight: 20, weight: "medium", truncate: true }),
          text(panel.local ? I18n.T("model.local", { name: provider }) : provider, { size: 12, color: "text-muted", truncate: true }),
        ]),
        ui.button({ key: "context-panel-refresh", icon: "refresh", label: I18n.T("refresh"), help: I18n.T("refresh"), size: "small", variant: "ghost", disabled: entry.loading, onPress: () => void refresh(session) }),
      ]),
      gap(14),
      cells("model-cells", width, items),
    ])
  }

  function thresholdCard(session: Session, entry: Entry, panel: Panel, width: number) {
    const off = panel.trigger >= panel.limit
    const percent = draft ?? Math.round((panel.trigger / panel.limit) * 100)
    const tokens = draft === undefined ? panel.trigger : fromPercent(draft, panel.limit).tokens
    const locked = off || !Server.CanWrite()
    const under = tokens <= panel.used
    const standard = defaultTrigger(panel.limit)
    return card("threshold", [
      ui.row({ w: "full", align: "center", justify: "between" }, [
        text(I18n.T("used", { pct: I18n.Number(Math.round((panel.used / panel.limit) * 100)) }), { size: 20, lineHeight: 26, weight: "medium" }),
        text(`${k(panel.used)} / ${k(panel.limit)}`, { color: "text-muted", tabular: true }),
      ]),
      gap(12),
      bar(panel, width, 8, true),
      gap(6),
      ui.slider({
        key: "context-panel-slider", w: "full", help: I18n.T("slider"), min: 0, max: 100, step: 1, value: percent, disabled: locked,
        onChange: (ev) => {
          if (ev.numberValue === undefined) return
          const next = fromPercent(ev.numberValue, panel.limit)
          draft = next.percent
          if (ev.committed) void choose(session, next)
          changed.Fire()
        },
      }),
      gap(6),
      ui.row({ w: "full", minH: 28, gap: 8, align: "center", justify: "between" }, [
        text(off ? I18n.T("slider.off") : I18n.T("slider.value", { tokens: k(tokens), pct: I18n.Number(percent) }), { weight: "medium", wrap: true, shrink: true, minW: 0 }),
        ui.button({ key: "context-panel-reset", text: I18n.T("slider.reset"), size: "small", variant: "ghost", disabled: locked || Math.abs(panel.trigger - standard) <= 1, onPress: () => void choose(session, { tokens: standard, buffer: null }) }),
      ]),
      ui.row({ w: "full", minH: 28, gap: 8, align: "center", justify: "between" }, [
        text(off ? "" : under ? I18n.T("slider.now") : I18n.T("slider.left", { tokens: k(tokens - panel.used) }), { color: under && !off ? "status-warning" : "text-muted", wrap: true, shrink: true, minW: 0 }),
        compactButton(session, "context-panel-tab-compact"),
      ]),
      gap(4),
      text(I18n.T("slider.scope"), { size: 12, lineHeight: 16, color: "text-faint", wrap: true }),
    ])
  }

  function splitCard(entry: Entry, panel: Panel) {
    return card("split", [
      heading(I18n.T("section.split")),
      gap(8),
      ...panel.rows.filter((r) => r.tokens > 0).map((r) => line(r, panel.limit)),
      ...panel.deferred.filter((r) => r.tokens > 0).map((r) => line(r, panel.limit, false)),
      gap(6),
      ...panel.groups.flatMap(group),
      gap(8),
      text(I18n.T(panel.exact ? "exact" : "estimated"), { size: 12, color: "text-muted" }),
    ])
  }

  function sessionCard(session: Session, entry: Entry, width: number) {
    const all = totals.get(key(session))?.all ?? emptyStats()
    const share = cacheShare(entry.cache)
    const tools = topTools(all, 8)
    return card("session", [
      heading(I18n.T("section.session")),
      gap(12),
      cells("session-cells", width, [
        [I18n.T("stat.span"), session.created && session.updated ? duration(session.updated - session.created) : "—"],
        [I18n.T("stat.prompts"), I18n.Number(all.prompts)],
        [I18n.T("stat.replies"), I18n.Number(all.replies)],
        [I18n.T("stat.tools"), I18n.Number(toolCalls(all))],
        [I18n.T("stat.compactions"), I18n.Number(all.compactions)],
        [I18n.T("stat.cache"), share === undefined ? "—" : I18n.T("percent", { n: I18n.Number(share) })],
        [I18n.T("stat.cost"), `${I18n.Number(session.cost, { maxFraction: session.cost < 1 ? 4 : 2 })} $`],
      ]),
      ...(tools.length ? [gap(12), text(tools.map(([name, n]) => `${name} ${I18n.Number(n)}`).join("   "), { size: 12, color: "text-muted", wrap: true })] : []),
      ...(entry.compactedAt ? [gap(8), text(I18n.T("compacted", { when: ago(entry.compactedAt) }), { size: 12, color: "text-muted" })] : []),
    ])
  }

  /** "850 ms", "4,1 s", "3 min 05 s", "1 h 18 min". */
  function duration(ms: number) {
    if (ms < 1000) return `${I18n.Number(Math.round(ms))} ms`
    const seconds = Math.round(ms / 1000)
    if (ms < 59_950) return `${I18n.Number(ms / 1000, { maxFraction: 1 })} s`
    const two = (n: number) => String(n).padStart(2, "0")
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${two(seconds % 60)} s`
    const minutes = Math.round(seconds / 60)
    return `${I18n.Number(Math.floor(minutes / 60))} h ${two(minutes % 60)} min`
  }

  const rate = (n: number | undefined) => (n === undefined ? "—" : I18n.T("perf.rate", { n: I18n.Number(n, { maxFraction: n < 10 ? 1 : 0 }) }))

  function perfCard(session: Session, entry: Entry, panel: Panel, width: number) {
    const all = totals.get(key(session))?.all ?? emptyStats()
    const model = entry.model ?? { providerID: session.providerId ?? "", id: session.modelId ?? "" }
    const speed = all.speeds[`${model.providerID}/${model.id}`]
    const parts = [
      { id: "wait", ms: waitTime(all), color: COLORS.messages },
      { id: "write", ms: writeTime(all), color: COLORS.systemTools },
      { id: "tools", ms: all.toolMs, color: COLORS.mcpTools },
    ]
    const active = parts.reduce((a, p) => a + p.ms, 0)
    if (active <= 0) return card("perf", [heading(I18n.T("section.perf")), gap(8), text(I18n.T("perf.none"), { color: "text-muted", wrap: true })])
    const recent = speed?.recent ?? []
    const top = Math.max(1, ...recent)
    const step = Math.min(18, Math.floor(width / Math.max(1, recent.length)))
    const items: [string, string][] = [
      [I18n.T("perf.active"), duration(active)],
      [I18n.T("perf.speed"), rate(speed && perSecond(speed.written, speed.writeMs))],
      [I18n.T("perf.last"), rate(recent.at(-1))],
      [I18n.T("perf.first"), speed ? duration(speed.waitMs / speed.steps) : "—"],
    ]
    // A remote wait is mostly network and queueing, so reading speed only means something here.
    if (panel.local) items.push([I18n.T("perf.reading"), rate(speed && perSecond(speed.read, speed.waitMs))])
    items.push([I18n.T("perf.input"), k(all.tokens.input)], [I18n.T("perf.cached"), k(all.tokens.cached)], [I18n.T("perf.output"), k(all.tokens.output)])
    return card("perf", [
      heading(I18n.T("section.perf")),
      gap(12),
      cells("perf-cells", width, items),
      gap(16),
      text(I18n.T("perf.where"), { size: 12, color: "text-muted" }),
      gap(6),
      ui.row({ w: "full", h: 8, radius: 4, clip: 4, gap: 1, fill: "surface-3", role: "img", label: parts.map((p) => `${I18n.T(`perf.${p.id}`)} ${duration(p.ms)}`).join(", ") },
        parts.filter((p) => p.ms > 0).map((p) => ui.box({ key: `perf-bar-${p.id}`, w: Math.max(2, (p.ms / active) * width - 1), h: 8, shrink: true, fill: p.color }))),
      gap(6),
      ...parts.filter((p) => p.ms > 0).map((p) =>
        ui.row({ key: `perf-${p.id}`, w: "full", h: 24, gap: 12, align: "center" }, [
          ui.box({ w: 10, h: 10, radius: 2.5, shrink: false, fill: p.color }),
          ui.row({ grow: 1, minW: 0, shrink: true }, [text(I18n.T(`perf.${p.id}`), { truncate: true, minW: 0, shrink: true })]),
          figure(duration(p.ms), 90, "text-muted"),
          figure(pct(p.ms, active), 52),
        ]),
      ),
      ...(recent.length > 1
        ? [
            gap(12),
            ui.row({ w: "full", justify: "between", gap: 8 }, [
              text(I18n.T("perf.recent", { n: I18n.Number(recent.length) }), { size: 12, color: "text-muted", truncate: true, shrink: true, minW: 0 }),
              text(I18n.T("perf.range", { min: rate(Math.min(...recent)), max: rate(top) }), { size: 12, color: "text-muted", noWrap: true }),
            ]),
            gap(6),
            ui.row({ w: "full", h: 48, align: "end", role: "img", label: I18n.T("perf.range", { min: rate(Math.min(...recent)), max: rate(top) }) },
              recent.map((r, i) => ui.box({ key: `perf-r-${i}`, w: step - 2, mr: 2, h: Math.max(2, (r / top) * 48), radius: 2, shrink: false, fill: COLORS.systemTools, help: rate(r) }))),
          ]
        : []),
      gap(8),
      text(I18n.T("perf.note"), { size: 12, lineHeight: 16, color: "text-faint", wrap: true }),
    ])
  }

  async function refresh(session: Session) {
    await Promise.all([load(session, true), loadTotals(session, true)])
  }

  /** Reads what the tab lacks for this state of the session; a failed read waits for the next change or Refresh. */
  function keepFresh(session: Session) {
    const entry = entries.get(key(session))
    const all = totals.get(key(session))
    // During a reply, one read is enough: everything is read again once it ends.
    if (session.busy ? !entry : entry?.version !== versionOf(session) && !entry?.loading) void load(session)
    if (session.busy ? !all : all?.version !== versionOf(session)) void loadTotals(session)
    if (entry?.model) void loadInfo(session, entry.model)
  }

  ctx.AddPanel({
    id: TAB,
    title: I18n.T("tab"),
    description: I18n.T("panel.command"),
    icon: "status",
    order: 90,
    mobile: { title: I18n.T("tab"), order: 90, kind: "menu", icon: "status" },
    render: (_view, props) => {
      const session = Sessions.Get(props.sessionId)
      if (!session) return ui.col({ pad: 16 }, [text(I18n.T("empty"), { color: "text-muted" })])
      if (props.active) task.defer(keepFresh, session)
      const entry = entries.get(key(session))
      const panel = entry?.panel
      const outer = Math.min(720, Math.max(240, props.width - 32))
      const inner = outer - 34
      const content =
        !entry || !panel || panel.limit <= 0
          ? [text(entry?.error ?? I18n.T(panel ? "error.limit" : "loading"), { color: "text-muted", wrap: true })]
          : [
              modelCard(session, entry, panel, inner),
              thresholdCard(session, entry, panel, inner),
              perfCard(session, entry, panel, inner),
              splitCard(entry, panel),
              sessionCard(session, entry, inner),
              ...(entry.error ? [text(entry.error, { size: 12, color: "status-danger", wrap: true })] : []),
            ]
      return ui.col({ key: "context-panel-tab", w: "full", h: "full", scrollY: true, pad: 16, align: "center", role: "region", label: I18n.T("title") }, [ui.col({ w: outer, gap: 12, shrink: false }, content)])
    },
  })

  function toggle() {
    const session = Sessions.Routed()
    if (!session) return
    if (!Popover.IsOpen(POPOVER)) void load(session)
    Popover.Toggle({ id: POPOVER, anchorKey: TRIGGER, triggerKey: TRIGGER, side: "top", align: "end", gap: 8 })
  }

  ctx.AddSlot({
    id: "trigger",
    at: "composer.toolbar",
    order: 100,
    render: (view, props) => {
      const session = props.sessionId ? Sessions.Get(props.sessionId, props.server) : null
      if (!session) return null
      const usage = session.usage
      const limit = Models.Get(session.usageProviderId ?? session.providerId ?? "", session.usageModelId ?? session.modelId ?? "").contextLimit ?? 0
      const used = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0
      const percent = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0
      const label = I18n.T("used", { pct: percent })
      return view.Memo("context-panel-trigger", `${percent}:${props.compact}:${I18n.Locale().id}:${Theme.Current().id}:${Theme.Current().scheme}`, () =>
        // The host gives a slot's root its own key, so the anchor has to sit one level down.
        ui.box({}, [ui.row({ key: TRIGGER, h: 28, px: 6, gap: 6, align: "center", radius: 6, hover: "surface-hover", role: "button", focusable: true, label: `${I18n.T("title")}, ${label}`, help: label, helpSide: "top", onPress: toggle }, [
          ui.progressCircle({ appearance: "indicator", size: 16, strokeWidth: 2, percentage: percent }),
          ...(props.compact ? [] : [text(`${percent} %`, { size: 12, color: "text-muted", tabular: true })]),
        ])]),
      )
    },
  })

  ctx.AddCommand({ id: "toggle", title: I18n.T("command"), requiresSession: true, slash: { name: I18n.T("slash.toggle") }, run: toggle })

  ctx.AddCommand({ id: "open-tab", title: I18n.T("panel.command"), requiresSession: true, slash: { name: I18n.T("slash.tab") }, run: openTab })

  Sessions.Changed.Connect((session) => {
    if (!session.busy && Popover.IsOpen(POPOVER) && Sessions.Routed()?.id === session.id) void load(session)
  })
})
