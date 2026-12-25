import { checkDeadline, type InspectContext } from "./context"

/**
 * Positive recognition of a few common non-JSON notations.
 *
 * A match is returned only when one grammar consumes the whole candidate and
 * at least one token cannot occur in JSON. A failed JSON parse is never
 * evidence. The caller must still run the structured inspection on `value`
 * and check `names`; recognition alone does not make a span safe.
 */
export interface NonJsonMatch {
  readonly end: number
  /** Keys and scalars in the shape the structured inspection expects. */
  readonly value: unknown
  /** Labels that act as field names or headers. */
  readonly names: readonly string[]
}

type Decode = (raw: string) => string | undefined

const IDENTIFIER = /[A-Za-z_$][\w$]*/y
const NAME = /(?:[A-Za-z_$]|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]{1,64}\})(?:[\w$]|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]{1,64}\})*/y
const EXPRESSION = /[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/y
const NUMBER = /[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w$.])/y
const PYTHON_CONSTANTS = new Set(["True", "False", "None"])
// A comment that could hold a field, an assignment or structured data is not
// skipped, so its container fails to match.
const PLAIN_COMMENT = /\/\/[^\r\n{}[\]"'\x60:=]{0,1024}(?=[\r\n])|\/\*[^{}[\]"'\x60:=/]{0,1024}\*\//y
const TYPE_KEYWORD = /(?:string|number|boolean|bigint|symbol|unknown|any|never|void|object|null|undefined|true|false)(?![\w$.])/y
const TYPE_NAME = /[A-Z][\w$]*(?:\.[A-Z][\w$]*)*/y
const MAX_LINE = 1024
const MAX_NAME = 128

export function matchNonJson(
  text: string, start: number, limit: number, ctx: InspectContext, depth: number, decode: Decode,
): NonJsonMatch | undefined {
  if (text[start] === "[") {
    const line = matchWikiLink(text, start, limit) ?? matchShellTest(text, start, limit)
    if (line) return line
  } else {
    const expansion = matchDefaultExpansion(text, start, limit)
    if (expansion) return expansion
    const graph = matchDotBody(text, start, limit, ctx, depth, decode)
    if (graph) return graph
  }
  return matchLiteral(text, start, limit, ctx, depth, decode) ??
    (text[start] === "{" ? matchTypeBody(text, start, limit, ctx, depth, decode) : undefined)
}

/** `${NAME:-default}` or `{env:NAME:-default}` on one line. A default that
 * opens a quote or a nested structure does not match. The name acts as the field
 * name of the default.
 */
function matchDefaultExpansion(text: string, start: number, limit: number): NonJsonMatch | undefined {
  const line = text.slice(start, Math.min(limit, start + MAX_LINE))
  const match = /^\{(env:)?([A-Za-z_]\w{0,127}):-([^{}[\]"'\x60\\\r\n]*)\}/.exec(line)
  if (!match || (!match[1] && text[start - 1] !== "$")) return undefined
  const [found, , name, fallback] = match
  return { end: start + found.length, value: { [name]: fallback }, names: [name] }
}

/** The current line up to index, with its line break. Bounded, so candidates on
 * one very long line stay linear; a cut line has no recognizable start.
 */
function lineBefore(text: string, index: number): string {
  const from = Math.max(0, index - MAX_LINE)
  const before = text.slice(from, index)
  const lineBreak = before.lastIndexOf("\n")
  if (lineBreak >= 0) return before.slice(lineBreak)
  return from === 0 ? before : ""
}

/** Shared cursor. Every method returns undefined instead of guessing. */
class Cursor {
  private steps = 0
  /** Current number when the start line has a file-listing prefix like `12: `. */
  private line: number | undefined
  /** End of the last consumed token, before any skipped space. */
  tokenEnd: number

  constructor(
    readonly text: string, public index: number, private readonly limit: number,
    private readonly ctx: InspectContext, private readonly decode: Decode,
  ) {
    this.tokenEnd = index
    const prefix = /(?:^|\n)(\d{1,9}): [^\n]*$/.exec(lineBefore(text, index))
    this.line = prefix ? Number(prefix[1]) : undefined
  }

  private consume(end: number): void {
    this.index = end
    this.tokenEnd = end
  }

  /** Skips a line break and, in a numbered listing, exactly the next number. */
  private skipLineBreak(): void {
    this.index++
    if (this.line === undefined) return
    const prefix = `${this.line + 1}: `
    if (this.text.startsWith(prefix, this.index) && this.index + prefix.length <= this.limit) {
      this.index += prefix.length
      this.line++
    } else this.line = undefined
  }

  peek(): string | undefined {
    if ((this.steps++ & 255) === 0) checkDeadline(this.ctx)
    while (this.index < this.limit) {
      if (this.text[this.index] === "\n") {
        this.skipLineBreak()
        continue
      }
      if (/[\t\r ]/.test(this.text[this.index])) {
        this.index++
        continue
      }
      if (this.text[this.index] !== "/") break
      PLAIN_COMMENT.lastIndex = this.index
      const comment = PLAIN_COMMENT.exec(this.text)?.[0]
      if (comment === undefined || this.index + comment.length > this.limit) break
      this.index += comment.length
    }
    return this.index < this.limit ? this.text[this.index] : undefined
  }

  take(token: string): boolean {
    if (this.peek() === undefined || !this.text.startsWith(token, this.index) ||
      this.index + token.length > this.limit) return false
    this.consume(this.index + token.length)
    return true
  }

  match(pattern: RegExp): string | undefined {
    if (this.peek() === undefined) return undefined
    pattern.lastIndex = this.index
    const found = pattern.exec(this.text)?.[0]
    if (found === undefined || this.index + found.length > this.limit) return undefined
    this.consume(this.index + found.length)
    return found
  }

  /** Reads an identifier used as a field name and decodes its escapes, so rules
   * and duplicate checks see the real name. Other code points do not match.
   */
  name(): string | undefined {
    const raw = this.match(NAME)
    if (raw === undefined || !raw.includes("\\")) return raw
    const decoded = this.decode(raw)
    return decoded !== undefined && /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(decoded) ? decoded : undefined
  }

  /** Reads one single-line quoted string and decodes its escapes. */
  quoted(): string | undefined {
    const quote = this.peek()
    if (quote !== "'" && quote !== '"') return undefined
    const from = this.index + 1
    for (let end = from; end < this.limit; end++) {
      if ((end & 4095) === 0) checkDeadline(this.ctx)
      const ch = this.text[end]
      if (ch === "\\") end++
      else if (ch === "\n" || ch === "\r") return undefined
      else if (ch === quote) {
        this.consume(end + 1)
        return this.decode(this.text.slice(from, end))
      }
    }
    return undefined
  }
}

const FAILED = Symbol("failed")

/** JavaScript/Python object and array literals without computed content. */
function matchLiteral(
  text: string, start: number, limit: number, ctx: InspectContext, depth: number, decode: Decode,
): NonJsonMatch | undefined {
  const cursor = new Cursor(text, start, limit, ctx, decode)
  const names: string[] = []
  let evidence = false

  const container = (level: number): unknown => {
    // Leave over-depth input to the strict path, which reports DEPTH_LIMIT.
    if (level + depth > ctx.maxDepth) return FAILED
    if (cursor.take("[")) {
      const items: unknown[] = []
      while (!cursor.take("]")) {
        const item = value(level)
        if (item === FAILED) return FAILED
        // A label in an array can head a column of otherwise opaque values.
        if (typeof item === "string") {
          if (item.length > MAX_NAME) return FAILED
          names.push(item)
        }
        items.push(item)
        if (!cursor.take(",") && cursor.peek() !== "]") return FAILED
      }
      return items
    }
    if (!cursor.take("{")) return FAILED
    const fields = new Map<string, unknown>()
    while (!cursor.take("}")) {
      const key = fieldName()
      if (key === undefined || key.length > MAX_NAME || fields.has(key) || !cursor.take(":")) return FAILED
      const item = value(level)
      if (item === FAILED) return FAILED
      names.push(key)
      fields.set(key, item)
      if (!cursor.take(",") && cursor.peek() !== "}") return FAILED
    }
    return Object.fromEntries(fields)
  }

  const fieldName = (): string | undefined => {
    const ch = cursor.peek()
    if (ch === '"') return cursor.quoted()
    evidence = true
    if (ch === "'") return cursor.quoted()
    if (ch !== undefined && /[\d+-]/.test(ch)) {
      const number = cursor.match(NUMBER)
      return number === undefined ? undefined : String(Number(number))
    }
    return cursor.name()
  }

  const value = (level: number): unknown => {
    const ch = cursor.peek()
    if (ch === "{" || ch === "[") return container(level + 1)
    if (ch === "'" || ch === '"') {
      if (ch === "'") evidence = true
      return cursor.quoted() ?? FAILED
    }
    const number = cursor.match(NUMBER)
    if (number !== undefined) return number
    // Expressions stay opaque strings so field and content rules still apply.
    const expression = cursor.match(EXPRESSION)
    if (expression === undefined) return FAILED
    if (PYTHON_CONSTANTS.has(expression)) evidence = true
    return expression
  }

  const parsed = container(1)
  return parsed === FAILED || !evidence ? undefined : { end: cursor.index, value: parsed, names }
}

/** A TypeScript type body. Members need a separator or a line break, and lower
 * case names must be type keywords, so loose values do not match.
 */
function matchTypeBody(
  text: string, start: number, limit: number, ctx: InspectContext, depth: number, decode: Decode,
): NonJsonMatch | undefined {
  const cursor = new Cursor(text, start, limit, ctx, decode)
  const names: string[] = []
  let evidence = false

  const body = (level: number): unknown => {
    if (level + depth > ctx.maxDepth || !cursor.take("{")) return FAILED
    const fields = new Map<string, unknown>()
    while (!cursor.take("}")) {
      let key = cursor.peek() === '"' || cursor.peek() === "'" ? cursor.quoted() : cursor.name()
      if (key === "readonly" && cursor.peek() !== ":" && cursor.peek() !== "?") key = cursor.name()
      cursor.take("?")
      if (key === undefined || key.length > MAX_NAME || fields.has(key) || !cursor.take(":")) return FAILED
      const item = union(level)
      if (item === FAILED) return FAILED
      names.push(key)
      fields.set(key, item)
      const end = cursor.tokenEnd
      if (!cursor.take(",") && !cursor.take(";") && cursor.peek() !== "}" &&
        !/[\r\n]/.test(text.slice(end, cursor.index))) return FAILED
    }
    return Object.fromEntries(fields)
  }

  const union = (level: number): unknown => {
    if (level + depth > ctx.maxDepth) return FAILED
    cursor.take("|")
    const items: unknown[] = []
    do {
      const item = primary(level)
      if (item === FAILED) return FAILED
      items.push(item)
    } while (cursor.take("|") || cursor.take("&"))
    return items.length === 1 ? items[0] : items
  }

  const primary = (level: number): unknown => {
    let item: unknown
    const ch = cursor.peek()
    if (ch === "{") item = body(level + 1)
    else if (ch === "'" || ch === '"') item = cursor.quoted() ?? FAILED
    else if (cursor.take("(")) {
      item = union(level + 1)
      if (!cursor.take(")")) return FAILED
    } else {
      const keyword = cursor.match(TYPE_KEYWORD)
      // JSON shares these constants, so they prove nothing.
      if (keyword !== undefined && !/^(?:null|true|false)$/.test(keyword)) evidence = true
      item = keyword ?? cursor.match(NUMBER) ?? cursor.match(TYPE_NAME) ?? FAILED
      if (item !== FAILED && keyword === undefined && cursor.take("<")) {
        const parameters: unknown[] = [item]
        do {
          const parameter = union(level + 1)
          if (parameter === FAILED) return FAILED
          parameters.push(parameter)
        } while (cursor.take(","))
        if (!cursor.take(">")) return FAILED
        item = parameters
      }
    }
    while (item !== FAILED && cursor.take("[]")) evidence = true
    return item
  }

  const parsed = body(1)
  return parsed === FAILED || !evidence ? undefined : { end: cursor.index, value: parsed, names }
}

/** `[[label]]` or `[[target|label]]`; quotes, commas and colons do not match. */
function matchWikiLink(text: string, start: number, limit: number): NonJsonMatch | undefined {
  const label = String.raw`[\p{L}\p{N}_./#-](?:[\p{L}\p{N}_./# -]{0,126}[\p{L}\p{N}_./#-])?`
  const line = text.slice(start, Math.min(limit, start + MAX_LINE))
  const match = new RegExp(String.raw`^\[\[(${label})(?:\|(${label}))?\]\]`, "u").exec(line)
  // Numbers and JSON constants are valid nested arrays, not links.
  if (!match || !/\p{L}/u.test(match[1]) || /^(?:true|false|null|[\d.eE+-]+)$/.test(match[1])) return undefined
  const parts = [match[1], ...(match[2] ? [match[2]] : [])]
  return { end: start + match[0].length, value: parts, names: parts }
}

/** A single-line shell test in command position with a real test operator. */
function matchShellTest(text: string, start: number, limit: number): NonJsonMatch | undefined {
  const before = text.slice(Math.max(0, start - 256), start)
  if (!/(?:^(?:\d{1,9}:)?|[;&|(!\x60]|\b(?:if|elif|while|until|then|do|else))[\t ]*$/.test(before.slice(before.lastIndexOf("\n") + 1))) return undefined
  const line = text.slice(start, Math.min(limit, start + MAX_LINE)).split(/[\r\n]/, 1)[0]
  const double = line.startsWith("[[")
  const close = double ? "]]" : "]"
  const token = /[\t ]+("[^"'\\\x60(){}[\],]*"|'[^"'\\\x60(){}[\],]*'|&&|\|\||\]\]|[!=<>]=?|=~|(?:\$\{\w+\}|[\w$./:@%+*?~^-])+|\])/y
  token.lastIndex = double ? 2 : 1
  const operands: string[] = []
  let operator = false
  for (let match = token.exec(line); match; match = token.exec(line)) {
    const word = match[1]
    if (word === close) {
      if (!operator || operands.length === 0 || !/^(?:$|[\s;&|)\x60])/.test(line.slice(token.lastIndex))) return undefined
      const names = operands.flatMap((operand) => operand.match(/[A-Za-z_][\w.-]*/g) ?? [])
      return { end: start + token.lastIndex, value: operands, names: [...operands, ...names] }
    }
    if (/^(?:-[a-zA-Z]{1,2}|[!=<>]=?|=~)$/.test(word)) {
      if (word !== "!") operator = true
    } else if (/^\]+$/.test(word)) return undefined
    else if (word !== "&&" && word !== "||") operands.push(word.replace(/^(["'])(.*)\1$/, "$2"))
  }
  return undefined
}

/** Statements of a DOT graph whose header directly precedes the brace. */
function matchDotBody(
  text: string, start: number, limit: number, ctx: InspectContext, depth: number, decode: Decode,
): NonJsonMatch | undefined {
  const before = text.slice(Math.max(0, start - 256), start)
  if (!/(?:^|[\s;{}])(?:(?:di)?graph|subgraph)(?:[\t ]+(?:[A-Za-z_]\w{0,127}|"[^"\\\r\n]{1,128}"))?\s*$/.test(before)) return undefined
  const cursor = new Cursor(text, start, limit, ctx, decode)
  const values: unknown[] = []
  const names: string[] = []
  let evidence = false

  const identifier = (): string | undefined =>
    cursor.peek() === '"' ? cursor.quoted() : cursor.match(IDENTIFIER) ?? cursor.match(NUMBER)
  const attribute = (key: string): boolean => {
    const item = identifier()
    if (item === undefined) return false
    names.push(key)
    values.push({ [key]: item })
    return true
  }
  const node = (label: string): void => {
    // A sentence is a caption; a single word can act as a field name.
    if (!/\s/.test(label)) names.push(label)
    values.push(label)
  }
  const body = (level: number): boolean => {
    if (level + depth > ctx.maxDepth || !cursor.take("{")) return false
    while (!cursor.take("}")) {
      const label = identifier()
      if (label === undefined) return false
      if (label === "subgraph") {
        if (cursor.peek() !== "{") {
          const name = identifier()
          if (name === undefined) return false
          node(name)
        }
        if (!body(level + 1)) return false
      } else if (cursor.take("=")) {
        if (!attribute(label)) return false
      } else {
        node(label)
        while (cursor.take("->") || cursor.take("--")) {
          const target = identifier()
          if (target === undefined) return false
          evidence = true
          node(target)
        }
        if (cursor.take("[")) {
          evidence = true
          while (!cursor.take("]")) {
            const key = identifier()
            if (key === undefined || !cursor.take("=") || !attribute(key)) return false
            if (!cursor.take(",")) cursor.take(";")
          }
        }
      }
      cursor.take(";")
    }
    return true
  }
  return body(1) && evidence ? { end: cursor.index, value: values, names } : undefined
}
