import { existsSync } from "node:fs"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { clampPct, getJson, ProviderError, sqliteGet, toMillis, type Provider, type ProviderUsage, type UsageWindow } from "./types.ts"

// Undocumented, but it is what the OpenCode console reads: https://github.com/anomalyco/opencode/issues/50804
const USAGE_URL = "https://opencode.ai/zen/go/v1/usage"

const WINDOWS: ReadonlyArray<readonly [key: string, label: string]> = [
  ["rolling", "5-Hour"],
  ["weekly", "Weekly"],
  ["monthly", "Monthly"],
]

const dataDir = () =>
  join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "opencode")

interface Credential {
  readonly token: string
  /** Set for an OpenCode account sign-in, which exists with or without a Go subscription. */
  readonly account?: string
}

/** The Go API key (env var, else what `/connect` stored: v2 DB, then v1 auth.json), else the OpenCode account sign-in. */
async function readCredential(): Promise<Credential> {
  if (process.env.OPENCODE_GO_API_KEY) return { token: process.env.OPENCODE_GO_API_KEY }
  const key = keyOf(await stored("opencode-go"))
  if (key) return { token: key }
  const auth = await readFile(join(dataDir(), "auth.json"), "utf8").catch(() => undefined)
  const v1 = auth && keyOf(JSON.parse(auth)?.["opencode-go"])
  if (v1) return { token: v1 }
  const login = accountOf(await stored("opencode"))
  if (login) return login
  throw new ProviderError("no OpenCode Go key, run /connect in opencode")
}

async function stored(integration: string): Promise<unknown> {
  const db = join(dataDir(), "opencode.db")
  if (!existsSync(db)) return undefined
  const row = await sqliteGet(
    db,
    "SELECT value FROM credential WHERE integration_id = ? ORDER BY active DESC, time_updated DESC",
    integration,
  ).catch(() => undefined)
  return row?.value
}

/** The account's OAuth token, only when opencode.ai issued it: opencode can also sign in to other servers. */
function accountOf(v: unknown): Credential | undefined {
  let cred: any
  try {
    cred = typeof v === "string" ? JSON.parse(v) : undefined
    const server = new URL(cred.metadata.server)
    if (server.protocol !== "https:" || server.host !== "opencode.ai") return undefined
  } catch {
    return undefined
  }
  if (cred.type !== "oauth" || !cred.access) return undefined
  // opencode renews it; the refresh token is left alone, since spending it here could sign opencode out.
  const expires = toMillis(cred.expires)
  const expired = expires != null && expires <= Date.now()
  return { token: expired ? "" : cred.access, account: `${cred.metadata.accountID ?? ""}/${cred.metadata.orgID ?? ""}` }
}

function keyOf(v: unknown): string | undefined {
  try {
    const cred = typeof v === "string" ? JSON.parse(v) : v
    return (cred as any)?.key ?? (cred as any)?.access
  } catch {
    return undefined
  }
}

async function readWindows(cred: Credential, signal?: AbortSignal): Promise<UsageWindow[]> {
  if (!cred.token) throw new ProviderError("OpenCode sign-in expired, open opencode to renew it")
  const body = await getJson(
    USAGE_URL,
    { signal, headers: { Authorization: `Bearer ${cred.token}`, Accept: "application/json" } },
    "OpenCode Go",
  )
  const usage = body?.usage ?? body
  const windows: UsageWindow[] = []
  for (const [key, label] of WINDOWS) {
    const w = usage?.[key]
    if (!w || w.percent == null) continue
    windows.push({ label, usedPct: clampPct(w.percent), resetsAt: toMillis(w.resetsAt) })
  }
  return windows
}

/** The account last seen with Go usage, so the card stays when the widget starts offline. Never holds a token. */
const subscribedPath = () => join(homedir(), ".config", "openusage", "opencode-go.json")

/** An account sign-in alone doesn't mean Go: ask once whether it has Go usage, and remember a yes for that account. */
async function isSetUp(): Promise<boolean> {
  const cred = await readCredential().catch(() => undefined)
  if (!cred) return false
  if (cred.account == null) return true
  const cached = await readFile(subscribedPath(), "utf8").then((raw) => JSON.parse(raw)?.account).catch(() => undefined)
  if (cached === cred.account) return true
  const windows = await readWindows(cred, AbortSignal.timeout(8_000)).catch(() => [])
  if (!windows.length) return false
  await mkdir(dirname(subscribedPath()), { recursive: true }).catch(() => {})
  await writeFile(subscribedPath(), JSON.stringify({ account: cred.account })).catch(() => {})
  return true
}

export const opencodeGo: Provider = {
  id: "opencode-go",
  name: "OpenCode Go",
  async fetch(signal) {
    const cred = await readCredential()
    const windows = await readWindows(cred, signal)
    if (!windows.length) {
      if (cred.account != null) await rm(subscribedPath(), { force: true }).catch(() => {})
      throw new ProviderError("OpenCode Go: no usage data")
    }
    return { id: "opencode-go", name: "OpenCode Go", plan: "go", windows, extras: [], fetchedAt: Date.now() } satisfies ProviderUsage
  },
  detect: isSetUp,
}
