// Runs against a throwaway home and a fake network: nothing on this machine is read, nothing leaves it.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, beforeEach, test } from "node:test"

// The accent and the space are on purpose: paths like this one used to break the Windows commands.
const root = mkdtempSync(join(tmpdir(), "openusage-"))
const home = join(root, "João Silva")
for (const k of Object.keys(process.env)) if (/^(OPENROUTER|ZAI|GLM|CLAUDE_CONFIG|CODEX_HOME|GH_|GITHUB_TOKEN)/.test(k)) delete process.env[k]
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

const { fetchUsage } = await import("../src/providers/index.ts")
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
    put(join(home, ".grok", "auth.json"), { "iss::cid": { key: jwt(exp), refresh_token: "R0" } })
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
