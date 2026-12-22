import { applyEdits, modify, parse, type ParseError } from "jsonc-parser"
import { addSetting } from "./config.ts"

const qwen4 = (k: number) => ({
  name: `Qwen4 35B Q3 (${k}k)`,
  // Qwen4's chat template rejects "medium", which OpenCode would otherwise send by default.
  capabilities: { tools: true, input: ["text", "image"], output: ["text"], reasoning: { supported: true, effort: ["low", "high", "xhigh"] } },
  limit: { context: k * 1024, output: 32_768 },
})

export const QWEN = {
  name: "Qwen local",
  package: "@opencode/ai/providers/openai-compatible",
  settings: { baseURL: "http://127.0.0.1:8081/v1", apiKey: "local" },
  models: {
    "qwen4-35b-q3": qwen4(256),
    "qwen4-35b-q3-512k": qwen4(512),
  },
}

export function addProvider(text: string): string {
  const errors: ParseError[] = []
  const root = parse(text, errors, { allowTrailingComma: true })
  if (errors.length > 0 || typeof root !== "object" || root === null || Array.isArray(root)) throw new Error("The configuration file is not valid JSON")
  const existing = root.providers?.["qwen-local"]
  if (existing) {
    // Only add missing models: whatever is already there may have been edited by hand.
    for (const [id, model] of Object.entries(QWEN.models)) {
      if (!existing.models?.[id]) text = applyEdits(text, modify(text, ["providers", "qwen-local", "models", id], model, {}))
    }
    return text
  }
  if (root.providers) return applyEdits(text, modify(text, ["providers", "qwen-local"], QWEN, {}))
  return addSetting(text, "providers", undefined, JSON.stringify({ "qwen-local": QWEN }, null, 2).replace(/\n/g, "\n  "))
}
