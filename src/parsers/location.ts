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

function isEnvelopeCall(trail: Trail, index: number, node: Record<string, unknown>): boolean {
  const messageBlock = trail[0] === "messages" && typeof trail[1] === "number" &&
    trail[2] === "content" && typeof trail[3] === "number" && index === 3
  const responseInput = trail[0] === "input" && typeof trail[1] === "number" && index === 1
  const toolDefinition = trail[0] === "tools" && typeof trail[1] === "number"
  const openAIFunction = trail[0] === "messages" && typeof trail[1] === "number" &&
    trail[2] === "tool_calls" && typeof trail[3] === "number" &&
    trail[4] === "function" && index === 4
  const definedFunction = toolDefinition && trail[2] === "function" && index === 2
  const geminiFunction = trail[0] === "contents" && typeof trail[1] === "number" &&
    trail[2] === "parts" && typeof trail[3] === "number" && index === 4 &&
    (trail[4] === "functionCall" || trail[4] === "functionResponse")

  return (CALL_BLOCKS.has(node.type as string) && (messageBlock || responseInput)) ||
    (CALL_KEYS.has(trail[index] as string) && (openAIFunction || definedFunction || geminiFunction)) ||
    (toolDefinition && index === 1)
}

/** True when `node[name]` at `trail` is what the model passed to a tool it called.
 * Only the exact positions of each request format count.
 */
export function isToolArguments(trail: Trail, node: object, name: string): boolean {
  const { type } = node as Record<string, unknown>
  const at = (...shape: readonly (string | null)[]) => trail.length === shape.length &&
    shape.every((part, i) => part === null ? typeof trail[i] === "number" : trail[i] === part)
  if (name === "arguments") {
    return (type === "function_call" && at("input", null)) || at("messages", null, "tool_calls", null, "function")
  }
  if (name === "input") {
    return (type === "custom_tool_call" && at("input", null)) ||
      (type === "tool_use" && at("messages", null, "content", null))
  }
  return name === "args" && (at("contents", null, "parts", null, "functionCall") ||
    at("request", "contents", null, "parts", null, "functionCall"))
}

function isEnvelopeCallResult(trail: Trail, index: number, node: Record<string, unknown>): boolean {
  const toolMessage = trail[0] === "messages" && typeof trail[1] === "number" && index === 1 &&
    node.role === "tool"
  const messageBlock = trail[0] === "messages" && typeof trail[1] === "number" &&
    trail[2] === "content" && typeof trail[3] === "number" && index === 3 &&
    node.type === "tool_result"
  const responseInput = trail[0] === "input" && typeof trail[1] === "number" && index === 1 &&
    node.type === "function_call_output"
  return toolMessage || messageBlock || responseInput
}

/** One index, or one name with the separator before it. */
const SEGMENT = /\[(?:0|[1-9][0-9]{0,8})\]|\.?(\*|[A-Za-z_]+)/y

/** True only for a path that `renderPath` can write, including its truncation mark. */
export function isLocationPath(path: string): boolean {
  let position = 0
  let count = 0
  let last = ""
  while (position < path.length) {
    SEGMENT.lastIndex = position
    const match = SEGMENT.exec(path)
    if (!match) return false
    const [segment, name] = match
    // A name follows a dot everywhere except at the start.
    if (name !== undefined && (segment.startsWith(".") !== position > 0 || (name !== "*" && !KEYS.has(name)))) {
      return false
    }
    position += segment.length
    count += 1
    last = segment
  }
  return count > 0 && (count <= MAX_SEGMENTS || (count === MAX_SEGMENTS + 1 && last === ".*"))
}

export const isLocationRole = (value: string): boolean => ROLES.has(value)
export const isLocationType = (value: string): boolean => TYPES.has(value)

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

/** A tool name as found in the body, with the keys that lead to it. */
type FoundName = { readonly value: unknown; readonly keys: readonly string[] }

/** Finds the name of the tool call that a tool result answers. */
function calledToolName(root: Record<string, unknown>, callID: string): FoundName | undefined {
  for (const key of ["messages", "input"]) {
    const list = root[key]
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const entry = record(item)
      if (!entry) continue
      const calls: [unknown, string[], "direct" | "function"][] = []
      if (key === "input" && entry.type === "function_call") {
        calls.push([entry, [key], "direct"])
      }
      const content = entry.content
      if (Array.isArray(content)) {
        for (const value of content) {
          const part = record(value)
          if (part && (part.type === "tool_use" || part.type === "function_call")) {
            calls.push([value, [key, "content"], "direct"])
          }
        }
      }
      const toolCalls = entry.tool_calls
      if (Array.isArray(toolCalls)) {
        for (const value of toolCalls) {
          const call = record(value)
          if (record(call?.function)?.name != null) calls.push([value, [key, "tool_calls"], "function"])
        }
      }
      for (const [value, keys, nameSource] of calls) {
        const call = record(value)
        if (!call || (call.id !== callID && call.call_id !== callID)) continue
        if (nameSource === "function") {
          const name = record(call.function)?.name
          if (name != null) return { value: name, keys: [...keys, "function", "name"] }
          continue
        }
        if (call.name != null) return { value: call.name, keys: [...keys, "name"] }
      }
    }
  }
  return undefined
}

export function describeLocation(
  root: unknown,
  trail: Trail,
  isSafeName: (name: string, keys: readonly string[]) => boolean,
): SafeLocation | undefined {
  if (trail.length === 0) return undefined
  const body = record(root)
  const [first, second] = trail
  const list = body && typeof first === "string" && typeof second === "number" ? body[first] : undefined

  let role: string | undefined
  let type: string | undefined
  let found: FoundName | undefined
  const keys: string[] = []
  let callID: unknown
  let current: unknown = root
  for (let index = 0; index < trail.length; index++) {
    const segment = trail[index]!
    if (typeof segment === "string") keys.push(segment)
    current = (current as Record<string | number, unknown> | undefined)?.[segment]
    const node = record(current)
    if (!node) continue
    role = word(node.role, ROLES) ?? role
    type = word(node.type, TYPES) ?? type
    if (isEnvelopeCallResult(trail, index, node)) {
      callID = node.tool_call_id ?? node.tool_use_id ?? node.call_id ?? callID
    }
    if (!found && isEnvelopeCall(trail, index, node) && node.name != null) {
      found = { value: node.name, keys: [...keys, "name"] }
    }
  }
  if (!found && body && typeof callID === "string") found = calledToolName(body, callID)
  const name = found?.value
  const tool = typeof name === "string" && TOOL_NAME.test(name) && isSafeName(name, found!.keys) ? name : undefined

  return {
    path: renderPath(trail),
    ...(Array.isArray(list) ? { items: list.length } : {}),
    ...(role ? { role } : {}),
    ...(type ? { type } : {}),
    ...(tool ? { tool } : {}),
  }
}
