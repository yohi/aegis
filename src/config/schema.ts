import type { Decision } from "../types"
import { unsafeRegex } from "../utils/regex"

export const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
export const DEFAULT_MAX_WORK_BYTES = 32 * 1024 * 1024
export const HARD_MAX_BYTES = 16 * 1024 * 1024
export const HARD_MAX_WORK_BYTES = 64 * 1024 * 1024
const HARD_MAX_DEPTH = 128
const HARD_MAX_DURATION_MS = 30_000

export type SourceType = "database" | "json" | "jsonl" | "csv" | "sql-table" | "shell" | "mcp" | "unknown"

export interface SensitiveSourceConfig {
  readonly type: SourceType
  readonly allowlist?: readonly string[]
  readonly sensitiveColumns?: readonly string[]
  readonly sensitivePaths?: readonly string[]
  readonly sensitiveFields?: readonly string[]
}

export interface CustomPatternConfig {
  readonly pattern: string
  readonly category: string
}

export interface FileAccessConfig {
  readonly enabled: boolean
  readonly deny: readonly string[]
  readonly allow: readonly string[]
  /** Set by validation when part of the deny intent could not be read. Not a configuration key. */
  readonly denyIncomplete?: boolean
}

export interface AegisConfig {
  readonly enabled: boolean
  readonly toolResult: {
    readonly enabled: boolean
  }
  readonly http: {
    readonly enabled: boolean
  }
  readonly fileAccess: FileAccessConfig
  readonly sensitiveSources: Readonly<Record<string, SensitiveSourceConfig>>
  readonly fieldRules: Readonly<Record<string, Decision>>
  readonly pathRules: Readonly<Record<string, Decision>>
  readonly columnRules: Readonly<Record<string, Decision>>
  readonly allowlist: Readonly<Record<string, readonly string[]>>
  readonly customPatterns: Readonly<Record<string, CustomPatternConfig>>
  readonly limits: {
    readonly maxBytes: number
    readonly maxWorkBytes: number
    readonly maxDepth: number
    readonly maxDurationMs: number
  }
  readonly failure: {
    readonly defaultDecision: Decision
  }
  readonly audit: {
    readonly enabled: boolean
    readonly path?: string
  }
}

export function defaultConfig(): AegisConfig {
  return {
    enabled: true,
    toolResult: { enabled: true },
    http: { enabled: true },
    sensitiveSources: {},
    fieldRules: {
      password: "REDACT",
      passwd: "REDACT",
      pwd: "REDACT",
      secret: "REDACT",
      token: "REDACT",
      api_key: "REDACT",
      apikey: "REDACT",
      authorization: "REDACT",
      cookie: "REDACT",
      session: "REDACT",
      private_key: "REDACT",
      aws_access_key_id: "REDACT",
      aws_secret_access_key: "REDACT",
      github_token: "REDACT",
      database_url: "REDACT",
    },
    pathRules: {
      "*.password": "REDACT",
      "*.token": "REDACT",
      "*.api_key": "REDACT",
      "*.secret": "REDACT",
      "*.authorization": "REDACT",
      "*.cookie": "REDACT",
      "*.private_key": "REDACT",
      "*.credentials.*": "REDACT",
    },
    columnRules: {
      password: "REDACT",
      token: "REDACT",
      api_key: "REDACT",
      secret: "REDACT",
      email: "REDACT",
      authorization: "REDACT",
      cookie: "REDACT",
      session_token: "REDACT",
      private_key: "REDACT",
    },
    allowlist: {},
    customPatterns: {},
    fileAccess: { enabled: true, deny: [], allow: [] },
    limits: {
      maxBytes: DEFAULT_MAX_BYTES,
      maxWorkBytes: DEFAULT_MAX_WORK_BYTES,
      maxDepth: 64,
      maxDurationMs: 5000,
    },
    failure: {
      defaultDecision: "BLOCK",
    },
    audit: {
      enabled: false,
    },
  }
}

export interface ValidationResult {
  readonly valid: boolean
  readonly errors: readonly string[]
  readonly config: AegisConfig
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean"
}

function isBoundedInteger(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= max
}

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString)
}

