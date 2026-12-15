const groupQuantifier = String.raw`(?:[*+?]|\{\d+,?\d*\})`

export function unsafeRegex(pattern: string | RegExp): boolean {
  const source = typeof pattern === "string" ? pattern : pattern.source

  // Reject patterns where a group containing a quantifier is itself quantified.
  // This catches classic ReDoS shapes such as (a+)+, (a*)*, and (a+){100}.
  const quantifiedGroupInQuantifier = new RegExp(
    String.raw`\([^()]*${groupQuantifier}[^()]*\)${groupQuantifier}`,
  )
  if (quantifiedGroupInQuantifier.test(source)) return true

  // Reject nested quantified groups (e.g. ((a+)+)+).
  const nestedQuantifiedGroup = new RegExp(
    String.raw`\([^()]*\([^()]*${groupQuantifier}[^()]*\)[^()]*\)${groupQuantifier}`,
  )
  if (nestedQuantifiedGroup.test(source)) return true

  // Reject deeply nested groups that can amplify backtracking.
  let depth = 0
  let maxDepth = 0
  let inCharClass = false
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (inCharClass) {
      if (ch === "\\" && i + 1 < source.length) i++
      else if (ch === "]") inCharClass = false
      continue
    }
    if (ch === "[") {
      inCharClass = true
      continue
    }
    if (ch === "(" && (i === 0 || source[i - 1] !== "\\")) {
      depth++
      maxDepth = Math.max(maxDepth, depth)
    } else if (ch === ")" && (i === 0 || source[i - 1] !== "\\")) {
      depth--
    }
  }
  return maxDepth > 3
}

export function compilePattern(pattern: string): RegExp | undefined {
  try {
    const re = new RegExp(pattern, "gi")
    return unsafeRegex(re) ? undefined : re
  } catch {
    return undefined
  }
}
