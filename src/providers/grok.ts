import { open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { fetchUsage as cursorUsage } from "./cursor.ts"
import { clampPct, jwtPayload, ProviderError, toMillis, type Provider, type ProviderUsage, type UsageExtra, type UsageWindow } from "./types.ts"

// The same calls the Grok CLI makes for `/usage`.
const API = "https://cli-chat-proxy.grok.com/v1"
const TOKEN_URL = "https://auth.x.ai/oauth2/token"
const DEFAULT_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828"

const authPath = () => join(process.env.GROK_HOME ?? join(homedir(), ".grok"), "auth.json")

/** One refresh at a time across widget, probe and a second copy: the refresh token rotates. */
let refreshChain: Promise<unknown> = Promise.resolve()

async function withAuthLock<T>(fn: () => Promise<T>): Promise<T> {
  let release!: () => void
  const previous = refreshChain
  refreshChain = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous.catch(() => {})
  const lockPath = `${authPath()}.lock`
  const started = Date.now()
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    for (;;) {
      try {
        handle = await open(lockPath, "wx")
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
        const age = await stat(lockPath).then(
          (s) => Date.now() - s.mtimeMs,
          () => 0,
        )
        if (age > 30_000) {
          await unlink(lockPath).catch(() => {})
          continue
        }
        if (Date.now() - started > 20_000) throw new ProviderError("Grok: could not refresh the login")
        await new Promise((r) => setTimeout(r, 40))
      }
    }
    return await fn()
  } finally {
    // Only the holder removes the lock: a waiter that gave up must not drop another process's lock.
    if (handle) {
      await handle.close().catch(() => {})
      await unlink(lockPath).catch(() => {})
    }
    release()
  }
}

interface Entry {
  key?: string
  refresh_token?: string
  refresh?: string
  id_token?: string
  expires_at?: string
  expires?: string
  oidc_client_id?: string
  oidc_issuer?: string
  email?: string | null
}

function parseAuth(raw: string | undefined): Record<string, Entry> | undefined {
  if (!raw) return undefined
  try {
    const auth = JSON.parse(raw)
    if (!auth || typeof auth !== "object" || Array.isArray(auth)) return undefined
    if (!Object.values(auth).some((e: any) => e?.key)) return undefined
    return auth
  } catch {
    return undefined
  }
}

/**
 * `auth.json.tmp` is the crash journal: the new refresh token is written there before auth.json is replaced.
 * Windows cannot rename over a file that already exists, so a failed replace leaves the new login in the journal.
 */
async function installJournal(path: string): Promise<void> {
  const tmp = `${path}.tmp`
  try {
    await rename(tmp, path)
  } catch (err) {
    if (process.platform !== "win32") throw err
    await writeFile(path, await readFile(tmp, "utf8"), { mode: 0o600 })
    await unlink(tmp).catch(() => {})
  }
}

/** Reads auth.json, preferring a newer crash journal. Does not replace the file. */
async function loadAuth(): Promise<{ auth: Record<string, Entry>; fromJournal: boolean }> {
  const path = authPath()
  const tmp = `${path}.tmp`
  const [raw, journalRaw, fileStat, journalStat] = await Promise.all([
    readFile(path, "utf8").catch(() => undefined),
    readFile(tmp, "utf8").catch(() => undefined),
    stat(path).catch(() => undefined),
    stat(tmp).catch(() => undefined),
  ])
  const saved = parseAuth(raw)
  const journal = parseAuth(journalRaw)
  // A newer journal is a refresh that never landed in auth.json. It holds the rotated token.
  const journalWins = !!journal && (!saved || !fileStat || !!(journalStat && journalStat.mtimeMs >= fileStat.mtimeMs))
  if (journal && journalWins) return { auth: journal, fromJournal: true }
  // A leftover older journal stays on disk. Unlinking it here races a refresh that just rewrote the same path.
  if (saved) return { auth: saved, fromJournal: false }
  throw new ProviderError(raw || journalRaw ? "Grok: sign in again, run grok login" : "not signed in to Grok, run grok login")
}

/** What `grok login` saved: one entry per login, keyed "<issuer>::<client id>". */
async function readAuth(): Promise<Record<string, Entry>> {
  const { auth, fromJournal } = await loadAuth()
  if (fromJournal) {
    try {
      await installJournal(authPath())
    } catch {
      // This refresh can still use the tokens; the next read tries to install them again.
    }
  }
  return auth
}

