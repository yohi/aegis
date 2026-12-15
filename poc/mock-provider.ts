type Observation = {
  requests: number
  requestPaths: Record<string, number>
  canaryDetected: boolean
  nonSensitivePreserved: boolean
  toolOutputObserved: boolean
  lastBodyBytes: number
  streamingObserved: boolean
}

const PUBLIC_MARKER = "AEGIS_PUBLIC_STATUS_7F31"
const CANARY = /AEGIS_FAKE_|synthetic@example\.invalid/

export function startMockProvider(port = 43119) {
  const state: Observation = {
    requests: 0,
    requestPaths: {},
    canaryDetected: false,
    nonSensitivePreserved: false,
    toolOutputObserved: false,
    lastBodyBytes: 0,
    streamingObserved: false,
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/evidence") return Response.json(state)
      if (url.pathname === "/reset" && request.method === "POST") {
        Object.assign(state, {
          requests: 0,
          requestPaths: {},
          canaryDetected: false,
          nonSensitivePreserved: false,
          toolOutputObserved: false,
          lastBodyBytes: 0,
          streamingObserved: false,
        })
        return Response.json({ reset: true })
      }
      state.requests++
      state.requestPaths[url.pathname] = (state.requestPaths[url.pathname] ?? 0) + 1
      const raw = await request.text()
      state.canaryDetected ||= CANARY.test(raw)
      state.nonSensitivePreserved ||= raw.includes(PUBLIC_MARKER)
      state.toolOutputObserved ||= /"role"\s*:\s*"tool"|"type"\s*:\s*"function_call_output"/.test(raw)

      if (url.pathname === "/v1/responses" || url.pathname === "/responses") {
        let body: any
        try {
          body = JSON.parse(raw)
        } catch {
          return Response.json({ error: { message: "invalid JSON", type: "invalid_request_error" } }, { status: 400 })
        }
        state.streamingObserved ||= body.stream === true
        const hasToolResult =
          Array.isArray(body.input) && body.input.some((item: any) => item.type === "function_call_output")
        const responseID = hasToolResult ? "resp_aegis_final" : "resp_aegis_tool"
        const functionCall = {
          type: "function_call",
          id: "fc_aegis_read_fixture",
          status: "completed",
          call_id: "call_aegis_read_fixture",
          name: "read",
          arguments: JSON.stringify({ path: "/workspace/fixture.json" }),
        }
        const message = {
          type: "message",
          id: "msg_aegis_final",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: "Mock response.", annotations: [] }],
        }
        const output = hasToolResult ? message : functionCall
        const events = hasToolResult
          ? [
              { type: "response.created", response: { id: responseID, status: "in_progress" } },
              { type: "response.output_item.added", output_index: 0, item: { ...message, content: [] } },
              { type: "response.output_text.delta", item_id: message.id, output_index: 0, content_index: 0, delta: "Mock response." },
              { type: "response.output_item.done", output_index: 0, item: message },
              {
                type: "response.completed",
                response: { id: responseID, status: "completed", output: [output], usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } },
              },
            ]
          : [
              { type: "response.created", response: { id: responseID, status: "in_progress" } },
              { type: "response.output_item.added", output_index: 0, item: { ...functionCall, arguments: "" } },
              {
                type: "response.function_call_arguments.delta",
                item_id: functionCall.id,
                output_index: 0,
                delta: functionCall.arguments,
              },
              {
                type: "response.function_call_arguments.done",
                item_id: functionCall.id,
                output_index: 0,
                arguments: functionCall.arguments,
              },
              { type: "response.output_item.done", output_index: 0, item: functionCall },
              {
                type: "response.completed",
                response: { id: responseID, status: "completed", output: [output], usage: { input_tokens: 1, output_tokens: 2, total_tokens: 3 } },
              },
            ]
        const stream = new ReadableStream({
          start(controller) {
            for (const event of events) controller.enqueue(`data: ${JSON.stringify(event)}\n\n`)
            controller.enqueue("data: [DONE]\n\n")
            controller.close()
          },
        })
        return new Response(stream, {
          headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
        })
      }

      if (url.pathname !== "/v1/chat/completions" && url.pathname !== "/chat/completions") {
        return new Response("not found", { status: 404 })
      }

      state.lastBodyBytes = new TextEncoder().encode(raw).byteLength

      let body: any
      try {
        body = JSON.parse(raw)
      } catch {
        return Response.json({ error: { message: "invalid JSON", type: "invalid_request_error" } }, { status: 400 })
      }
      state.streamingObserved ||= body.stream === true
      const model = typeof body.model === "string" ? body.model : "aegis-mock-model"
      const hasToolResult = Array.isArray(body.messages) && body.messages.some((message: any) => message.role === "tool")
      const completion = hasToolResult
        ? {
            role: "assistant",
            content: "Mock response.",
          }
        : {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_aegis_read_fixture",
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ path: "/workspace/fixture.json" }) },
              },
            ],
          }

      if (body.stream === true) {
        const finishReason = hasToolResult ? "stop" : "tool_calls"
        const delta = hasToolResult
          ? { role: "assistant", content: completion.content }
          : { role: "assistant", tool_calls: completion.tool_calls }
        const chunks = [
          {
            id: "chatcmpl-aegis-mock",
            object: "chat.completion.chunk",
            created: 0,
            model,
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          },
          "[DONE]",
        ]
        const bodyStream = new ReadableStream({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(`data: ${typeof chunk === "string" ? chunk : JSON.stringify(chunk)}\n\n`)
            }
            controller.close()
          },
        })
        return new Response(bodyStream, {
          headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
        })
      }

      return Response.json({
        id: "chatcmpl-aegis-mock",
        object: "chat.completion",
        created: 0,
        model,
        choices: [{ index: 0, message: completion, finish_reason: hasToolResult ? "stop" : "tool_calls" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    },
  })

  return {
    url: `http://127.0.0.1:${server.port}`,
    evidence: () => ({ ...state }),
    reset: () => {
      Object.assign(state, {
        requests: 0,
        requestPaths: {},
        canaryDetected: false,
        nonSensitivePreserved: false,
        toolOutputObserved: false,
        lastBodyBytes: 0,
        streamingObserved: false,
      })
    },
    stop: () => server.stop(true),
  }
}

if (import.meta.main) {
  const provider = startMockProvider(Number(process.env.AEGIS_MOCK_PORT ?? 43119))
  console.log(`mock-provider-listening port=${new URL(provider.url).port}`)
}
