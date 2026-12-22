// Pure computation: turns OpenCode's raw context usage into the panel's categories.

export interface Part { label: string; source: string; tokens: number; text?: string }
export interface Usage {
  estimatedTotal: number
  window: { measured: number; limit: number; compactionTrigger?: number; reserve?: number }
  prompt: { system: Part[]; tools: Part[] }
  buckets: { id: string; tokens: number }[]
}
export interface Tool { id: string; name: string; description?: string; input?: unknown; options?: { namespace?: string; codemode?: boolean } }
export interface Skill { name: string; description?: string }
export interface Row { id: string; tokens: number }
export interface Item { label: string; tokens: number }
export interface Group { id: string; tokens: number; count: number; items: Item[] }
export interface Panel {
  exact: boolean
  used: number
  limit: number
  trigger: number
  rows: Row[]
  deferred: Row[]
  groups: Group[]
}
/** Counts each text, in order, or undefined when no exact tokenizer answers. */
export type Counter = (texts: string[]) => Promise<number[] | undefined>

export const ROWS = ["messages", "mcpTools", "systemTools", "systemPrompt", "agents", "skills", "mcpInstructions"] as const
type RowID = (typeof ROWS)[number]
type Piece = { row: RowID; label: string; text: string; est: number }

const MESSAGE_BUCKETS = ["chat", "reasoning", "files", "shell", "agents", "codemode", "media", "compaction", "notices"]
const SOURCE_ROW: Record<string, RowID> = {
  "core/mcp-guidance": "mcpInstructions",
  "core/skill-guidance": "skills",
  "core/instructions": "agents",
  "core/cwd-instructions": "agents",
}
const estimate = (text: string, perToken = 3.5) => Math.round(text.length / perToken)
const sum = (xs: readonly { tokens: number }[]) => xs.reduce((s, x) => s + x.tokens, 0)
const slug = (s: string) => s.replace(/[^a-zA-Z0-9]/g, "_").toLowerCase()

/** Rounds shares so they still add up to `total` (largest remainder). */
export function apportion(weights: readonly number[], total: number): number[] {
  const all = weights.reduce((a, b) => a + b, 0)
  if (all <= 0 || total <= 0) return weights.map(() => 0)
  const raw = weights.map((w) => (w * total) / all)
  const out = raw.map(Math.floor)
  let left = total - out.reduce((a, b) => a + b, 0)
  for (const i of raw.map((_, i) => i).sort((a, b) => raw[b]! % 1 - raw[a]! % 1)) if (left-- > 0) out[i]!++
  return out
}

