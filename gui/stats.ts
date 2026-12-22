/** Speed of one model. Only steps whose first token was recorded count. */
export interface Speed { steps: number; waitMs: number; writeMs: number; read: number; written: number; recent: number[] }
export interface Stats {
  prompts: number
  replies: number
  tools: Record<string, number>
  compactions: number
  toolMs: number
  tokens: { input: number; cached: number; output: number }
  speeds: Record<string, Speed>
}
export interface StoredMessage {
  type?: string
  model?: { providerID?: string; id?: string }
  time?: { created?: number; firstToken?: number; streamed?: number; completed?: number }
  tokens?: { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
  content?: { type?: string; name?: string; time?: { ran?: number; completed?: number } }[]
}

const RECENT = 40
/** Shorter replies say little about speed. */
const MIN_TOKENS = 20
/** Tools whose running time is spent waiting for the user. */
const ASKS = new Set(["question"])

export const emptyStats = (): Stats => ({ prompts: 0, replies: 0, tools: {}, compactions: 0, toolMs: 0, tokens: { input: 0, cached: 0, output: 0 }, speeds: {} })

/** Time covered by at least one of the intervals: tools often run side by side. */
export function covered(intervals: readonly (readonly [number, number])[]): number {
  let total = 0
  let end = -Infinity
  for (const [from, to] of [...intervals].sort((a, b) => a[0] - b[0])) {
    if (to <= end) continue
    total += to - Math.max(from, end)
    end = to
  }
  return total
}

function timing(out: Stats, m: StoredMessage) {
  const { created, firstToken, streamed, completed } = m.time ?? {}
  const runs = (m.content ?? []).flatMap((p) => (p.type === "tool" && !ASKS.has(p.name ?? "") && p.time?.ran && p.time.completed ? [[Math.max(p.time.ran, streamed ?? 0), p.time.completed] as const] : []))
  out.toolMs += covered(runs.filter(([from, to]) => to > from))
  const t = m.tokens
  if (t) out.tokens = { input: out.tokens.input + t.input + t.cache.write, cached: out.tokens.cached + t.cache.read, output: out.tokens.output + t.output + t.reasoning }
  const end = streamed ?? completed
  if (!t || !created || !firstToken || !end || end < firstToken) return
  const id = `${m.model?.providerID}/${m.model?.id}`
  const old = out.speeds[id] ?? { steps: 0, waitMs: 0, writeMs: 0, read: 0, written: 0, recent: [] }
  const written = t.output + t.reasoning
  const rate = written >= MIN_TOKENS && end > firstToken ? [(written * 1000) / (end - firstToken)] : []
  out.speeds[id] = {
    steps: old.steps + 1,
    waitMs: old.waitMs + Math.max(0, firstToken - created),
    writeMs: old.writeMs + end - firstToken,
    read: old.read + t.input + t.cache.write,
    written: old.written + written,
    recent: [...old.recent, ...rate].slice(-RECENT),
  }
}

export const unfinished = (m: StoredMessage) => m.type === "assistant" && !m.time?.completed
export const waitTime = (s: Stats) => Object.values(s.speeds).reduce((a, x) => a + x.waitMs, 0)
export const writeTime = (s: Stats) => Object.values(s.speeds).reduce((a, x) => a + x.writeMs, 0)
export const perSecond = (tokens: number, ms: number): number | undefined => (ms > 0 && tokens > 0 ? (tokens * 1000) / ms : undefined)

/** Adds messages to the totals, returning new ones: a page that may still change can be counted again. */
export function tally(from: Stats, messages: readonly StoredMessage[]): Stats {
  const out: Stats = { ...from, tools: { ...from.tools }, speeds: { ...from.speeds } }
  for (const m of messages) {
    if (m.type === "user") out.prompts++
    else if (m.type === "compaction") out.compactions++
    else if (m.type === "assistant") {
      const content = m.content ?? []
      timing(out, m)
      if (content.some((p) => p.type === "text")) out.replies++
      for (const p of content) if (p.type === "tool" && p.name) out.tools[p.name] = (out.tools[p.name] ?? 0) + 1
    }
  }
  return out
}

export const toolCalls = (s: Stats) => Object.values(s.tools).reduce((a, b) => a + b, 0)
export const topTools = (s: Stats, n: number) => Object.entries(s.tools).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n)

/** Share of input tokens the provider read from its cache, or undefined before any request. */
export function cacheShare(cache?: { input: number; cacheRead: number; cacheWrite: number }): number | undefined {
  const all = cache ? cache.input + cache.cacheRead + cache.cacheWrite : 0
  return all > 0 ? Math.round((cache!.cacheRead / all) * 100) : undefined
}
