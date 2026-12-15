import { appendFileSync } from "node:fs"

export function recordEvidence(hook: string, decision: string) {
  const path = process.env.AEGIS_EVIDENCE_PATH
  if (!path) return
  try {
    appendFileSync(path, `${JSON.stringify({ hook, decision })}\n`)
  } catch {
    // Evidence failure must not change the protection decision.
  }
}
