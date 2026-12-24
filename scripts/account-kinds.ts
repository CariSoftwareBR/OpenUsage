// What scripts/add-account.ts and scripts/remove-account.ts share: the two kinds of extra account, where their
// folders and commands live, and a `which`.
import { accessSync, constants, statSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, dirname, join, sep } from "node:path"

export const KINDS = {
  claude: {
    name: "Claude",
    prefix: ".claude",
    envVar: "CLAUDE_CONFIG_DIR",
    command: "claude",
    login: [] as string[],
    hint: "Sign in with the other Claude account, then type /exit.",
  },
  codex: {
    name: "Codex",
    prefix: ".codex",
    envVar: "CODEX_HOME",
    command: "codex",
    login: ["login"],
    hint: "Sign in with the other ChatGPT account in the browser.",
  },
} as const
export type Kind = keyof typeof KINDS

export const isKind = (s: string | undefined): s is Kind => s === "claude" || s === "codex"

/** The main account's folder: what the env var points at (it can be named like an extra one), else ~/.claude or ~/.codex. */
export const mainDir = (kind: Kind) => process.env[KINDS[kind].envVar] || join(homedir(), KINDS[kind].prefix)

export const isWin = process.platform === "win32"
export const pathDirs = () => (process.env.PATH ?? "").split(delimiter).filter(Boolean)

export function isFile(p: string) {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

export function canWrite(dir: string) {
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

function isExecutable(p: string) {
  try {
    accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Full path of a command on PATH, like `which`. */
export function which(name: string): string | undefined {
  const exts = isWin ? ["", ...(process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")] : [""]
  for (const dir of pathDirs()) {
    for (const ext of exts) {
      const p = join(dir, name + ext)
      if (!isFile(p)) continue
      if (isWin ? ext !== "" : isExecutable(p)) return p
    }
  }
}

/** The command file that opens the account in `dir`. */
export function shimText(kind: Kind, dir: string): string {
  const k = KINDS[kind]
  if (isWin) {
    // cmd reads the file in the console's code page: an accent in the home path would arrive garbled, so it is
    // left to %USERPROFILE%. "call" matters when the real command is itself a .cmd (npm's codex.cmd): without it,
    // its endlocal drops the variable.
    const home = homedir()
    const path = dir.toLowerCase().startsWith(home.toLowerCase() + sep) ? `%USERPROFILE%${dir.slice(home.length)}` : dir
    return `@echo off\r\nsetlocal\r\nset "${k.envVar}=${path}"\r\ncall ${k.command} %*\r\n`
  }
  return `#!/bin/sh\n${k.envVar}='${dir.replace(/'/g, `'\\''`)}' exec ${k.command} "$@"\n`
}

/** The folder a command file written by shimText points at, or undefined when it is something else. */
export function shimTextTarget(kind: Kind, text: string): string | undefined {
  const v = KINDS[kind].envVar
  if (isWin) return new RegExp(`^set "${v}=(.+)"\\r?$`, "m").exec(text)?.[1]?.replace(/^%USERPROFILE%/i, () => homedir())
  return new RegExp(`^${v}='((?:[^']|'\\\\'')*)' exec `, "m").exec(text)?.[1]?.replace(/'\\''/g, "'")
}

/** "claude2" -> ~/.claude-2, "claude-work" -> ~/.claude-work, "work" -> ~/.claude-work. */
export function accountDir(kind: Kind, name: string): string | undefined {
  const k = KINDS[kind]
  let suffix = name.toLowerCase().startsWith(k.command) ? name.slice(k.command.length) : name
  suffix = suffix.replace(/^[-_]+/, "")
  return suffix ? join(homedir(), `${k.prefix}-${suffix}`) : undefined
}

/** Where a new command goes: next to the real one on Windows, ~/.local/bin (when on PATH) elsewhere. */
export function shimDir(real: string): string {
  if (isWin) return dirname(real)
  const local = join(homedir(), ".local", "bin")
  if (pathDirs().includes(local)) return local
  return canWrite(dirname(real)) ? dirname(real) : local
}
