// Minimal type declarations for the OpenCode V2.5.1 Promise Plugin SDK.
// The real types are provided by the OpenCode host at runtime; this stub is
// used only for local type checking and unit tests.

declare module "@opencode/plugin" {
  export interface ToolExecuteAfterCompleted {
    status: "completed"
    tool: string
    result: {
      output?: unknown
      content?: unknown
      metadata?: unknown
    }
  }

  export interface ToolExecuteAfterError {
    status: "error"
    tool: string
    error: {
      message?: string
      details?: unknown
    }
  }

  export type ToolExecuteAfterEvent =
    | ToolExecuteAfterCompleted
    | ToolExecuteAfterError

  export interface SessionHttpRequestEvent {
    readonly sessionID: string
    readonly agent: string
    readonly model: string
    readonly kind: string
    request: Request
    response?: Response
  }

  export interface ToolDomain {
    hook: <Name extends "execute.after" | "execute.before" | "inspect" | "transform">(
      name: Name,
      callback: (event: ToolExecuteAfterEvent) => Promise<void> | void,
    ) => Promise<void>
  }

  export interface SessionDomain {
    hook: <Name extends "http.request" | "http.response" | "experimental.ws.send" | "experimental.ws.receive">(
      name: Name,
      callback: (event: SessionHttpRequestEvent) => Promise<void> | void,
    ) => Promise<void>
  }

  export interface PluginOptions {
    [key: string]: unknown
  }

  export interface PluginContext {
    readonly options: PluginOptions
    readonly tool: ToolDomain
    readonly session: SessionDomain
  }

  export interface Plugin {
    readonly id: string
    readonly setup: (context: PluginContext) => Promise<void> | void
  }

  export function define(plugin: Plugin): Plugin
}
