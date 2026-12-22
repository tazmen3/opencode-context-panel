import { existsSync } from "node:fs"
import { chmod, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { applyEdits, modify, parse, parseTree, type ParseError } from "jsonc-parser"

export const BUFFER = /^([1-9]\d?(\.\d+)?)%$/

export const globalDir = (env = process.env) => join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")

/** Sets or clears `compaction.buffer`, leaving comments, formatting and every other setting alone. */
export function editBuffer(text: string, buffer: string | null): string {
  if (buffer !== null && !BUFFER.test(buffer)) throw new Error(`Invalid buffer: ${buffer}`)
  const errors: ParseError[] = []
  const root = parse(text, errors, { allowTrailingComma: true })
  if (errors.length > 0 || typeof root !== "object" || root === null || Array.isArray(root)) throw new Error("The configuration file is not valid JSON")
  if (buffer === null && root.compaction?.buffer === undefined) return text
  // No formattingOptions: jsonc-parser would also reflow the neighbouring settings.
  if (root.compaction !== undefined) return applyEdits(text, modify(text, ["compaction", "buffer"], buffer ?? undefined, {}))
  return addSetting(text, "compaction", { buffer })
}

/** Adds a top-level setting on its own line, right after the last one. */
export function addSetting(text: string, name: string, value: unknown, json = JSON.stringify(value)): string {
  const last = parseTree(text, [], { allowTrailingComma: true })?.children?.at(-1)
  const entry = `\n  ${JSON.stringify(name)}: ${json}`
  if (last) return `${text.slice(0, last.offset + last.length)},${entry}${text.slice(last.offset + last.length)}`
  const open = parseTree(text)!.offset + 1
  return `${text.slice(0, open)}${entry}\n${text.slice(open)}`
}

export async function setBuffer(buffer: string | null, dir = globalDir()): Promise<string> {
  const files = ["opencode.jsonc", "opencode.json"].map((f) => join(dir, f)).filter((f) => existsSync(f))
  let target = files[0] ?? join(dir, "opencode.json")
  for (const file of files) if (parse(await readFile(file, "utf8"), [], { allowTrailingComma: true })?.compaction?.buffer !== undefined) { target = file; break }
  if (!existsSync(target)) {
    if (buffer === null) return target
    await mkdir(dir, { recursive: true })
    await writeFile(target, editBuffer('{\n  "$schema": "https://opencode.ai/config.json"\n}\n', buffer), { mode: 0o600 })
    return target
  }
  const real = await realpath(target) // Keep a symlinked dotfile a symlink.
  const before = await readFile(real, "utf8")
  const after = editBuffer(before, buffer)
  if (after === before) return target
  const temp = `${real}.${process.pid}.tmp`
  await writeFile(temp, after)
  await chmod(temp, (await stat(real)).mode)
  await rename(temp, real)
  return target
}
