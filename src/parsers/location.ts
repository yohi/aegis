/**
 * Describes where in a request body inspection failed, using only fixed words,
 * array indices and validated tool names. No value or unknown key is copied.
 */
export type SafeLocation = {
  readonly path: string
  readonly items?: number
  readonly role?: string
  readonly type?: string
  readonly tool?: string
}

export type Trail = (string | number)[]

const MAX_SEGMENTS = 16
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/
const KEYS = new Set([
  "additionalProperties", "args", "arguments", "choices", "content", "contents", "data", "default",
  "description", "enum", "examples", "function", "functionCall", "functionResponse", "input",
  "input_schema", "instructions", "items", "messages", "metadata", "name", "output", "parameters",
  "parts", "prompt", "properties", "reasoning", "reasoning_content", "reasoning_details", "required",
  "response", "result", "role", "summary", "system", "systemInstruction", "text", "thinking", "title",
  "tool_calls", "tools", "type", "value",
])
const ROLES = new Set(["system", "user", "assistant", "tool", "developer", "model", "function"])
const TYPES = new Set([
  "text", "input_text", "output_text", "summary_text", "tool_use", "tool_result", "function_call",
  "function_call_output", "function", "message", "reasoning", "thinking", "image", "input_image",
  "file", "input_file",
])
const CALL_BLOCKS = new Set(["tool_use", "function_call"])
const CALL_KEYS = new Set(["function", "functionCall", "functionResponse"])

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function word(value: unknown, vocabulary: ReadonlySet<string>): string | undefined {
  return typeof value === "string" && vocabulary.has(value) ? value : undefined
}

function renderPath(trail: Trail): string {
  let path = ""
  for (const segment of trail.slice(0, MAX_SEGMENTS)) {
    if (typeof segment === "number") path += `[${segment}]`
    else path += `${path ? "." : ""}${KEYS.has(segment) ? segment : "*"}`
  }
  return trail.length > MAX_SEGMENTS ? `${path}.*` : path
}

/** Finds the name of the tool call that a tool result answers. */
function calledToolName(root: Record<string, unknown>, callID: string): unknown {
  for (const list of [root.messages, root.input]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const entry = record(item)
      if (!entry) continue
      const calls = [entry,
        ...(Array.isArray(entry.content) ? entry.content : []),
        ...(Array.isArray(entry.tool_calls) ? entry.tool_calls : [])]
      for (const value of calls) {
        const call = record(value)
        if (!call || (call.id !== callID && call.call_id !== callID)) continue
        const name = call.name ?? record(call.function)?.name
        if (name !== undefined) return name
      }
    }
  }
  return undefined
}

export function describeLocation(
  root: unknown,
  trail: Trail,
  isSafeName: (name: string) => boolean,
): SafeLocation | undefined {
  if (trail.length === 0) return undefined
  const body = record(root)
  const [first, second] = trail
  const list = body && typeof first === "string" && typeof second === "number" ? body[first] : undefined

  let role: string | undefined
  let type: string | undefined
  let name: unknown
  let callID: unknown
  let current: unknown = root
  for (let index = 0; index < trail.length; index++) {
    current = (current as Record<string | number, unknown> | undefined)?.[trail[index]!]
    const node = record(current)
    if (!node) continue
    role = word(node.role, ROLES) ?? role
    type = word(node.type, TYPES) ?? type
    callID = node.tool_call_id ?? node.tool_use_id ?? node.call_id ?? callID
    const namesACall = CALL_BLOCKS.has(node.type as string) ||
      CALL_KEYS.has(trail[index] as string) || (first === "tools" && index === 1)
    if (namesACall) name = node.name ?? name
  }
  if (name === undefined && body && typeof callID === "string") name = calledToolName(body, callID)
  const tool = typeof name === "string" && TOOL_NAME.test(name) && isSafeName(name) ? name : undefined

  return {
    path: renderPath(trail),
    ...(Array.isArray(list) ? { items: list.length } : {}),
    ...(role ? { role } : {}),
    ...(type ? { type } : {}),
    ...(tool ? { tool } : {}),
  }
}
