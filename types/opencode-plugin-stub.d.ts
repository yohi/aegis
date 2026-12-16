// Minimal type declarations for the OpenCode V2.5.1 Promise Plugin SDK.
// The real types are provided by the OpenCode host at runtime; this stub is
// used only for local type checking and unit tests.

declare module "@opencode/plugin" {
  export interface ToolExecuteAfterEvent {
    readonly status: "completed" | "error"
    readonly tool: string
    readonly sessionID?: string
    readonly agent?: string
    result?: {
      output?: unknown
      content?: unknown
      metadata?: unknown
    }
    error?: {
      message?: string
      details?: unknown
    }
  }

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
    readonly rpc: {
      register(definition: unknown, handlers: Record<string, never>): Promise<{
        events: {
          emit(name: string, data: unknown): Promise<void>
        }
      }>
    }
  }

  export interface Plugin {
    readonly id: string
    readonly setup: (context: PluginContext) => Promise<void> | void
  }

  export function define(plugin: Plugin): Plugin
}

declare module "@opencode/plugin/tui" {
  export namespace Plugin {
    interface Context {
      readonly client: {
        rpc(definition: unknown): {
          events: {
            on(name: string, handler: (event: { data: unknown }) => void): () => void
          }
        }
      }
      readonly ui: {
        readonly toast: {
          show(options: {
            readonly title?: string
            readonly message: string
            readonly variant?: "info" | "success" | "warning" | "error"
            readonly sessionID?: string
          }): void
        }
      }
    }
    interface Definition {
      readonly id: string
      readonly setup: (context: Context) => (() => void) | void
    }
  }
}
