import assert from "node:assert/strict"
import { chmod, lstat, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { parse } from "jsonc-parser"
import { editBuffer, setBuffer } from "../src/config.ts"
import { addProvider } from "../src/provider.ts"
import { apportion, buildPanel, splitCatalog, type Tool, type Usage } from "../src/model.ts"
import { createCounter, tokenizeUrl } from "../src/tokenizer.ts"
import { cacheShare, covered, emptyStats, perSecond, tally, toolCalls, topTools } from "../gui/stats.ts"
import { DEFAULT, bufferFor, defaultTrigger, fromPercent, thresholds } from "../gui/thresholds.ts"

const catalog = "# Code Mode\n\n- tools.clock() // time\n## Namespaces\n- forge // tickets\n  - tools.forge.pinned({\n    a: string,\n  }) // pinned\n- opencode // built in\n  - tools.opencode.move()"
const usage = (measured: number): Usage => ({
  estimatedTotal: 1000,
  window: { measured, limit: 10_000, compactionTrigger: 8500, reserve: 1500 },
  prompt: {
    system: [
      { label: "base", source: "core/system", tokens: 100, text: "b".repeat(400) },
      { label: "codemode", source: "core/codemode", tokens: 60, text: catalog },
      { label: "guide", source: "core/mcp-guidance", tokens: 20, text: "g".repeat(80) },
      { label: "skills", source: "core/skill-guidance", tokens: 40, text: "s".repeat(160) },
    ],
    tools: [{ label: "read", source: "tool/read", tokens: 80, text: "r".repeat(280) }, { label: "forge_direct", source: "tool/forge_direct", tokens: 50, text: "f".repeat(175) }],
  },
  buckets: [{ id: "chat", tokens: 400 }, { id: "files", tokens: 250 }, { id: "baseline", tokens: 100 }],
})
const tools: Tool[] = [
  { id: "forge_pinned", name: "pinned", options: { namespace: "forge", codemode: true } },
  { id: "forge_hidden", name: "hidden", description: "x".repeat(300), options: { namespace: "forge", codemode: true } },
  { id: "read", name: "read" },
]
const none = async () => undefined
const total = (p: Awaited<ReturnType<typeof buildPanel>>) => p.rows.reduce((s, r) => s + r.tokens, 0)
const row = (p: Awaited<ReturnType<typeof buildPanel>>, id: string) => p.rows.find((r) => r.id === id)!.tokens

test("rows always add up to the window", async () => {
  for (const measured of [0, 1, 777, 1234, 8499, 9000, 9999, 10_000])
    for (const count of [none, async (t: string[]) => t.map((x) => Math.ceil(x.length / 5))])
      assert.equal(total(await buildPanel(usage(measured), tools, ["forge"], [], count)), 10_000, `measured ${measured}`)
})
test("exact counts leave the rest to messages", async () => {
  const p = await buildPanel(usage(2000), tools, ["forge"], [], async (t) => t.map(() => 10))
  assert.equal(p.exact, true)
  assert.equal(row(p, "messages"), 2000 - 7 * 10)
  assert.equal(row(p, "mcpTools"), 20)
  assert.equal(p.used, 2000)
})
test("used context eats the buffer, never below zero", async () => {
  const p = await buildPanel(usage(9000), tools, ["forge"], [], none)
  assert.equal(row(p, "buffer"), 1000)
  assert.equal(row(p, "free"), 0)
})
test("only MCP tools absent from the catalog are deferred", async () => {
  const p = await buildPanel(usage(1000), tools, ["forge"], [], none)
  assert.deepEqual(p.groups.find((g) => g.id === "mcpDeferred")?.items.map((i) => i.label), ["forge_hidden"])
})
test("catalog split keeps built-in namespaces out of MCP", () => {
  const s = splitCatalog(catalog, new Set(["forge"]))
  assert.match(s.mcp.get("forge")!, /pinned[\s\S]*a: string/)
  assert.match(s.rest, /opencode\.move/)
  assert.doesNotMatch(s.rest, /forge/)
})
test("apportion keeps the total", () => {
  assert.deepEqual(apportion([1, 1, 1], 10).reduce((a, b) => a + b), 10)
  assert.deepEqual(apportion([0, 0], 10), [0, 0])
})
test("prompt text only goes to this machine", async () => {
  assert.equal(tokenizeUrl("http://127.0.0.1:8081/v1"), "http://127.0.0.1:8081/tokenize")
  for (const url of ["https://nano-gpt.com/api/v1", "http://127.0.0.1.evil.test/v1", "file:///x", undefined]) assert.equal(tokenizeUrl(url), undefined)
  let calls = 0
  const count = createCounter(new Map(), (async () => { calls++; return new Response("no", { status: 404 }) }) as typeof fetch)("http://127.0.0.1:1/tokenize", "m")
  assert.equal(await count(["a"]), undefined)
  assert.equal(await count(["a"]), undefined)
  assert.equal(calls, 1)
})
test("editing the threshold preserves comments and settings", () => {
  const text = '{\n  // garde-moi\n  "model": "a/b",\n  "compaction": { "auto": true, },\n}\n'
  const next = editBuffer(text, "24%")
  assert.match(next, /garde-moi/)
  assert.match(next, /"buffer": "24%"/)
  assert.match(next, /"auto": true/)
  assert.doesNotMatch(editBuffer(next, null), /buffer/)
  assert.throws(() => editBuffer("{ oops", "24%"))
  assert.throws(() => editBuffer("{}", "100%"))
})
test("saving keeps symlinks and permissions, and edits the file that sets it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ctxpanel-"))
  await writeFile(join(dir, "real.json"), '{ "compaction": { "buffer": "10%" } }')
  await chmod(join(dir, "real.json"), 0o600)
  await symlink(join(dir, "real.json"), join(dir, "opencode.json"))
  await writeFile(join(dir, "opencode.jsonc"), "{}")
  await setBuffer("50%", dir)
  assert.match(await readFile(join(dir, "real.json"), "utf8"), /50%/)
  assert.equal(await readFile(join(dir, "opencode.jsonc"), "utf8"), "{}")
  assert.ok((await lstat(join(dir, "opencode.json"))).isSymbolicLink())
  assert.equal((await stat(join(dir, "real.json"))).mode & 0o777, 0o600)
})
test("threshold choices round-trip through OpenCode's formula", () => {
  for (const limit of [32_768, 131_072, 262_144, 1_048_576])
    for (const o of thresholds(limit, defaultTrigger(limit)).options) {
      const trigger = o.buffer === null ? defaultTrigger(limit) : limit - Math.round((limit * parseFloat(o.buffer)) / 100)
      assert.equal(thresholds(limit, trigger).selected, o.value, `${limit} ${o.value}`)
      if (o.buffer) assert.match(o.buffer, /^([1-9]\d?(\.\d+)?)%$/)
    }
  assert.equal(defaultTrigger(262_144), 222_823)
  assert.equal(thresholds(262_144, 222_823).selected, DEFAULT)
  assert.equal(bufferFor(200_000, 262_144), "23.706%")
})
test("only the threshold changes in the file", () => {
  const text = '{\n  "a": { "b": [1, 2],\n     "c": 3 }, // note\n}\n'
  const next = editBuffer(text, "24%")
  assert.equal(next.replace(',\n  "compaction": {"buffer":"24%"}', ""), text)
  assert.deepEqual(parse(next, [], { allowTrailingComma: true }).compaction, { buffer: "24%" })
  assert.match(editBuffer("{}", "24%"), /^\{\n  "compaction": \{"buffer":"24%"\}\n\}$/)
  assert.match(editBuffer(next, "50%"), /"b": \[1, 2\],\n     "c": 3[\s\S]*50%/)
})
test("adding the Qwen4 provider keeps existing ones and runs once", () => {
  const first = addProvider('{\n  "providers": { "nano": { "name": "x" } }\n}')
  assert.deepEqual(Object.keys(parse(first).providers), ["nano", "qwen-local"])
  assert.equal(parse(first).providers["qwen-local"].models["qwen4-35b-q3"].limit.context, 262_144)
  assert.equal(addProvider(first), first)
  assert.ok(parse(addProvider("{}")).providers["qwen-local"])
})
test("an earlier install gets the 512k model without losing hand edits", () => {
  const old = '{ "providers": { "qwen-local": { "models": { "qwen4-35b-q3": { "name": "mine" } } } } }'
  const models = parse(addProvider(old)).providers["qwen-local"].models
  assert.equal(models["qwen4-35b-q3"].name, "mine")
  assert.equal(models["qwen4-35b-q3-512k"].limit.context, 524_288)
})
test("a 512k window offers matching thresholds", () => {
  const { options, selected } = thresholds(524_288, defaultTrigger(524_288))
  assert.deepEqual(options.map((o) => o.tokens), [128_000, 160_000, 200_000, 256_000, 300_000, 400_000, 445_645])
  assert.equal(selected, "default")
})
test("the slider stays in range and matches OpenCode's formula", () => {
  assert.deepEqual(fromPercent(60, 262_144), { percent: 60, tokens: 157_286, buffer: "40%" })
  assert.equal(fromPercent(0, 1000).percent, 10)
  assert.equal(fromPercent(100, 1000).buffer, "5%")
})
test("session totals can recount a page without counting it twice", () => {
  const page = [
    { type: "user" },
    { type: "assistant", content: [{ type: "tool", name: "read" }, { type: "tool", name: "read" }, { type: "tool", name: "edit" }] },
    { type: "assistant", content: [{ type: "text" }] },
    { type: "compaction" }, { type: "idle" },
  ]
  const base = emptyStats()
  const once = tally(base, page)
  assert.deepEqual(tally(base, page), once)
  assert.deepEqual([once.prompts, once.replies, once.compactions, toolCalls(once)], [1, 1, 1, 3])
  assert.deepEqual(topTools(once, 1), [["read", 2]])
  assert.equal(cacheShare({ input: 10, cacheRead: 90, cacheWrite: 0 }), 90)
  assert.equal(cacheShare(undefined), undefined)
})
test("performance: parallel tools count once, waiting for the user never", () => {
  assert.equal(covered([[0, 10], [5, 12], [20, 30], [21, 22]]), 22)
  const model = { providerID: "p", id: "m" }
  const tokens = { input: 1000, output: 80, reasoning: 20, cache: { read: 500, write: 0 } }
  const s = tally(emptyStats(), [
    { type: "assistant", model, tokens, time: { created: 1000, firstToken: 2000, streamed: 3000, completed: 9000 }, content: [
      { type: "tool", name: "shell", time: { ran: 2990, completed: 5000 } },
      { type: "tool", name: "read", time: { ran: 3000, completed: 4000 } },
      { type: "tool", name: "question", time: { ran: 3000, completed: 9000 } },
    ] },
    { type: "assistant", model, time: { created: 10_000, completed: 10_100 }, content: [] },
  ])
  const speed = s.speeds["p/m"]!
  assert.equal(s.toolMs, 2000)
  assert.deepEqual([speed.steps, speed.waitMs, speed.writeMs, speed.read, speed.written], [1, 1000, 1000, 1000, 100])
  assert.equal(perSecond(speed.written, speed.writeMs), 100)
  assert.deepEqual(s.tokens, { input: 1000, cached: 500, output: 100 })
  assert.equal(perSecond(5, 0), undefined)
})
