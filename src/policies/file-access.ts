import { realpath, stat } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { FileAccessConfig } from "../config/schema"

/** Names that are commonly credential files. A name outside this list is not evidence that a file is safe. */
export const DEFAULT_DENY: readonly string[] = [
  ".env",
  ".env.*",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ecdsa_sk",
  "id_ed25519",
  "id_ed25519_sk",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
]

/** Templates that are normally committed. They are only exempt from pre-deny; results are still inspected. */
export const DEFAULT_ALLOW: readonly string[] = [".env.example", ".env.sample", ".env.template"]

const MAX_PATH_LENGTH = 4096
/** `name:/…`, `name:~…` or `name:C:\…`: OpenCode reads these as a path in another environment. */
const ENVIRONMENT_PATH = /^([A-Za-z0-9_-]{2,}):((?:\/(?!\/)|~|\\|[A-Za-z]:[\\/]).*)$/s

export interface FileAccessPolicy {
  readonly isDenied: (path: string) => Promise<boolean>
  /** True only for a path confirmed to be a directory on this machine. */
  readonly isDirectory: (path: string) => Promise<boolean>
}

export function createFileAccessPolicy(config: FileAccessConfig, directory: string, home: string): FileAccessPolicy {
  const builtinDeny = DEFAULT_DENY.map(compile)
  const builtinAllow = DEFAULT_ALLOW.map(compile)
  const userDeny = config.deny.map(compile)
  const userAllow = config.allow.map(compile)
  const root = resolve(directory)

  function matches(absolute: string, roots: readonly string[]): boolean {
    const full = segments(absolute)
    const inLocation: string[][] = []
    for (const base of roots) {
      const inside = relative(base, absolute)
      // Only a leading `..` segment leaves the location; a name such as `..cache` does not.
      if (inside && inside !== ".." && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) inLocation.push(segments(inside))
    }
    const hit = (rule: Rule) => {
      switch (rule.scope) {
        case "name":
          return matchSegment(rule.segments[0]!, full[full.length - 1] ?? "")
        case "location":
          return inLocation.some((candidate) => matchSegments(rule.segments, candidate))
        case "absolute":
          return matchSegments(rule.segments, full)
      }
    }
    // User exception, then user deny, then built-in exception, then built-in deny.
    if (userAllow.some(hit)) return false
    return userDeny.some(hit) || (builtinDeny.some(hit) && !builtinAllow.some(hit))
  }

  async function locationRoots(): Promise<readonly string[]> {
    try {
      return [root, await realpath(root)]
    } catch {
      return [root]
    }
  }

  return {
    isDirectory: async (input) => {
      const prefixed = ENVIRONMENT_PATH.exec(input)
      if (prefixed && prefixed[1] !== "local") return false
      try {
        return (await stat(resolve(root, expandHome(prefixed?.[2] ?? input, home)))).isDirectory()
      } catch {
        return false
      }
    },
    isDenied: async (input) => {
      if (input.length > MAX_PATH_LENGTH || input.includes("\0")) return true
      // Each reading of the path: as written, and without an environment prefix.
      const readings: { readonly text: string; readonly local: boolean }[] = [{ text: input, local: true }]
      const prefixed = ENVIRONMENT_PATH.exec(input)
      if (prefixed) readings.push({ text: prefixed[2]!, local: prefixed[1] === "local" })

      // A linked location is one place under two names; relative rules must hold for both.
      const roots = await locationRoots()
      for (const { text, local } of readings) {
        const lexical = resolve(root, expandHome(text, home))
        if (matches(lexical, roots)) return true
        // Links on another environment cannot be resolved here; only the name is judged.
        if (!local) continue
        try {
          if (matches(await resolveLinks(lexical), roots)) return true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOTDIR") return true
        }
      }
      return false
    },
  }
}

/**
 * The real path, or for a missing one the real path of its nearest existing ancestor with the rest appended.
 * `read` may recover a missing filename inside a linked directory, so the link must still be followed.
 */
async function resolveLinks(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch (error) {
    const parent = dirname(path)
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error
    return join(await resolveLinks(parent), basename(path))
  }
}

interface Rule {
  readonly segments: readonly string[]
  /** `name`: any directory. `location`: below the project location only. `absolute`: the whole path. */
  readonly scope: "name" | "location" | "absolute"
}

function compile(pattern: string): Rule {
  return { segments: segments(pattern), scope: scopeOf(pattern) }
}

function scopeOf(pattern: string): Rule["scope"] {
  if (!pattern.includes("/")) return "name"
  // A leading `/` is an absolute path and a leading `**/` means anywhere; both are matched against the whole path.
  if (pattern.startsWith("/") || pattern.startsWith("**/")) return "absolute"
  return "location"
}

function expandHome(path: string, home: string): string {
  if (path === "~") return home
  if (path.startsWith("~/")) return join(home, path.slice(2))
  return path
}

/** The same folding OpenCode's `read` applies when it recovers a missing filename, plus case. */
function segments(path: string): string[] {
  return path
    .normalize("NFC")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .split("/")
    .filter((part) => part !== "" && part !== ".")
}

function matchSegments(pattern: readonly string[], path: readonly string[]): boolean {
  return wildcard(pattern.length, path.length, (p) => pattern[p] === "**", (p, s) => matchSegment(pattern[p]!, path[s]!))
}

function matchSegment(pattern: string, name: string): boolean {
  return wildcard(pattern.length, name.length, (p) => pattern[p] === "*", (p, s) => pattern[p] === "?" || pattern[p] === name[s])
}

/** Wildcard matching without regular expressions, bounded by pattern length times subject length. */
function wildcard(
  patternLength: number,
  subjectLength: number,
  isStar: (p: number) => boolean,
  isMatch: (p: number, s: number) => boolean,
): boolean {
  let p = 0
  let s = 0
  let star = -1
  let resume = 0
  while (s < subjectLength) {
    if (p < patternLength && isStar(p)) {
      star = p++
      resume = s
    } else if (p < patternLength && isMatch(p, s)) {
      p++
      s++
    } else if (star >= 0) {
      p = star + 1
      s = ++resume
    } else {
      return false
    }
  }
  while (p < patternLength && isStar(p)) p++
  return p === patternLength
}
