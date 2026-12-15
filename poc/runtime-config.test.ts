import { expect, test } from "bun:test"
import { createRuntimeConfig } from "./runtime-config.ts"

test("builds the v2.5.1 provider catalog config for the loopback mock only", () => {
  const config = createRuntimeConfig("http://127.0.0.1:43119", true, "/aegis/poc")
  expect(config.providers.openai.settings.baseURL).toBe("http://127.0.0.1:43119/v1")
  expect(config.providers.openai.models["aegis-mock-model"].name).toBe("Aegis Mock Model")
  expect(config.plugins).toEqual(["/aegis/poc/native-plugin"])
  expect(config.provider).toBeUndefined()
  expect(JSON.stringify(config)).not.toContain("AEGIS_DUMMY_NOT_A_CREDENTIAL")
})
