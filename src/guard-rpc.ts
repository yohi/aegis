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
        "applicationStatus",
      ],
        properties: {
          eventID: string,
          timestamp: { type: "string", format: "date-time" },
          boundary: { enum: ["tool", "http", "ws"] },
          mode: { const: "ENFORCE" },
          inspectionStatus: { enum: ["complete", "failed", "not_inspected", "unknown"] },
          applicationStatus: { enum: ["applied", "fallback_applied", "host_stopped", "failed", "unknown"] },
          decision: { enum: ["ALLOW", "REDACT", "BLOCK"] },
          action: { enum: ["allow", "redact", "block"] },
          reason: {
            enum: [
              "HTTP_BODY_SIZE_LIMIT", "HTTP_OUTPUT_SIZE_LIMIT", "HTTP_BODY_READ_TIMEOUT", "INVALID_UTF8", "AUDIT_WRITE_FAILED",
              "INPUT_SIZE_LIMIT", "WORK_BUDGET_LIMIT", "DEPTH_LIMIT", "DEADLINE",
              "HTTP_JSON_PARSE_FAILED", "HTTP_JSONL_PARSE_FAILED", "NESTED_JSON_PARSE_FAILED",
              "NESTED_JSONL_PARSE_FAILED", "AMBIGUOUS_STRUCTURED_TEXT", "TABLE_PARSE_FAILED",
              "POLICY_BLOCK", "DATABASE_ALLOWLIST", "UNKNOWN_SOURCE", "INTERNAL_ERROR",
            ],
          },
          applicationReason: {
            enum: [
              "REDACT_APPLY_FAILED", "BLOCK_APPLY_FAILED", "REQUEST_APPLY_FAILED",
              "OUTPUT_SIZE_LIMIT", "AUDIT_WRITE_FAILED", "DIAGNOSTIC_APPLY_FAILED", "FINAL_STATE_UNVERIFIED",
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
          ruleCode: {
            enum: [
              "BUILTIN_FIELD_RULE", "BUILTIN_CONTENT_PATTERN", "CONFIGURED_FIELD_RULE",
              "CONFIGURED_PATH_RULE", "CUSTOM_PATTERN", "DATABASE_ALLOWLIST",
              "FORMAT_INSPECTION", "RESOURCE_LIMIT",
            ],
          },
        },
        allOf: [
          {
            if: {
              properties: { applicationStatus: { enum: ["failed", "unknown"] } },
              required: ["applicationStatus"],
            },
            then: { not: { required: ["action"] } },
          },
          {
            if: {
              properties: { applicationStatus: { const: "failed" } },
              required: ["applicationStatus"],
            },
            then: {
              required: ["applicationReason"],
              properties: {
                applicationReason: { enum: ["BLOCK_APPLY_FAILED", "REQUEST_APPLY_FAILED", "DIAGNOSTIC_APPLY_FAILED"] },
              },
            },
          },
          {
            if: {
              properties: { applicationStatus: { const: "unknown" } },
              required: ["applicationStatus"],
            },
            then: {
              required: ["applicationReason"],
              properties: { applicationReason: { const: "FINAL_STATE_UNVERIFIED" } },
            },
          },
          {
            if: {
              properties: { applicationStatus: { const: "applied" } },
              required: ["applicationStatus"],
            },
            then: { required: ["action"] },
          },
          {
            if: {
              properties: { applicationStatus: { const: "fallback_applied" } },
              required: ["applicationStatus"],
            },
            then: {
              required: ["action", "applicationReason"],
              properties: {
                action: { const: "block" },
                applicationReason: {
                  enum: ["REDACT_APPLY_FAILED", "BLOCK_APPLY_FAILED", "REQUEST_APPLY_FAILED", "DIAGNOSTIC_APPLY_FAILED", "AUDIT_WRITE_FAILED"],
                },
              },
            },
          },
          {
            if: {
              properties: { applicationStatus: { const: "host_stopped" } },
              required: ["applicationStatus"],
            },
            then: {
              required: ["action", "applicationReason"],
              properties: {
                action: { const: "block" },
                applicationReason: { const: "BLOCK_APPLY_FAILED" },
              },
            },
          },
          {
            if: { properties: { action: { const: "allow" } }, required: ["action"] },
            then: {
              properties: { decision: { const: "ALLOW" }, applicationStatus: { const: "applied" } },
              required: ["decision", "applicationStatus"],
            },
          },
          {
            if: { properties: { action: { const: "redact" } }, required: ["action"] },
            then: {
              properties: { decision: { const: "REDACT" }, applicationStatus: { const: "applied" } },
              required: ["decision", "applicationStatus"],
            },
          },
          {
            if: { required: ["findings"] },
            then: { required: ["decision"] },
          },
        ],
      },
    },
  },
} as const
