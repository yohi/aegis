export type Inspection<T = unknown> = {
  status: "clean" | "redacted" | "blocked"
  value: T
  findings: number
}

const REDACTED = "[AEGIS REDACTED]"
const blocked = "[AEGIS BLOCKED: inspection failed]"
const sensitiveKey = /(?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|email|e-mail|ssn)/i
const credential = /["']?\b(?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\b["']?\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;|]+)/gi
const email = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
const fakeCredential = /\bAEGIS_FAKE_[A-Z0-9_-]{6,}\b/g

export function inspectToolResult(result: unknown): Inspection {
  try {
    const findings = { count: 0 }
    const value = walk(result, undefined, findings)
    return { status: findings.count ? "redacted" : "clean", value, findings: findings.count }
  } catch {
    return { status: "blocked", value: blocked, findings: 0 }
  }
}

export function inspectPayload(text: string, options: { maxBytes?: number } = {}): Inspection<string> {
  const maxBytes = options.maxBytes ?? 256 * 1024
  if (new TextEncoder().encode(text).byteLength > maxBytes) return { status: "blocked", value: blocked, findings: 0 }

  try {
    const findings = { count: 0 }
    let output = text
    const trimmed = text.trim()

    if (trimmed.includes("\n") && trimmed.split("\n").every((line) => !line.trim() || line.trimStart().startsWith("{"))) {
      output = trimmed.split("\n").map((line) => {
        if (!line.trim()) return line
        try {
          return JSON.stringify(walk(JSON.parse(line), undefined, findings))
        } catch {
          throw new Error("invalid JSONL")
        }
      }).join("\n")
    } else if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        output = JSON.stringify(walk(JSON.parse(text), undefined, findings))
      } catch {
        return { status: "blocked", value: blocked, findings: 0 }
      }
    } else {
      output = text.replace(credential, () => {
        findings.count++
        return `credential=${REDACTED}`
      })
      output = output.replace(email, () => {
        findings.count++
        return REDACTED
      })
      output = output.replace(fakeCredential, () => {
        findings.count++
        return REDACTED
      })
      const first = output.split(/\r?\n/, 1)[0] ?? ""
      const delimiter = first.includes("|") ? "|" : first.includes(",") ? "," : undefined
      if (delimiter) {
        const headers = first.split(delimiter).map((cell) => cell.trim().replace(/^["']|["']$/g, ""))
        const indexes = headers.flatMap((header, index) => sensitiveKey.test(header) ? [index] : [])
        if (indexes.length) {
          output = output.split(/\r?\n/).map((line, lineNumber) => {
            if (lineNumber === 0) return line
            const cells = line.split(delimiter)
            for (const index of indexes) {
              if (cells[index]?.trim()) {
                cells[index] = REDACTED
                findings.count++
              }
            }
            return cells.join(delimiter)
          }).join("\n")
        }
      }
    }
    return { status: findings.count ? "redacted" : "clean", value: output, findings: findings.count }
  } catch {
    return { status: "blocked", value: blocked, findings: 0 }
  }
}

function walk(value: unknown, key: string | undefined, findings: { count: number }): unknown {
  if (key && sensitiveKey.test(key) && value !== null && value !== undefined && value !== "") {
    findings.count++
    return REDACTED
  }
  if (typeof value === "string") {
    return value
      .replace(credential, () => {
        findings.count++
        return `credential=${REDACTED}`
      })
      .replace(email, () => {
        findings.count++
        return REDACTED
      })
      .replace(fakeCredential, () => {
        findings.count++
        return REDACTED
      })
  }
  if (Array.isArray(value)) return value.map((item) => walk(item, key, findings))
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name, findings)]))
  }
  return value
}
