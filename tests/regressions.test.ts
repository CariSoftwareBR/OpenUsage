// Runs against a throwaway home and a fake network: nothing on this machine is read, nothing leaves it.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { DatabaseSync } from "node:sqlite"
import { after, beforeEach, test } from "node:test"

// The accent and the space are on purpose: paths like this one used to break the Windows commands.
const root = mkdtempSync(join(tmpdir(), "openusage-"))
const home = join(root, "João Silva")
for (const k of Object.keys(process.env)) if (/^(OPENROUTER|OPENCODE|ZAI|GLM|CLAUDE_CONFIG|CODEX_HOME|GH_|GITHUB_TOKEN)/.test(k)) delete process.env[k]
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: join(home, "Local"),
  APPDATA: join(home, "Roaming"),
  XDG_CONFIG_HOME: join(home, ".config"),
  XDG_DATA_HOME: join(home, ".local", "share"),
  GH_CONFIG_DIR: join(home, "gh"),
  GROK_HOME: join(home, ".grok"),
})
const realPath = process.env.PATH
process.env.PATH = "" // no gh

const { fetchUsage, PROVIDERS } = await import("../src/providers/index.ts")
const { findKey } = await import("../src/providers/keys.ts")
const { isWin, shimText, shimTextTarget } = await import("../scripts/account-kinds.ts")

const plugins =
  process.platform === "win32"
    ? join(home, "Local", "github-copilot")
    : process.platform === "darwin"
      ? join(home, "Library", "Application Support", "github-copilot")
      : join(home, ".config", "github-copilot")

function put(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value))
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const mockFetch = (fn: (url: string, init: any) => Response) => {
  globalThis.fetch = (async (url: any, init: any) => fn(String(url), init)) as typeof fetch
}
const quota = (login: string) => ({
  login,
  copilot_plan: "individual",
  quota_snapshots: { premium_interactions: { entitlement: 300, remaining: 200, percent_remaining: 66 } },
})

beforeEach(() => {
  rmSync(home, { recursive: true, force: true })
  mkdirSync(home, { recursive: true })
})
after(() => rmSync(root, { recursive: true, force: true }))

test("copilot: an enterprise token only goes to its own host", async () => {
  put(join(home, "gh", "hosts.yml"), "github.com:\n    user: a\nacme.ghe.com:\n    user: b\nghe.corp.example:\n    user: c\n")
  put(join(plugins, "hosts.json"), {
    "ghe.corp.example": { oauth_token: "SERVER" },
    "acme.ghe.com": { oauth_token: "CLOUD" },
    "github.com": { oauth_token: "PUBLIC" },
  })
  const sent: string[] = []
  mockFetch((url, init) => (sent.push(`${new URL(url).host} ${init.headers.Authorization}`), json({}, 401)))
  await fetchUsage("copilot")
  assert.deepEqual(sent, ["api.acme.ghe.com token CLOUD", "api.github.com token PUBLIC"])
})

test("copilot: apps.json keys carry an app id, and the card names the account that answered", async () => {
  put(join(plugins, "apps.json"), {
    "github.com:Iv1.aaaa": { user: "dead-user", oauth_token: "DEAD" },
    "github.com:Iv1.bbbb": { user: "no-copilot", oauth_token: "NONE" },
    "github.com:Iv1.cccc": { user: "live-user", oauth_token: "LIVE" },
    "github.com.evil.example:Iv1.dddd": { user: "x", oauth_token: "EVIL" },
  })
  mockFetch((_, init) => {
    const token = init.headers.Authorization
    assert.ok(!token.includes("EVIL"))
    return token.includes("DEAD") ? json({}, 401) : token.includes("NONE") ? json({}, 404) : json(quota("live-user"))
  })
  const u = await fetchUsage("copilot")
  assert.equal(u.error, undefined)
  assert.equal(u.account, "live-user")
})

