// Minimal type declarations for the OpenCode V2.5.1 Promise Plugin SDK.
// The real types are provided by the OpenCode host at runtime; this stub is
// used only for local type checking and unit tests.

declare namespace OpenCodePluginStub {
  type PortableRpcDefinition = {
    readonly id: string
    readonly methods: Readonly<Record<string, {
      readonly input: unknown
      readonly output: unknown
    }>> & { readonly events?: never }
    readonly events: Readonly<Record<string, { readonly schema: unknown }>>
  }

  type RpcHandlers<Definition extends PortableRpcDefinition> = {
    readonly [Name in keyof Definition["methods"]]: (
      input: unknown,
      context: {
        readonly signal: AbortSignal
        readonly error: (name: string, message: string, data?: unknown) => unknown
      },
    ) => Promise<unknown>
  }

  type RpcClient<Definition extends PortableRpcDefinition> = {
    readonly [Name in keyof Definition["methods"]]: (input: unknown) => Promise<unknown>
  } & {
    readonly events: {
      on<Name extends keyof Definition["events"] & string>(
        name: Name,
        handler: (event: {
          readonly type: string
          readonly data: unknown
          readonly location: unknown
        }) => Promise<void> | void,
        options?: { readonly signal?: AbortSignal },
      ): () => void
  }
}
}

declare module "@opencode/plugin" {
  export namespace Plugin {
    export interface Context {
      readonly options: Readonly<Record<string, unknown>>
      readonly location?: { readonly directory: string }
      readonly tool: {
        readonly hook: <Name extends "execute.before" | "execute.after">(
          name: Name,
          callback: (event: import("@opencode/plugin/promise/tool").ToolHooks[Name]) => Promise<void> | void,
        ) => Promise<unknown>
      }
      readonly session: {
        readonly hook: (
          name: "http.request",
          callback: (event: import("@opencode/plugin/promise/session").SessionHttpRequest) => Promise<void> | void,
        ) => Promise<unknown>
      }
      readonly rpc: {
        register<const Definition extends OpenCodePluginStub.PortableRpcDefinition>(
          definition: Definition,
          handlers: OpenCodePluginStub.RpcHandlers<Definition>,
        ): Promise<{
          readonly dispose: () => Promise<void>
          readonly events: {
            emit(name: keyof Definition["events"] & string, data: unknown): Promise<void>
          }
        }>
      }
    }

    export interface Plugin {
      readonly id: string
      readonly setup: (context: Context) => Promise<void> | void
    }

    export function define(plugin: Plugin): Plugin
  }
}

declare module "@opencode/plugin/promise/session" {
  export interface SessionHttpRequest {
    readonly sessionID: string
    readonly agent: string
    readonly model: string
    readonly kind: string
    request: Request
    response?: Response
  }
}

declare module "@opencode/plugin/promise/tool" {
  export interface ToolHooks {
    readonly "execute.before": {
      tool: string
      readonly sessionID?: string
      readonly agent?: string
      readonly messageID?: string
      readonly id?: string
      input: unknown
    }
    readonly "execute.after":
      | {
          readonly status: "completed"
          readonly tool: string
          readonly sessionID?: string
          readonly agent?: string
          readonly messageID?: string
          readonly id?: string
          result: {
            output?: unknown
            content?: unknown
            metadata?: unknown
          }
        }
      | {
          readonly status: "error"
          readonly tool: string
          readonly sessionID?: string
          readonly agent?: string
          readonly messageID?: string
          readonly id?: string
          error: {
            message?: string
            details?: unknown
          }
        }
  }
}

declare module "@opencode/plugin/tui" {
  export type DialogSelectOption<Value> = {
    readonly title: string
    readonly value: Value
    readonly description?: string
  }

  export namespace Plugin {
    interface Context {
      readonly client: {
        rpc<Definition extends OpenCodePluginStub.PortableRpcDefinition>(
          definition: Definition,
        ): OpenCodePluginStub.RpcClient<Definition>
        readonly message: {
          list(
            input: {
              readonly sessionID: string
              readonly limit?: number
              readonly order?: "asc" | "desc"
              readonly cursor?: string
            },
            options?: { readonly signal?: AbortSignal },
          ): Promise<unknown>
        }
      }
      readonly data: {
        readonly session: {
          get(sessionID: string): unknown
          readonly message: {
            list(sessionID: string): readonly unknown[]
            get(sessionID: string, messageID: string): unknown
          }
        }
        /** Host session events; the subscription also ends with the plugin. */
        on(
          type: "session.tool.success" | "session.tool.failed" | "session.execution.failed" | "session.compaction.failed",
          handler: (event: { readonly type: string; readonly data: unknown }) => void,
        ): () => void
      }
      readonly keymap: {
        layer(factory: () => {
          readonly mode: "global"
          readonly commands: readonly {
            readonly id: string
            readonly title: string
            readonly description: string
            readonly enabled: boolean
            readonly palette: true
            readonly slash?: { readonly name: string; readonly arguments?: true }
            readonly run: (input?: string, event?: unknown) => void | Promise<void>
          }[]
        }): void
      }
      readonly renderer: {
        isOsc52Supported(): boolean
        copyToClipboardOSC52(text: string): boolean
      }
      readonly ui: {
        readonly router: {
          current(): { readonly type: string; readonly sessionID?: string }
        }
        readonly dialog: {
          alert(options: { readonly title: string; readonly message: string }): Promise<void>
          select<Value>(options: {
            readonly title: string
            readonly placeholder?: string
            readonly options: readonly DialogSelectOption<Value>[]
            readonly current?: Value
            readonly search?: (
              query: string,
              options: readonly DialogSelectOption<Value>[],
            ) => readonly DialogSelectOption<Value>[]
            readonly actions?: readonly {
              readonly bind: string
              readonly title: string
              readonly onTrigger: (value: Value) => void
            }[]
          }): Promise<Value | undefined>
          set(options: { readonly size?: "medium" | "large" | "xlarge" }): void
          clear(): void
        }
        readonly toast: {
          show(options: {
            readonly title?: string
            readonly message: string
            readonly variant?: "info" | "success" | "warning" | "error"
            readonly duration?: number
            readonly sessionID?: string
          }): void
        }
      }
    }
    interface Definition {
      readonly id: string
      readonly setup: (context: Context) => Promise<(() => void) | void> | (() => void) | void
    }
  }
}