function hostOf(url: unknown): string | undefined {
  try {
    return new URL(String(url)).hostname.toLowerCase()
  } catch {
    return undefined
  }
}

/**
 * Who issued a login. The Grok CLI also signs in with a Cursor account or a company's own identity provider,
 * and a token may only go to its issuer. Every issuer the entry names has to agree.
 */
function issuerOf(entryKey: string, e: Entry): "xai" | "cursor" | undefined {
  const hosts = [e.oidc_issuer, jwtPayload(e.key ?? "")?.iss, entryKey.split("::")[0]].map(hostOf).filter((h) => h != null)
  const all = (...domains: string[]) => hosts.length > 0 && hosts.every((h) => domains.some((d) => h === d || h.endsWith(`.${d}`)))
  if (all("x.ai")) return "xai"
  if (all("cursor.com", "cursor.sh")) return "cursor"
  return undefined
}

/** A Cursor sign-in spends the Cursor account's own limit, so this is the same number the Cursor card shows. */
async function viaCursor(e: Entry, signal?: AbortSignal): Promise<ProviderUsage> {
  const signIn = () => Object.assign(new ProviderError("Grok: sign in again, run grok login"), { auth: true })
  const exp = expiresAt(e)
  // The CLI renews it. Its refresh token belongs to Cursor and must never reach xAI's token endpoint.
  if (exp && exp <= Date.now()) throw signIn()
  const u = await cursorUsage(e.key!.trim(), signal).catch((err) => {
    throw err instanceof ProviderError && err.message.includes("sign in again") ? signIn() : err
  })
  return { ...u, id: "grok", name: "Grok", plan: "via Cursor" }
}

function expiresAt(e: Entry): number | undefined {
  const exp = jwtPayload(e.key ?? "")?.exp
  return typeof exp === "number" ? exp * 1000 : toMillis(e.expires_at ?? e.expires)
}

/**
 * Trades the refresh token for a new access token and writes both back, like the CLI does:
 * the refresh token rotates, so the CLI must find the new one in auth.json.
 */
async function refresh(entryKey: string, e: Entry): Promise<string | undefined> {
  return withAuthLock(async () => {
    // Another process may have rotated the token while this one waited for the lock.
    const current = (await loadAuth()).auth[entryKey] ?? e
    const wanted = (e.refresh_token ?? e.refresh)?.trim()
    const currentRefresh = (current.refresh_token ?? current.refresh)?.trim()
    // Another waiter already rotated this login: use the access token it saved.
    if (current.key && wanted && currentRefresh && currentRefresh !== wanted) return current.key
    const refreshToken = currentRefresh
    if (!refreshToken) return undefined
    const clientId = current.oidc_client_id?.trim() || entryKey.split("::").pop()?.trim() || DEFAULT_CLIENT_ID
    const res = await fetch(TOKEN_URL, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken }),
    }).catch(() => undefined)
    if (!res?.ok) return undefined
    const t: any = await res.json().catch(() => undefined)
    const access = typeof t?.access_token === "string" ? t.access_token.trim() : ""
    if (!access) return undefined
    const exp = Number(t.expires_in) > 0 ? Date.now() + Number(t.expires_in) * 1000 : (expiresAt({ key: access }) ?? Date.now() + 3_600_000)
    const rotated = typeof t.refresh_token === "string" ? t.refresh_token : undefined
    // The server has already invalidated the old refresh token. Don't use the new one until auth.json has it.
    await persistRefresh(entryKey, access, exp, rotated, typeof t.id_token === "string" ? t.id_token : undefined)
    return access
  })
}

/** Re-reads so another login isn't lost, writes the journal, then replaces auth.json. Retries a locked file. */
async function persistRefresh(entryKey: string, access: string, exp: number, refreshToken: string | undefined, idToken: string | undefined): Promise<void> {
  const path = authPath()
  let last: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { auth } = await loadAuth()
      auth[entryKey] = {
        ...auth[entryKey],
        key: access,
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
        ...(idToken ? { id_token: idToken } : {}),
        expires_at: new Date(exp).toISOString(),
      }
      await writeFile(`${path}.tmp`, JSON.stringify(auth, null, 2), { mode: 0o600 })
      await installJournal(path)
      const saved = parseAuth(await readFile(path, "utf8"))?.[entryKey]
      if (saved?.key !== access || (refreshToken && saved.refresh_token !== refreshToken)) throw new Error("refreshed Grok login was not saved")
      return
    } catch (err) {
      last = err
      await new Promise((r) => setTimeout(r, 40 * (attempt + 1)))
    }
  }
  throw new ProviderError("Grok: could not save the refreshed login", { cause: last })
}

