import { REDACTED } from "./markers"
import { checkDeadline, scanContent, type InspectContext } from "./context"

const SHELL_ASSIGNMENT = /\b(password|passwd|pwd|secret|token|api_key|apikey|authorization|auth|cookie|session|private_key)\s*=\s*(\S+)/gi

/**
 * Inspects plain text and shell output. Shell-style credentials in
 * assignments are replaced regardless of the key spelling; credential
 * patterns and configured custom patterns are redacted in place through the
 * shared content scanner.
 *
 * Returns the inspected text; findings are recorded into the shared counter
 * and the decision is derived by the caller.
 */
export function inspectShellText(text: string, ctx: InspectContext, findings: { count: number }): string {
  checkDeadline(ctx)
  let out = text

  out = out.replace(SHELL_ASSIGNMENT, (match, key) => {
    findings.count++
    return `${key}=${REDACTED}`
  })

  const scanned = scanContent(out, ctx)
  if (scanned.findings > 0) findings.count += scanned.findings
  return scanned.value
}
