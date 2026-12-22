// node install.mjs: copies the plugin into OpenCode's global folder. With --qwen4, also declares a local Qwen4 server.
import { execFileSync } from "node:child_process"
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { globalDir } from "./config.ts"
import { addProvider } from "./provider.ts"

const here = dirname(fileURLToPath(import.meta.url))
const say = (en: string, fr: string) => (Intl.DateTimeFormat().resolvedOptions().locale.startsWith("fr") ? fr : en)
const force = process.argv.includes("--force")
let version = ""
try {
  version = execFileSync("dpkg-query", ["-W", "-f=${Version}", "opencode"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
} catch {}
const [major = 0, minor = 0] = version.split(".").map(Number)
// Only Debian packages tell us their version; elsewhere, the plugin itself reports a server that is too old.
if (!force && version && (major < 2 || (major === 2 && minor < 6))) {
  console.error(say(`OpenCode ${version}: version 2.6 or later is required. Update OpenCode, then try again.`, `OpenCode ${version} : il faut la 2.6 ou plus. Mets à jour OpenCode, puis relance.`))
  process.exit(1)
}

const config = globalDir()
const target = join(config, "plugins", "opencode-context-panel")
mkdirSync(target, { recursive: true })
for (const part of ["dist", "gui", "package.json"]) cpSync(join(here, part), join(target, part), { recursive: true, filter: (f) => !f.endsWith("tsconfig.json") })
console.log(say(`Plugin installed: ${target}`, `Plugin installé : ${target}`))

if (process.argv.includes("--qwen4")) {
  const file = ["opencode.jsonc", "opencode.json"].map((f) => join(config, f)).find((f) => existsSync(f)) ?? join(config, "opencode.json")
  const before = existsSync(file) ? readFileSync(file, "utf8") : '{\n  "$schema": "https://opencode.ai/config.json"\n}\n'
  const after = addProvider(before)
  if (after === before) console.log(say("Qwen4 is already declared, configuration unchanged.", "Modèle Qwen4 déjà déclaré, configuration inchangée."))
  else {
    if (existsSync(file)) {
      const backup = `${file}.before-context-panel`
      if (!existsSync(backup)) copyFileSync(file, backup)
      console.log(say(`Backup: ${backup}`, `Sauvegarde : ${backup}`))
    }
    writeFileSync(file, after)
    console.log(say(`Qwen4 added: ${file}`, `Modèle Qwen4 ajouté : ${file}`))
  }
}
console.log(say("Restart OpenCode and enable the “Context Panel” plugin.", "Redémarre OpenCode et active le plugin « Context Panel »."))
