import { findKey, type KeySpec } from "./keys.ts"
import { clampPct, ProviderError, toMillis, type Provider, type ProviderUsage, type UsageWindow } from "./types.ts"

// Undocumented, but it is what Kimi Code's own CLI asks for its /usage command. The service has a host per region and
// a key belongs to one of them: one that is refused on the first is tried on the second.
const HOSTS = ["https://api.kimi.com", "https://api.kimi.ai"] as const

const KEY: KeySpec = {
  id: "kimi",
  // OpenCode / Kilo keep a key per region: "kimi-code-plan-cn" (api.kimi.com) and "kimi-code-plan-global" (api.kimi.ai).
  toolIds: ["kimi-code-plan-cn", "kimi-code-plan-global"],
  envs: ["KIMI_API_KEY"],
  files: [],
  anthropicHost: ["api.kimi.com", "api.kimi.ai"],
}

const num = (v: unknown) => (v == null || v === "" ? undefined : Number.isFinite(Number(v)) ? Number(v) : undefined)
const sub = (a: number | undefined, b: number | undefined) => (a != null && b != null ? a - b : undefined)

/** How much of a quota is used: a share of the plan (0..1), else request counts: `used`, or `limit` minus `remaining`. */
function pctOf(q: any): number | undefined {
  const ratio = num(q?.used_ratio)
  if (ratio != null) return clampPct(ratio * 100)
  const limit = num(q?.limit)
  const used = num(q?.used) ?? sub(limit, num(q?.remaining))
  return !limit || used == null ? undefined : clampPct((used / limit) * 100)
}

/**
 * One window from every reading of it. A quota comes as a share of the plan and, in the same answer, sometimes as
 * request counts: readings that reset together describe the same window, and the one more used is the one to trust.
 */
function windowOf(label: string, ...reads: any[]): UsageWindow | undefined {
  const got = reads
    .map((q) => ({ pct: pctOf(q), at: toMillis(q?.reset_time ?? q?.resetTime) }))
    .filter((r) => r.pct != null)
  const first = got[0]
  if (!first) return undefined
  const same = got.filter((r) => !first.at || !r.at || Math.abs(r.at - first.at) < 2_000)
  return { label, usedPct: Math.max(...same.map((r) => r.pct!)), resetsAt: first.at }
}

async function get(host: string, key: string, signal?: AbortSignal): Promise<Response> {
  return fetch(`${host}/coding/v1/usages`, {
    signal: signal ?? AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  })
}

async function usage(key: string, signal?: AbortSignal): Promise<ProviderUsage> {
  // A refused key may belong to the other region; refused on both hosts, it is not one of Kimi Code's at all
  // (a Moonshot platform key is pay as you go: it has no plan quotas).
  let body: any
  for (const [i, host] of HOSTS.entries()) {
    const res = await get(host, key, signal)
    if (res.status === 401 || res.status === 403) {
      if (i < HOSTS.length - 1) continue
      throw new ProviderError("Kimi: API key rejected")
    }
    if (!res.ok) throw new ProviderError(`Kimi: HTTP ${res.status}`)
    body = await res.json()
    break
  }
  const pools: any = body?.usages
  const limits: any[] = Array.isArray(body?.limits) ? body.limits : []
  // Counted requests: the rolling 5-hour window, and `usage`, the week on the plans that still have one.
  const five = limits.find((l) => pctOf(l?.detail ?? l) != null)
  // `usages` has each quota as a share of the plan; the month's total is one pool for the whole Kimi membership.
  const windows = [
    windowOf("5-Hour", pools?.limit_5h, five?.detail ?? five),
    windowOf("Weekly", pools?.limit_7d, body?.usage),
    windowOf("Monthly", pools?.limit_month_total, pools?.limit_month_code),
  ].filter((w): w is UsageWindow => !!w)
  if (!windows.length) throw new ProviderError("Kimi: no usage data")
  // "LEVEL_ADVANCED" -> "advanced"
  const level = body?.user?.membership?.level ?? body?.user?.membership
  const plan = typeof level === "string" ? level.replace(/^LEVEL_/i, "").toLowerCase() : undefined
  return { id: "kimi", name: "Kimi", ...(plan ? { plan } : {}), windows, extras: [], fetchedAt: Date.now() } satisfies ProviderUsage
}

export const kimi: Provider = {
  id: "kimi",
  name: "Kimi",
  async fetch(signal) {
    const found = await findKey(KEY)
    if (!found) throw new ProviderError("no Kimi API key, add it in Settings")
    return usage(found.key, signal)
  },
  detect: () => findKey(KEY).then(Boolean),
  apiKey: { spec: KEY, url: "https://www.kimi.com/code/console", check: (key, signal) => usage(key, signal).then(() => {}) },
}