/** Splits the Code Mode catalog into the lines of each MCP server and everything else. */
export function splitCatalog(text: string, servers: ReadonlySet<string>) {
  const mcp = new Map<string, string>()
  const rest: string[] = []
  let current: string | undefined
  for (const line of text.split("\n")) {
    // Top-level entries start with "- name"; what follows is indented under them.
    const head = /^- ([^\s(]+)/.exec(line)
    if (head) {
      const name = slug(head[1]!.replace(/^tools\./, "").split(/[.[]/)[0]!)
      current = servers.has(name) ? name : undefined
    } else if (!line.startsWith(" ")) current = undefined
    if (current) mcp.set(current, (mcp.get(current) ?? "") + line + "\n")
    else rest.push(line)
  }
  return { mcp, rest: rest.join("\n") }
}

export async function buildPanel(usage: Usage, tools: Tool[], serverNames: string[], skills: Skill[], count: Counter): Promise<Panel> {
  const servers = new Set(serverNames.map(slug))
  const serverOf = (id: string, namespace?: string) =>
    namespace !== undefined && servers.has(slug(namespace))
      ? namespace
      : [...servers].filter((s) => slug(id).startsWith(`${s}_`)).sort((a, b) => b.length - a.length)[0]

  const pieces: Piece[] = []
  let catalog = ""
  for (const p of usage.prompt.system) {
    const text = p.text ?? ""
    if (p.source === "core/codemode") {
      catalog = text
      const split = splitCatalog(text, servers)
      for (const [server, t] of split.mcp) pieces.push({ row: "mcpTools", label: server, text: t, est: estimate(t) })
      pieces.push({ row: "systemTools", label: "Code Mode", text: split.rest, est: text ? estimate(split.rest) : p.tokens })
    } else pieces.push({ row: SOURCE_ROW[p.source] ?? "systemPrompt", label: p.label, text, est: p.tokens })
  }
  for (const t of usage.prompt.tools) {
    const known = tools.find((x) => x.id === t.label)
    pieces.push({ row: serverOf(t.label, known?.options?.namespace) ? "mcpTools" : "systemTools", label: t.label, text: t.text ?? "", est: t.tokens })
  }

  // Code Mode tools the model must search for: their definitions are not in the context.
  const shown = (t: Tool) => catalog.includes(`.${t.name}(`) || catalog.includes(`["${t.name}"](`)
  const hidden = tools
    .filter((t) => t.options?.codemode && !shown(t))
    .map((t) => ({ tool: t, server: serverOf(t.id, t.options?.namespace), text: JSON.stringify({ name: t.id, description: t.description, inputSchema: t.input }) }))
  const skillTexts = skills.map((s) => `${s.name}: ${s.description ?? ""}`)

  const complete = pieces.every((p) => p.text !== "" || p.est === 0)
  const counted = complete ? await count([...pieces.map((p) => p.text), ...hidden.map((h) => h.text), ...skillTexts]) : undefined
  const exact = counted !== undefined
  const fixed = pieces.map((p, i) => counted?.[i] ?? p.est)
  const hiddenTokens = hidden.map((h, i) => counted?.[pieces.length + i] ?? estimate(h.text))
  const skillTokens = skillTexts.map((t, i) => counted?.[pieces.length + hidden.length + i] ?? estimate(t, 4))

  const fixedTotal = fixed.reduce((a, b) => a + b, 0)
  const estimatedMessages = Math.max(0, usage.estimatedTotal - usage.prompt.system.reduce((s, p) => s + p.tokens, 0) - sum(usage.prompt.tools))
  const measured = usage.window.measured
  // The model's own count is the truth. With exact fixed parts, messages are what remains; otherwise everything scales.
  const direct = exact && measured >= fixedTotal
  const messages = direct ? measured - fixedTotal : estimatedMessages
  const used = measured > 0 ? measured : fixedTotal + messages
  const scaled = direct ? [messages, ...fixed] : apportion([messages, ...fixed], used)

  const rows = ROWS.map((id): Row => ({
    id,
    tokens: id === "messages" ? scaled[0]! : pieces.reduce((s, p, i) => (p.row === id ? s + scaled[i + 1]! : s), 0),
  }))
  const limit = usage.window.limit
  const trigger = usage.window.compactionTrigger ?? limit
  const buffer = Math.max(0, Math.min(limit - trigger, limit - used))
  rows.push({ id: "buffer", tokens: buffer }, { id: "free", tokens: Math.max(0, limit - used - buffer) })

  const byTokens = (items: Item[]) => items.filter((i) => i.tokens > 0).sort((a, b) => b.tokens - a.tokens)
  const group = (id: string, items: Item[], n = items.length): Group => ({ id, tokens: sum(items), count: n, items: byTokens(items) })
  const buckets = usage.buckets.filter((b) => MESSAGE_BUCKETS.includes(b.id))
  const shares = apportion(buckets.map((b) => b.tokens), rows[0]!.tokens)
  const split = (mcp: boolean) => hidden.flatMap((h, i) => ((h.server !== undefined) === mcp ? [{ label: h.tool.id, tokens: hiddenTokens[i]! }] : []))
  const mcpHidden = group("mcpDeferred", split(true))
  const systemHidden = group("systemDeferred", split(false))
  const mcpLoaded = pieces.flatMap((p, i) => (p.row === "mcpTools" ? [{ label: p.label, tokens: scaled[i + 1]! }] : []))
  return {
    exact,
    used,
    limit,
    trigger,
    rows,
    deferred: [mcpHidden, systemHidden].map(({ id, tokens }) => ({ id, tokens })),
    groups: [
      group("messageDetail", buckets.map((b, i) => ({ label: b.id, tokens: shares[i]! }))),
      group("mcpTools", mcpLoaded),
      group("skills", skills.map((s, i) => ({ label: s.name, tokens: skillTokens[i]! }))),
      mcpHidden,
    ].filter((g) => g.count > 0),
  }
}