test("grok: a refresh token is never sent twice", async () => {
  const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`
  const now = Date.now() / 1000
  for (const exp of [now - 60, now + 3600]) {
    put(join(home, ".grok", "auth.json"), { "https://auth.x.ai::cid": { key: jwt(exp), refresh_token: "R0" } })
    const spent: string[] = []
    mockFetch((url, init) => {
      if (!url.includes("oauth2/token")) return json({}, 401)
      spent.push(init.body.get("refresh_token"))
      return json({ access_token: jwt(now + 7200), refresh_token: `R${spent.length}`, expires_in: 7200 })
    })
    assert.match((await fetchUsage("grok")).error ?? "", /sign in again/)
    assert.deepEqual(spent, ["R0"])
  }
})

test("grok: concurrent refreshes spend a refresh token only once", async () => {
  const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`
  const now = Date.now() / 1000
  put(join(home, ".grok", "auth.json"), { "https://auth.x.ai::cid": { key: jwt(now - 60), refresh_token: "R0" } })
  const spent: string[] = []
  let liveRefresh = "R0"
  globalThis.fetch = (async (url: any, init: any) => {
    const href = String(url)
    if (href.includes("oauth2/token")) {
      const sent = String(init.body.get("refresh_token"))
      spent.push(sent)
      await new Promise((r) => setTimeout(r, 80))
      if (sent !== liveRefresh) return json({}, 401)
      liveRefresh = `R${spent.length}`
      return json({ access_token: jwt(now + 7200), refresh_token: liveRefresh, expires_in: 7200 })
    }
    if (href.includes("/billing"))
      return json({ config: { currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", end: new Date(Date.now() + 86_400_000).toISOString() }, creditUsagePercent: 10 } })
    return json({})
  }) as typeof fetch
  const [a, b] = await Promise.all([fetchUsage("grok"), fetchUsage("grok")])
  assert.equal(a.error, undefined)
  assert.equal(b.error, undefined)
  assert.deepEqual(spent, ["R0"])
})

const tokenFrom = (iss: string, exp = Date.now() / 1000 + 3600) =>
  `x.${Buffer.from(JSON.stringify({ iss, exp, sub: "auth0|user_1" })).toString("base64url")}.y`

test("grok: a Cursor sign-in is only sent to Cursor, and shows its limit", async () => {
  const key = tokenFrom("https://authentication.cursor.sh")
  put(join(home, ".grok", "auth.json"), { "cursor::session": { key, refresh_token: key, oidc_issuer: "https://cursor.com" } })
  const now = Date.now()
  const hosts = new Set<string>()
  mockFetch((url) => {
    hosts.add(new URL(url).host)
    return url.includes("get-current-period-usage")
      ? json({ planUsage: { totalPercentUsed: 20 }, billingCycleStart: String(now), billingCycleEnd: String(now + 7 * 86_400_000) })
      : json({ membershipType: "pro" })
  })
  const u = await fetchUsage("grok")
  assert.equal(u.error, undefined)
  assert.deepEqual([u.id, u.name, u.plan], ["grok", "Grok", "via Cursor"])
  assert.deepEqual(u.windows.map((w) => [w.label, w.usedPct]), [["Weekly", 20]])
  mockFetch((url) => (hosts.add(new URL(url).host), json({}, 401)))
  assert.match((await fetchUsage("grok")).error ?? "", /run grok login/)
  assert.deepEqual([...hosts], ["cursor.com"])
})

test("grok: an expired Cursor sign-in or one from another issuer is never sent", async () => {
  mockFetch(() => assert.fail("nothing should be sent"))
  const cases: Array<[string, unknown, RegExp]> = [
    ["cursor::session", { key: tokenFrom("https://authentication.cursor.sh", 1), refresh_token: "R", oidc_issuer: "https://cursor.com" }, /run grok login/],
    ["https://acme.okta.com::cid", { key: tokenFrom("https://acme.okta.com", 1), refresh_token: "R" }, /this kind of sign-in/],
    ["https://auth.x.ai::cid", { key: tokenFrom("https://authentication.cursor.sh"), refresh_token: "R" }, /this kind of sign-in/],
    ["https://auth.x.ai.evil.example::cid", { key: "opaque", refresh_token: "R" }, /this kind of sign-in/],
  ]
  for (const [id, entry, error] of cases) {
    put(join(home, ".grok", "auth.json"), { [id]: entry })
    assert.match((await fetchUsage("grok")).error ?? "", error)
  }
})

test("keys: opencode.jsonc may have comments and trailing commas", async () => {
  put(
    join(home, ".config", "opencode", "opencode.jsonc"),
    `{
  // the "key"
  "provider": { "openrouter": { "options": {
    "baseURL": "https://x//y", /* , } */ "apiKey": "sk-,}//\\"1", // last
  }, }, },
}`,
  )
  const found = await findKey({ id: "openrouter", toolIds: ["openrouter"], envs: [], files: [] })
  assert.equal(found?.key, 'sk-,}//"1')
})

function putOpenCode(...rows: Array<[integration: string, value: unknown]>) {
  const dir = join(home, ".local", "share", "opencode")
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, "opencode.db"))
  db.exec("CREATE TABLE IF NOT EXISTS credential (integration_id TEXT, value TEXT, active INTEGER, time_updated INTEGER); DELETE FROM credential")
  for (const [id, value] of rows) db.prepare("INSERT INTO credential VALUES (?, ?, 1, 1)").run(id, JSON.stringify(value))
  db.close()
}
const openCodeLogin = (server = "https://opencode.ai/console", expires = Date.now() + 3_600_000) => ({
  type: "oauth",
  access: "OAUTH",
  refresh: "REFRESH",
  expires,
  metadata: { server, accountID: "acc", orgID: "org" },
})
const goUsage = { usage: { weekly: { percent: 40, resetsAt: "2027-01-04T00:00:00.000Z" } } }

test("opencode-go: uses the OpenCode account sign-in, but a Go key wins", async () => {
  const sent: string[] = []
  mockFetch((url, init) => (sent.push(`${new URL(url).host} ${init.headers.Authorization}`), json(goUsage)))
  putOpenCode(["opencode", openCodeLogin()])
  const u = await fetchUsage("opencode-go")
  assert.equal(u.error, undefined)
  assert.equal(u.windows[0]?.usedPct, 40)
  putOpenCode(["opencode", openCodeLogin()], ["opencode-go", { type: "key", key: "GO" }])
  await fetchUsage("opencode-go")
  assert.deepEqual(sent, ["opencode.ai Bearer OAUTH", "opencode.ai Bearer GO"])
})

test("opencode-go: a token that expired or came from another server is never sent", async () => {
  mockFetch(() => assert.fail("nothing should be sent"))
  putOpenCode(["opencode", openCodeLogin(undefined, Date.now() - 1000)])
  assert.match((await fetchUsage("opencode-go")).error ?? "", /expired/)
  for (const server of ["https://opencode.ai.evil.example", "http://opencode.ai", "https://console.corp.example"]) {
    putOpenCode(["opencode", openCodeLogin(server)])
    assert.match((await fetchUsage("opencode-go")).error ?? "", /no OpenCode Go key/)
  }
})

test("opencode-go: an account without Go isn't detected, and one with Go stays detected offline", async () => {
  putOpenCode(["opencode", openCodeLogin()])
  mockFetch(() => json({ usage: {} }))
  assert.equal(await PROVIDERS["opencode-go"].detect(), false)
  mockFetch(() => json(goUsage))
  assert.equal(await PROVIDERS["opencode-go"].detect(), true)
  mockFetch(() => {
    throw new Error("offline")
  })
  assert.equal(await PROVIDERS["opencode-go"].detect(), true)
})

test("accounts: a command points at its folder, also with an accent in the home path", () => {
  const dir = join(home, ".claude-2")
  const text = shimText("claude", dir)
  assert.equal(shimTextTarget("claude", text), dir)
  if (!isWin) return
  // Commands written before this version.
  assert.equal(shimTextTarget("claude", `@echo off\r\nset "CLAUDE_CONFIG_DIR=${dir}"\r\n`), dir)
  const file = join(home, "claude2.cmd")
  const probe = `call "${process.execPath}" -p "Buffer.from(process.env.CLAUDE_CONFIG_DIR).toString('hex')"`
  writeFileSync(file, text.replace("call claude %*", probe))
  const out = execFileSync(join(process.env.SystemRoot!, "System32", "cmd.exe"), ["/d", "/c", file], { env: { ...process.env, PATH: realPath } })
  assert.equal(Buffer.from(out.toString().trim(), "hex").toString(), dir)
})

test("accounts: remove-account refuses a home folder that is not an extra account", () => {
  const backup = join(home, ".codex-backup")
  mkdirSync(backup, { recursive: true })
  writeFileSync(join(backup, "notes.txt"), "keep")
  const script = join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "remove-account.ts")
  const env = { ...process.env, HOME: home, USERPROFILE: home, PATH: realPath }
  let refused = false
  try {
    execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script, "codex", ".codex-backup", "--json"], {
      env,
      encoding: "utf8",
    })
  } catch (e: any) {
    refused = true
    const body = JSON.parse(String(e.stdout || "{}"))
    assert.match(String(body.error ?? e.stderr ?? ""), /not an extra/)
  }
  assert.equal(refused, true)
  assert.equal(existsSync(join(backup, "notes.txt")), true)

  const extra = join(home, ".codex-2")
  mkdirSync(extra, { recursive: true })
  writeFileSync(join(extra, "auth.json"), JSON.stringify({ tokens: { access_token: "t" } }))
  const removed = JSON.parse(
    execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script, "codex", ".codex-2", "--json"], {
      env,
      encoding: "utf8",
    }),
  )
  assert.equal(removed.error, undefined)
  assert.equal(removed.removed, ".codex-2")
  assert.equal(existsSync(extra), false)
})