function isDecision(value: unknown): value is Decision {
  return value === "ALLOW" || value === "REDACT" || value === "BLOCK"
}

function isSourceType(value: unknown): value is SourceType {
  const types: readonly SourceType[] = [
    "database",
    "json",
    "jsonl",
    "csv",
    "sql-table",
    "shell",
    "mcp",
    "unknown",
  ]
  return isString(value) && types.includes(value as SourceType)
}

function validateCustomPatterns(
  value: unknown,
  errors: string[],
): Readonly<Record<string, CustomPatternConfig>> {
  if (value === undefined) return {}
  if (!isObject(value)) {
    errors.push("customPatterns must be an object")
    return {}
  }
  const result: Record<string, CustomPatternConfig> = {}
  for (const [name, item] of Object.entries(value)) {
    if (!isObject(item)) {
      errors.push(`customPatterns.${name} must be an object`)
      continue
    }
    if (!isString(item.pattern)) {
      errors.push(`customPatterns.${name}.pattern must be a string`)
      continue
    }
    if (!isString(item.category) || item.category.length === 0) {
      errors.push(`customPatterns.${name}.category must be a non-empty string`)
      continue
    }
    try {
      new RegExp(item.pattern)
    } catch {
      errors.push(`customPatterns.${name}.pattern is not a valid regular expression`)
      continue
    }
    if (unsafeRegex(item.pattern)) {
      errors.push(`customPatterns.${name}.pattern is an unsafe regular expression`)
      continue
    }
    result[name] = { pattern: item.pattern, category: item.category }
  }
  return result
}

function validateStringRecord(
  value: unknown,
  name: string,
  errors: string[],
): Readonly<Record<string, string>> {
  if (value === undefined) return {}
  if (!isObject(value)) {
    errors.push(`${name} must be an object`)
    return {}
  }
  const result: Record<string, string> = {}
  for (const [key, val] of Object.entries(value)) {
    if (!isString(val)) {
      errors.push(`${name}.${key} must be a string`)
      continue
    }
    result[key] = val
  }
  return result
}

const KNOWN_CONFIG_KEYS: readonly string[] = [
  "enabled",
  "toolResult",
  "http",
  "fileAccess",
  "sensitiveSources",
  "fieldRules",
  "pathRules",
  "columnRules",
  "allowlist",
  "customPatterns",
  "limits",
  "failure",
  "audit",
]

const MAX_FILE_PATTERNS = 256
const MAX_FILE_PATTERN_LENGTH = 512

/**
 * The pattern language is names, `*`, `?` and `**`. Forms that would be accepted and then never match, or match
 * something else than they read as, are refused.
 */
function isSupportedFilePattern(pattern: unknown): pattern is string {
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_FILE_PATTERN_LENGTH) return false
  if (pattern.startsWith("~") || pattern.startsWith("!") || pattern.endsWith("/") || /[\\{}[\]\0]/.test(pattern)) return false
  const parts = pattern.split("/")
  return !parts.includes("..") && parts.some((part) => part !== "" && part !== ".")
}

/** Errors name the list and position only, never the rejected value. */
function validateFileAccess(value: unknown, errors: string[]): FileAccessConfig {
  const result: { enabled: boolean; deny: string[]; allow: string[]; denyIncomplete?: boolean } = {
    enabled: true,
    deny: [],
    allow: [],
  }
  if (value === undefined) return result
  if (!isObject(value)) {
    errors.push("fileAccess must be an object")
    result.denyIncomplete = true
    return result
  }
  for (const key of Object.keys(value)) {
    if (key === "enabled" || key === "deny" || key === "allow") continue
    errors.push(`unknown configuration key: fileAccess.${key}`)
    // It may be a misspelt `deny`.
    result.denyIncomplete = true
  }
  if (isBoolean(value.enabled)) result.enabled = value.enabled
  else if (value.enabled !== undefined) errors.push("fileAccess.enabled must be a boolean")
  for (const key of ["deny", "allow"] as const) {
    const list: unknown = value[key]
    if (list === undefined) continue
    const before = errors.length
    if (!Array.isArray(list)) {
      errors.push(`fileAccess.${key} must be an array of path patterns`)
    } else {
      if (list.length > MAX_FILE_PATTERNS) errors.push(`fileAccess.${key} has more than ${MAX_FILE_PATTERNS} patterns`)
      list.slice(0, MAX_FILE_PATTERNS).forEach((item: unknown, index) => {
        if (isSupportedFilePattern(item)) result[key].push(item)
        else errors.push(`fileAccess.${key}[${index}] is not a supported path pattern`)
      })
    }
    if (key === "deny" && errors.length !== before) result.denyIncomplete = true
  }
  return result
}

