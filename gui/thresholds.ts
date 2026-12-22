export interface Threshold { value: string; tokens: number; buffer: string | null }

const NICE = [16, 24, 32, 48, 64, 80, 100, 128, 160, 200, 256, 300, 400, 500, 600, 700, 800, 900].map((k) => k * 1000)
export const DEFAULT = "default"

/** OpenCode stores the free room as a share of the window, so one setting stays valid across models. */
export function bufferFor(tokens: number, limit: number): string {
  const percent = Math.min(99, Math.max(1, (1 - tokens / limit) * 100))
  return `${Number(percent.toFixed(3))}%`
}

/** OpenCode's own default: 15% of the window kept free, at least 16k when the window allows it. */
export const defaultTrigger = (limit: number) => limit - Math.max(Math.floor(limit * 0.15), limit >= 32_000 ? 16_000 : 0)

export function thresholds(limit: number, trigger: number): { options: Threshold[]; selected: string } {
  const standard = defaultTrigger(limit)
  const options: Threshold[] = NICE.filter((t) => t >= limit * 0.2 && t <= limit * 0.95).map((t) => ({ value: String(t), tokens: t, buffer: bufferFor(t, limit) }))
  const near = (a: number, b: number) => Math.abs(a - b) <= limit * 0.0005 + 1
  let selected = near(trigger, standard) ? DEFAULT : options.find((o) => near(o.tokens, trigger))?.value
  if (selected === undefined) {
    selected = String(trigger)
    options.push({ value: selected, tokens: trigger, buffer: bufferFor(trigger, limit) })
  }
  options.push({ value: DEFAULT, tokens: standard, buffer: null })
  return { options: options.sort((a, b) => a.tokens - b.tokens), selected }
}

/** The slider follows the bar above it, from 0 to 100% of the window; these are the ends it accepts. */
export const SLIDER_MIN = 10
export const SLIDER_MAX = 95

export function fromPercent(percent: number, limit: number): { percent: number; tokens: number; buffer: string } {
  const p = Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, Math.round(percent)))
  return { percent: p, tokens: Math.round((limit * p) / 100), buffer: `${100 - p}%` }
}
