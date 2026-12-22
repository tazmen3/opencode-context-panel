import { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { setBuffer } from "./config.ts"
import { buildPanel, type Skill, type Tool, type Usage } from "./model.ts"
import { createCounter, tokenizeUrl } from "./tokenizer.ts"

const object = { type: "object", additionalProperties: true } as const
export const ContextPanel = Rpc.define({
  id: "context-panel",
  methods: {
    analyze: { input: { type: "object", properties: { usage: object }, required: ["usage"], additionalProperties: false }, output: object },
    setBuffer: {
      input: { type: "object", properties: { buffer: { type: ["string", "null"] } }, required: ["buffer"], additionalProperties: false },
      output: object,
      errors: { rejected: { type: "object", properties: {}, additionalProperties: true } },
    },
  },
  events: {},
})

// Client lists come back either bare or as { data }.
const listed = async <T>(read: () => Promise<unknown>): Promise<T[]> => {
  const value = await read().catch(() => [])
  const list = Array.isArray(value) ? value : (value as { data?: unknown })?.data
  return Array.isArray(list) ? (list as T[]) : []
}

export default Plugin.define({
  id: "context-panel",
  async setup(ctx) {
    const counter = createCounter()
    await ctx.rpc.register(ContextPanel, {
      analyze: async (input) => {
        const usage = (input as { usage: Usage & { window: { model?: { providerID: string; id: string } } } }).usage
        const model = usage.window.model
        const [tools, servers, skills, providers] = await Promise.all([
          listed<Tool>(() => ctx.tool.list()),
          listed<{ name: string }>(() => ctx.mcp.list()),
          listed<Skill>(() => ctx.skill.list()),
          listed<{ id: string; settings?: { baseURL?: unknown } }>(() => ctx.provider.list()),
        ])
        const url = tokenizeUrl(providers.find((p) => p.id === model?.providerID)?.settings?.baseURL)
        return { local: url !== undefined, ...(await buildPanel(usage, tools, servers.map((s) => s.name), skills, counter(url, model?.id ?? ""))) }
      },
      setBuffer: async (input, context) => {
        try {
          return { path: await setBuffer((input as { buffer: string | null }).buffer) }
        } catch (error) {
          return context.error("rejected", error instanceof Error ? error.message : String(error), {})
        }
      },
    })
  },
})