const headers = (token: string) => ({
  Authorization: `Bearer ${token.trim()}`,
  "X-XAI-Token-Auth": "xai-grok-cli",
  Accept: "application/json",
  "User-Agent": "OpenUsage",
})

async function usage(token: string, signal?: AbortSignal): Promise<ProviderUsage> {
  const [billing, settings] = await Promise.all([
    fetch(`${API}/billing?format=credits`, { signal: signal ?? AbortSignal.timeout(15_000), headers: headers(token) }),
    fetch(`${API}/settings`, { signal: signal ?? AbortSignal.timeout(15_000), headers: headers(token) }).then(
      (r): Promise<any> => (r.ok ? r.json() : Promise.resolve(undefined)),
      () => undefined,
    ),
  ])
  if (billing.status === 401 || billing.status === 403) throw Object.assign(new ProviderError("Grok: sign in again, run grok login"), { auth: true })
  const plan = typeof (settings as any)?.subscription_tier_display === "string" ? (settings as any).subscription_tier_display.trim() || undefined : undefined
  const base = { id: "grok" as const, name: "Grok", ...(plan ? { plan } : {}), fetchedAt: Date.now() }
  const body: any = await billing.json().catch(() => undefined)
  // A team login has no personal pool to show.
  if (billing.status === 412 && /no personal team/i.test(String(body?.error ?? "")))
    return { ...base, windows: [], extras: [{ label: "Weekly", value: "team accounts have no personal quota" }] }
  if (!billing.ok) throw new ProviderError(`Grok: HTTP ${billing.status}`)
  const config = body?.config
  const period = config?.currentPeriod
  if (!period?.type) throw new ProviderError("Grok: no usage data")

  const windows: UsageWindow[] = []
  const extras: UsageExtra[] = []
  // Proto-JSON drops zeros: no creditUsagePercent means 0%. Accounts still on monthly billing have no weekly pool.
  if (period.type === "USAGE_PERIOD_TYPE_WEEKLY")
    windows.push({ label: "Weekly", usedPct: clampPct(config.creditUsagePercent ?? 0), resetsAt: toMillis(period.end) })
  const cap = Number(config.onDemandCap?.val ?? 0) || 0
  extras.push({ label: "Pay as you go", value: cap > 0 ? `${cap} cap` : "disabled" })
  return { ...base, windows, extras }
}

export const grok: Provider = {
  id: "grok",
  name: "Grok",
  async fetch(signal) {
    const auth = await readAuth()
    let lastError: unknown = new ProviderError("Grok: sign in again, run grok login")
    for (const [entryKey, e] of Object.entries(auth)) {
      if (!e?.key) continue
      const issuer = issuerOf(entryKey, e)
      if (!issuer) {
        lastError = new ProviderError("Grok: usage isn't available for this kind of sign-in")
        continue
      }
      const account = e.email ? { account: e.email } : {}
      if (issuer === "cursor") {
        try {
          return { ...(await viaCursor(e, signal)), ...account }
        } catch (err) {
          lastError = err
          if (!(err as any)?.auth) throw err
          continue
        }
      }
      let token: string | undefined = e.key
      let refreshed = false
      const exp = expiresAt(e)
      // Refresh a few minutes early; an expired login that can't refresh moves on to the next one.
      if (exp && exp - Date.now() < 5 * 60_000) {
        const fresh = await refresh(entryKey, e)
        refreshed = !!fresh
        token = fresh ?? (exp > Date.now() ? e.key : undefined)
        if (!token) continue
      }
      try {
        return { ...(await usage(token, signal)), ...account }
      } catch (err) {
        lastError = err
        if (!(err as any)?.auth) throw err
        // The refresh token rotates: sending the one just spent again can end the whole login.
        if (refreshed) continue
        // Rejected before it expired: one refresh and retry.
        const fresh = await refresh(entryKey, e)
        if (fresh) return { ...(await usage(fresh, signal)), ...account }
      }
    }
    throw lastError
  },
  account: () => readAuth().then((a) => Object.values(a).find((e) => e?.key)?.email ?? undefined),
  detect: () => readAuth().then(() => true, () => false),
}
