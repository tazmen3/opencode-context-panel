import type { Counter } from "./model.ts"

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]", "host.docker.internal"])

/** llama.cpp's /tokenize for a provider served on this machine. Prompt text never goes to another host. */
export function tokenizeUrl(baseURL: unknown): string | undefined {
  if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return undefined
  const url = new URL(baseURL)
  return url.protocol.startsWith("http") && LOCAL.has(url.hostname) ? `${url.origin}/tokenize` : undefined
}

export function createCounter(cache = new Map<string, number>(), request: typeof fetch = fetch) {
  const down = new Map<string, number>()
  return (url: string | undefined, model: string): Counter => async (texts) => {
    if (!url || (down.get(url) ?? 0) > Date.now()) return undefined
    const key = (text: string) => `${url}\0${model}\0${text}`
    if (cache.size > 5000) cache.clear()
    const todo = [...new Set(texts)].filter((t) => t !== "" && !cache.has(key(t)))
    try {
      for (let i = 0; i < todo.length; i += 8)
        await Promise.all(todo.slice(i, i + 8).map(async (content) => {
          const res = await request(url, { method: "POST", redirect: "error", headers: { "content-type": "application/json" }, body: JSON.stringify({ content }), signal: AbortSignal.timeout(3000) })
          const body = res.ok ? ((await res.json()) as { tokens?: unknown }) : undefined
          if (!Array.isArray(body?.tokens)) throw new Error("no tokenizer")
          cache.set(key(content), body.tokens.length)
        }))
      return texts.map((t) => (t === "" ? 0 : cache.get(key(t))!))
    } catch {
      down.set(url, Date.now() + 30_000) // Ollama, LM Studio, or a stopped server: estimate for a while.
      return undefined
    }
  }
}