/**
 * Validates a decision record and normalizes keys to lowercase so that the
 * configured rules actually take effect in field/column matching (F-003):
 * unnormalized keys would silently miss their targets.
 */
function validateDecisionRecord(
  value: unknown,
  name: string,
  errors: string[],
): Readonly<Record<string, Decision>> {
  if (value === undefined) return {}
  if (!isObject(value)) {
    errors.push(`${name} must be an object`)
    return {}
  }
  const result: Record<string, Decision> = {}
  for (const [key, val] of Object.entries(value)) {
    if (!isDecision(val)) {
      errors.push(`${name}.${key} must be ALLOW, REDACT, or BLOCK`)
      continue
    }
    result[key.toLowerCase()] = val
  }
  return result
}

function validateSensitiveSources(
  value: unknown,
  errors: string[],
): Readonly<Record<string, SensitiveSourceConfig>> {
  if (value === undefined) return {}
  if (!isObject(value)) {
    errors.push("sensitiveSources must be an object")
    return {}
  }
  const result: Record<string, SensitiveSourceConfig> = {}
  for (const [name, item] of Object.entries(value)) {
    if (!isObject(item)) {
      errors.push(`sensitiveSources.${name} must be an object`)
      continue
    }
    if (!isSourceType(item.type)) {
      errors.push(`sensitiveSources.${name}.type must be a valid source type`)
      continue
    }
    const allowlist = item.allowlist === undefined ? undefined : validateStringArray(item.allowlist, name, "allowlist", errors)
    const sensitiveColumns = item.sensitiveColumns === undefined ? undefined : validateStringArray(item.sensitiveColumns, name, "sensitiveColumns", errors)
    const sensitivePaths = item.sensitivePaths === undefined ? undefined : validateStringArray(item.sensitivePaths, name, "sensitivePaths", errors)
    const sensitiveFields = item.sensitiveFields === undefined ? undefined : validateStringArray(item.sensitiveFields, name, "sensitiveFields", errors)
    result[name] = { type: item.type, allowlist, sensitiveColumns, sensitivePaths, sensitiveFields }
  }
  return result
}

function validateStringArray(
  value: unknown,
  sourceName: string,
  fieldName: string,
  errors: string[],
): readonly string[] | undefined {
  if (!isStringArray(value)) {
    errors.push(`sensitiveSources.${sourceName}.${fieldName} must be an array of strings`)
    return undefined
  }
  return value
}

/** For a configuration that was supplied but cannot be read: which paths it protects is unknown. */
export function withUnknownDeny(config: AegisConfig): AegisConfig {
  return { ...config, fileAccess: { ...config.fileAccess, denyIncomplete: true } }
}

