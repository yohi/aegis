import { unsafeRegex } from "../utils/regex"

export interface FieldRule {
  readonly id: string
  readonly category: string
  readonly pattern: RegExp
  readonly description: string
}

export interface CredentialRule {
  readonly id: string
  readonly category: string
  readonly pattern: RegExp
  readonly description: string
}

function field(name: string, category: string, description: string): FieldRule {
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9_])${name}(?:[^A-Za-z0-9_]|$)`, "i")
  if (unsafeRegex(pattern)) throw new Error(`unsafe field rule: ${name}`)
  return { id: `field:${name}`, category, pattern, description }
}

function credential(category: string, pattern: string, description: string): CredentialRule {
  const re = new RegExp(pattern, "i")
  if (unsafeRegex(re)) throw new Error(`unsafe credential rule: ${category}`)
  return { id: `credential:${category}`, category, pattern: re, description }
}

export const SENSITIVE_FIELD_RULES: readonly FieldRule[] = [
  field("password", "password", "Field name suggests a password"),
  field("passwd", "password", "Field name suggests a password"),
  field("pwd", "password", "Field name suggests a password"),
  field("pass", "password", "Field name suggests a password"),
  field("secret", "secret", "Field name suggests a secret value"),
  field("token", "token", "Field name suggests a token"),
  field("access_token", "token", "Field name suggests an access token"),
  field("refresh_token", "token", "Field name suggests a refresh token"),
  field("api_key", "api-key", "Field name suggests an API key"),
  field("apikey", "api-key", "Field name suggests an API key"),
  field("authorization", "authorization", "Field name suggests authorization data"),
  field("auth", "authorization", "Field name suggests authorization data"),
  field("cookie", "cookie", "Field name suggests a cookie"),
  field("session", "session", "Field name suggests session data"),
  field("session_token", "session", "Field name suggests a session token"),
  field("private_key", "private-key", "Field name suggests a private key"),
  field("privatekey", "private-key", "Field name suggests a private key"),
  field("aws_access_key_id", "aws-credential", "Field name suggests an AWS access key"),
  field("aws_secret_access_key", "aws-credential", "Field name suggests an AWS secret key"),
  field("github_token", "github-token", "Field name suggests a GitHub token"),
  field("database_url", "database-credential", "Field name suggests a database connection credential"),
  field("connection_string", "database-credential", "Field name suggests a database connection credential"),
  field("email", "email", "Field name suggests an email address"),
]

export const CREDENTIAL_RULES: readonly CredentialRule[] = [
  credential("jwt", "eyJ[A-Za-z0-9_-]*\\.eyJ[A-Za-z0-9_-]*\\.[A-Za-z0-9_-]*", "JSON Web Token"),
  credential("aws-access-key", "\\bAKIA[0-9A-Z]{16}\\b", "AWS access key ID"),
  credential(
    "github-token",
    "\\bgh[pousr]_[A-Za-z0-9_]{36}\\b",
    "GitHub personal access token",
  ),
  credential("email", "\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b", "Email address"),
  credential(
    "synthetic-canary",
    "\\bAEGIS_FAKE_[A-Z0-9_-]{6,}\\b",
    "Synthetic secret canary used in Aegis tests",
  ),
]

export function fieldRuleForKey(key: string): FieldRule | undefined {
  for (const rule of SENSITIVE_FIELD_RULES) {
    if (rule.pattern.test(key)) return rule
  }
  return undefined
}

/**
 * Content-scanning variants of the credential rules, compiled with the global
 * flag. Non-global rules would only replace the first match per string, which
 * would leave later secret occurrences in the value intact.
 */
export const CONTENT_RULES: readonly CredentialRule[] = CREDENTIAL_RULES.map((rule) => ({
  ...rule,
  pattern: new RegExp(rule.pattern.source, "gi"),
}))
