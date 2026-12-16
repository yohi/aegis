const string = { type: "string" } as const
const nonNegativeInteger = { type: "integer", minimum: 0, maximum: 1_000_000 } as const
const nonNegativeSafeInteger = { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER } as const

export const GuardRpc = {
  id: "aegis.guard",
  methods: {},
  events: {
    guard: {
      schema: {
        type: "object",
        additionalProperties: false,
        required: [
          "eventID",
          "timestamp",
          "boundary",
          "mode",
          "inspectionStatus",
          "decision",
          "action",
          "findings",
        ],
        properties: {
          eventID: string,
          timestamp: { type: "string", format: "date-time" },
          boundary: { enum: ["tool", "http", "ws"] },
          mode: { const: "ENFORCE" },
          inspectionStatus: { enum: ["complete", "failed"] },
          decision: { enum: ["ALLOW", "REDACT", "BLOCK"] },
          action: { enum: ["allow", "redact", "block"] },
          reason: {
            enum: [
              "HTTP_BODY_SIZE_LIMIT", "HTTP_OUTPUT_SIZE_LIMIT", "HTTP_BODY_READ_TIMEOUT", "INVALID_UTF8",
              "INPUT_SIZE_LIMIT", "WORK_BUDGET_LIMIT", "DEPTH_LIMIT", "DEADLINE",
              "HTTP_JSON_PARSE_FAILED", "HTTP_JSONL_PARSE_FAILED", "NESTED_JSON_PARSE_FAILED",
              "NESTED_JSONL_PARSE_FAILED", "AMBIGUOUS_STRUCTURED_TEXT", "TABLE_PARSE_FAILED",
              "POLICY_BLOCK", "DATABASE_ALLOWLIST", "UNKNOWN_SOURCE", "INTERNAL_ERROR",
            ],
          },
          category: { enum: ["credential", "policy", "allowlist", "inspection-failure", "other"] },
          findings: nonNegativeInteger,
          observedBytes: nonNegativeSafeInteger,
          limitBytes: nonNegativeSafeInteger,
          sessionID: { type: "string", pattern: "^ses_[A-Za-z0-9]{8,64}$" },
          tool: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$" },
          agent: { type: "string", pattern: "^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$" },
          executionKind: { enum: ["primary", "compaction", "title", "generate"] },
        },
      },
    },
  },
} as const