export function validateConfig(input: unknown): ValidationResult {
  const errors: string[] = []
  const defaults = defaultConfig()

  if (input === undefined || input === null) {
    return { valid: true, errors, config: defaults }
  }

  let parsed: Record<string, unknown>
  if (isString(input)) {
    try {
      parsed = JSON.parse(input) as Record<string, unknown>
    } catch {
      errors.push("config string is not valid JSON")
      return { valid: false, errors, config: withUnknownDeny(defaults) }
    }
    // Valid JSON that is not an object (`null`, an array, a scalar) says nothing about what to protect.
    if (!isObject(parsed)) {
      errors.push("config string must hold a JSON object")
      return { valid: false, errors, config: withUnknownDeny(defaults) }
    }
  } else if (isObject(input)) {
    parsed = input
  } else {
    errors.push("config must be an object or JSON string")
    return { valid: false, errors, config: withUnknownDeny(defaults) }
  }

  // Unknown keys are rejected instead of silently ignored (F-003): a typo
  // such as "toolReslt" must not disable the intended protection silently.
  let hasUnknownKey = false
  for (const key of Object.keys(parsed)) {
    if (!KNOWN_CONFIG_KEYS.includes(key)) {
      errors.push(`unknown configuration key: ${key}`)
      hasUnknownKey = true
    }
  }

  const enabled = isBoolean(parsed.enabled) ? parsed.enabled : defaults.enabled
  const toolResult = {
    enabled: isObject(parsed.toolResult) && isBoolean(parsed.toolResult.enabled)
      ? parsed.toolResult.enabled
      : defaults.toolResult.enabled,
  }
  const http = {
    enabled: isObject(parsed.http) && isBoolean(parsed.http.enabled)
      ? parsed.http.enabled
      : defaults.http.enabled,
  }

  if (parsed.enabled !== undefined && !isBoolean(parsed.enabled)) {
    errors.push("enabled must be a boolean")
  }
  if (isObject(parsed.toolResult) && parsed.toolResult.enabled !== undefined && !isBoolean(parsed.toolResult.enabled)) {
    errors.push("toolResult.enabled must be a boolean")
  }
  if (isObject(parsed.http) && parsed.http.enabled !== undefined && !isBoolean(parsed.http.enabled)) {
    errors.push("http.enabled must be a boolean")
  }
  if (parsed.toolResult !== undefined && !isObject(parsed.toolResult)) {
    errors.push("toolResult must be an object")
  }
  if (parsed.http !== undefined && !isObject(parsed.http)) {
    errors.push("http must be an object")
  }

  const limits = { ...defaults.limits }
  if (isObject(parsed.limits)) {
    if (parsed.limits.maxBytes !== undefined) {
      if (isBoundedInteger(parsed.limits.maxBytes, HARD_MAX_BYTES)) {
        limits.maxBytes = parsed.limits.maxBytes
      } else {
        errors.push("limits.maxBytes must be a positive integer within the hard limit")
      }
    }
    if (parsed.limits.maxWorkBytes !== undefined) {
      if (isBoundedInteger(parsed.limits.maxWorkBytes, HARD_MAX_WORK_BYTES)) {
        limits.maxWorkBytes = parsed.limits.maxWorkBytes
      } else {
        errors.push("limits.maxWorkBytes must be a positive integer within the hard limit")
      }
    }
    if (parsed.limits.maxDepth !== undefined) {
      if (isBoundedInteger(parsed.limits.maxDepth, HARD_MAX_DEPTH)) {
        limits.maxDepth = parsed.limits.maxDepth
      } else {
        errors.push("limits.maxDepth must be a positive integer within the hard limit")
      }
    }
    if (parsed.limits.maxDurationMs !== undefined) {
      if (isBoundedInteger(parsed.limits.maxDurationMs, HARD_MAX_DURATION_MS)) {
        limits.maxDurationMs = parsed.limits.maxDurationMs
      } else {
        errors.push("limits.maxDurationMs must be a positive integer within the hard limit")
      }
    }
  } else if (parsed.limits !== undefined) {
    errors.push("limits must be an object")
  }

  const failure = { ...defaults.failure }
  if (isObject(parsed.failure) && parsed.failure.defaultDecision !== undefined) {
    if (isDecision(parsed.failure.defaultDecision)) {
      if (parsed.failure.defaultDecision === "ALLOW") {
        // Inspection failures must never fail open (F-002/F-003).
        errors.push("failure.defaultDecision must be REDACT or BLOCK; ALLOW would weaken fail-closed protection")
      } else {
        failure.defaultDecision = parsed.failure.defaultDecision
      }
    } else {
      errors.push("failure.defaultDecision must be REDACT or BLOCK")
    }
  }

  const audit = { ...defaults.audit }
  if (isObject(parsed.audit)) {
    if (isBoolean(parsed.audit.enabled)) {
      audit.enabled = parsed.audit.enabled
    } else if (parsed.audit.enabled !== undefined) {
      errors.push("audit.enabled must be a boolean")
    }
    if (parsed.audit.path !== undefined) {
      if (isString(parsed.audit.path)) {
        audit.path = parsed.audit.path
      } else {
        errors.push("audit.path must be a string")
      }
    }
  } else if (parsed.audit !== undefined) {
    errors.push("audit must be an object")
  }
  if (audit.enabled && !audit.path?.trim()) {
    errors.push("audit.path is required when audit.enabled is true")
  }

  const fileAccess = validateFileAccess(parsed.fileAccess, errors)
  const sensitiveSources = validateSensitiveSources(parsed.sensitiveSources, errors)
  const fieldRules = validateDecisionRecord(parsed.fieldRules, "fieldRules", errors)
  const pathRules = validateDecisionRecord(parsed.pathRules, "pathRules", errors)
  const columnRules = validateDecisionRecord(parsed.columnRules, "columnRules", errors)
  const allowlist: Readonly<Record<string, readonly string[]>> = {}
  if (parsed.allowlist !== undefined) {
    if (!isObject(parsed.allowlist)) {
      errors.push("allowlist must be an object")
    } else {
      for (const [source, list] of Object.entries(parsed.allowlist)) {
        if (isStringArray(list)) {
          ;(allowlist as Record<string, readonly string[]>)[source] = list
        } else {
          errors.push(`allowlist.${source} must be an array of strings`)
        }
      }
    }
  }
  const customPatterns = validateCustomPatterns(parsed.customPatterns, errors)

  const config: AegisConfig = {
    enabled,
    toolResult,
    http,
    fileAccess,
    sensitiveSources,
    fieldRules,
    pathRules,
    columnRules,
    allowlist,
    customPatterns,
    limits,
    failure,
    audit,
  }

  // An unknown key may be a misspelt `fileAccess`, so what it was meant to protect is unknown.
  return { valid: errors.length === 0, errors, config: hasUnknownKey ? withUnknownDeny(config) : config }
}

