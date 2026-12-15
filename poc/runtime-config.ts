import { join } from "node:path"

export function createRuntimeConfig(providerURL: string, plugin: boolean, pocRoot: string) {
  return {
    plugins: plugin ? [join(pocRoot, "native-plugin")] : [],
    providers: {
      openai: {
        name: "Aegis Synthetic Mock",
        env: ["OPENAI_API_KEY"],
        settings: {
          baseURL: `${providerURL}/v1`,
          timeout: 20_000,
          headerTimeout: 10_000,
          chunkTimeout: 10_000,
        },
        models: {
          "aegis-mock-model": {
            name: "Aegis Mock Model",
            limit: { context: 32_768, output: 1_024 },
          },
        },
      },
    },
  }
}
