import * as RpcModule from "@opencode/plugin/rpc"
import { defineRpcCompat } from "./compat.ts"

export const AUTO_TITLE_RPC_ID = "opencode-auto-title"

const emptyInput = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const

const customSchema = {
  type: "object",
  properties: {
    url: { type: "string" },
    model: { type: "string" },
    reasoningEffort: { type: "string", enum: ["off", "low", "medium", "high"] },
  },
  required: ["url", "model", "reasoningEffort"],
  additionalProperties: false,
} as const

const optionsSchema = {
  type: "object",
  properties: {
    mode: { type: "string", enum: ["local", "custom"] },
    enabled: { type: "boolean" },
    includeChildren: { type: "boolean" },
    autoUpdate: { type: "boolean" },
    custom: customSchema,
  },
  required: ["mode", "enabled", "includeChildren", "autoUpdate", "custom"],
  additionalProperties: false,
} as const

const optionsOutputSchema = {
  type: "object",
  properties: { options: optionsSchema },
  required: ["options"],
  additionalProperties: false,
} as const

const apiKeyStateSchema = {
  type: "object",
  properties: { apiKeySet: { type: "boolean" } },
  required: ["apiKeySet"],
  additionalProperties: false,
} as const

const sessionStatusSchema = {
  type: "string",
  enum: ["auto", "manual", "untracked", "untitled"],
} as const

const sessionItemSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    parentID: { type: "string" },
    status: sessionStatusSchema,
    autoTitle: { type: "string" },
    updatedAt: { type: "integer", minimum: 0 },
  },
  required: ["id", "title", "parentID", "status", "autoTitle", "updatedAt"],
  additionalProperties: false,
} as const

const decisionActionSchema = {
  type: "string",
  enum: ["renamed", "kept", "failed"],
} as const

const decisionModeSchema = {
  type: "string",
  enum: ["local", "custom"],
} as const

const decisionItemSchema = {
  type: "object",
  properties: {
    id: { type: "string" },
    time: { type: "integer", minimum: 0 },
    sessionID: { type: "string" },
    previousTitle: { type: "string" },
    title: { type: "string" },
    action: decisionActionSchema,
    mode: decisionModeSchema,
    model: { type: "string" },
    reason: { type: "string" },
  },
  required: ["id", "time", "sessionID", "previousTitle", "title", "action", "mode", "model", "reason"],
  additionalProperties: false,
} as const

const usageRangeSchema = {
  type: "string",
  enum: ["today", "last7", "last30", "all"],
} as const

const usageOutputSchema = {
  type: "object",
  properties: {
    range: usageRangeSchema,
    requests: { type: "integer", minimum: 0 },
    successes: { type: "integer", minimum: 0 },
    failures: { type: "integer", minimum: 0 },
    inputTokens: { type: "integer", minimum: 0 },
    outputTokens: { type: "integer", minimum: 0 },
    totalTokens: { type: "integer", minimum: 0 },
    estimatedRequests: { type: "integer", minimum: 0 },
    estimated: { type: "boolean" },
  },
  required: [
    "range",
    "requests",
    "successes",
    "failures",
    "inputTokens",
    "outputTokens",
    "totalTokens",
    "estimatedRequests",
    "estimated",
  ],
  additionalProperties: false,
} as const

export const AutoTitleRpc = defineRpcCompat(RpcModule, {
  id: AUTO_TITLE_RPC_ID,
  methods: {
    getConfig: {
      input: emptyInput,
      output: {
        type: "object",
        properties: {
          options: optionsSchema,
          saved: { type: "boolean" },
          apiKeySet: { type: "boolean" },
        },
        required: ["options", "saved", "apiKeySet"],
        additionalProperties: false,
      },
    },
    setApiKey: {
      input: {
        type: "object",
        properties: { apiKey: { type: "string", maxLength: 2560 } },
        required: ["apiKey"],
        additionalProperties: false,
      },
      output: apiKeyStateSchema,
    },
    updateConfig: {
      input: {
        type: "object",
        properties: { options: optionsSchema },
        required: ["options"],
        additionalProperties: false,
      },
      output: optionsOutputSchema,
    },
    resetConfig: {
      input: emptyInput,
      output: optionsOutputSchema,
    },
    previewTitle: {
      input: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          mode: { type: "string", enum: ["local", "custom"] },
          action: { type: "string", enum: ["title", "error"] },
          before: { type: "string" },
          title: { type: "string" },
          icon: { type: "string" },
          subject: { type: "string" },
          goal: { type: "string" },
          error: { type: "string" },
          model: { type: "string" },
          latencyMs: { type: "integer", minimum: 0 },
        },
        required: ["mode", "action", "before", "title", "icon", "subject", "goal", "error", "model", "latencyMs"],
        additionalProperties: false,
      },
    },
    normalizeSession: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" } },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["title", "keep", "error"] },
          title: { type: "string" },
          error: { type: "string" },
        },
        required: ["action", "title", "error"],
        additionalProperties: false,
      },
    },
    listSessions: {
      input: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1, maximum: 50 },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          sessions: {
            type: "array",
            items: sessionItemSchema,
          },
        },
        required: ["sessions"],
        additionalProperties: false,
      },
    },
    getUsage: {
      input: {
        type: "object",
        properties: { range: usageRangeSchema },
        required: ["range"],
        additionalProperties: false,
      },
      output: usageOutputSchema,
    },
    listDecisions: {
      input: {
        type: "object",
        properties: {
          limit: { type: "integer", minimum: 1, maximum: 50 },
          offset: { type: "integer", minimum: 0 },
        },
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          decisions: {
            type: "array",
            items: decisionItemSchema,
          },
          total: { type: "integer", minimum: 0 },
          offset: { type: "integer", minimum: 0 },
          hasMore: { type: "boolean" },
        },
        required: ["decisions", "total", "offset", "hasMore"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