/**
 * Loads configuration with fail-closed semantics (F-002).
 *
 * When the configuration is invalid, the returned config runs in Restricted
 * Mode: all weakening values (guards disabled, ALLOW failure decisions,
 * audit redirection) are dropped and the effective policy is strict BLOCK
 * with every guard enabled. The plugin keeps registering hooks so the
 * hardened policy is actually enforced.
 */
export function loadConfig(input: unknown): {
  readonly config: AegisConfig
  readonly restricted: boolean
  readonly errors: readonly string[]
} {
  const result = validateConfig(input)
  if (result.valid) {
    return { config: result.config, restricted: false, errors: result.errors }
  }
  return {
    config: restrictConfig(result.config),
    restricted: true,
    errors: result.errors,
  }
}

/**
 * Hardens a config for Restricted Mode by dropping every weakening value:
 * guards forced on, the engine forced on, fail-closed BLOCK on inspection
 * failures, and audit disabled (an invalid config must not control where
 * evidence is written). Valid user rule maps survive but are gap-filled by
 * the strict defaults and content scanning, so they cannot disable protection.
 */
function restrictConfig(config: AegisConfig): AegisConfig {
  return {
    ...config,
    enabled: true,
    toolResult: { enabled: true },
    http: { enabled: true },
    // User deny rules only strengthen protection; exceptions and the off switch do not survive.
    fileAccess: {
      enabled: true,
      deny: config.fileAccess.deny,
      allow: [],
      ...(config.fileAccess.denyIncomplete ? { denyIncomplete: true } : {}),
    },
    limits: {
      maxBytes: Math.min(config.limits.maxBytes, DEFAULT_MAX_BYTES),
      maxWorkBytes: Math.min(config.limits.maxWorkBytes, DEFAULT_MAX_WORK_BYTES),
      maxDepth: Math.min(config.limits.maxDepth, defaultConfig().limits.maxDepth),
      maxDurationMs: Math.min(config.limits.maxDurationMs, defaultConfig().limits.maxDurationMs),
    },
    failure: { defaultDecision: "BLOCK" },
    audit: { enabled: false },
  }
}
