import { randomUUID } from "node:crypto";

import OpenAI from "openai";
import { z } from "zod";
import type {
  ResponseInputItem,
  ResponseOutputItem,
} from "openai/resources/responses/responses";

import { executeRegisteredTool } from "../tools/executor.js";
import {
  listRegisteredToolDefinitions,
  type ToolDefinition,
} from "../tools/registry.js";
import { lunaInstructions } from "./instructions.js";

export const lunaTextInputSchema = z.object({
  text: z.string().trim().min(1).max(4_000),
}).strict();

type ResponsesClient = Pick<OpenAI, "responses">;

type TextTurnDependencies = {
  client?: ResponsesClient;
  model?: string;
  tools?: ToolDefinition[];
  executeTool?: typeof executeRegisteredTool;
  createOperationId?: () => string;
  now?: () => number;
  onDiagnostic?: (diagnostic: LunaTextTurnDiagnostic) => void;
};

export type LunaTextTurnDiagnostic = {
  outcome: "succeeded" | "failed";
  model: string;
  modelRequestCount: number;
  toolNames: string[];
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  errorName?: string;
  errorStatus?: number;
  errorCode?: string;
  errorType?: string;
};

export type LunaTextTurnResult = {
  reply: string;
  skill: "General" | "Morning Briefing" | "Workout Coach" |
    "Fitness Coach" | "Project Manager" | "Deep Analysis";
  analysisId?: string;
};

const maxModelTurns = 5;
const maxToolCalls = 8;

function getClient() {
  return new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    maxRetries: 0,
    timeout: 60_000,
  });
}

function toolSkill(name: string): LunaTextTurnResult["skill"] {
  if (name === "get_today_context") return "Morning Briefing";
  if (name === "run_deep_analysis") return "Deep Analysis";
  if (name === "run_fitness_coach_analysis") return "Fitness Coach";
  if (name.includes("project")) return "Project Manager";
  if (name.includes("workout") || name.includes("template") ||
      name.includes("progression") || name.includes("recovery") ||
      name.includes("exercise")) return "Workout Coach";
  return "General";
}

function safeToolOutput(value: unknown) {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({ ok: false, message: "Tool output was unavailable." });
  }
}

function analysisIdFrom(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  const id = (value as Record<string, unknown>).analysisId;
  return typeof id === "string" ? id : undefined;
}

export function createLunaTextTurnService(
  dependencies: TextTurnDependencies = {},
) {
  const definitions = dependencies.tools ?? listRegisteredToolDefinitions()
    .filter((definition) => !definition.approvalRequired);
  const definitionsByName = new Map(
    definitions.map((definition) => [definition.name, definition]),
  );
  const responseTools = definitions.map((definition) =>
    ({
      type: "function" as const,
      name: definition.name,
      description: definition.description,
      parameters: z.toJSONSchema(definition.inputSchema),
      strict: false,
    }));
  const executeTool = dependencies.executeTool ?? executeRegisteredTool;
  const createOperationId = dependencies.createOperationId ??
    (() => `text:${randomUUID()}`);
  const now = dependencies.now ?? Date.now;
  const onDiagnostic = dependencies.onDiagnostic ?? ((diagnostic) => {
    console.info("Luna text diagnostic:", JSON.stringify(diagnostic));
  });

  return async function runTextTurn(rawInput: unknown): Promise<LunaTextTurnResult> {
    const { text } = lunaTextInputSchema.parse(rawInput);
    const client = dependencies.client ?? getClient();
    const model = dependencies.model ?? process.env.LUNA_TEXT_MODEL ??
      process.env.ROUTER_MODEL ?? "gpt-5.6-luna";
    const startedAt = now();
    const input: ResponseInputItem[] = [{ role: "user", content: text }];
    let skill: LunaTextTurnResult["skill"] = "General";
    let analysisId: string | undefined;
    let toolCalls = 0;
    let modelRequestCount = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    const toolNames: string[] = [];

    for (let turn = 0; turn < maxModelTurns; turn += 1) {
      modelRequestCount += 1;
      let response;
      try {
        response = await client.responses.create({
          model,
          instructions: lunaInstructions,
          input,
          tools: responseTools,
          parallel_tool_calls: false,
          store: false,
        });
      } catch (error) {
        const providerError = error && typeof error === "object"
          ? error as Record<string, unknown>
          : {};
        onDiagnostic({
          outcome: "failed",
          model,
          modelRequestCount,
          toolNames,
          durationMs: Math.max(0, now() - startedAt),
          inputTokens,
          outputTokens,
          totalTokens,
          ...(error instanceof Error ? { errorName: error.name } : {}),
          ...(typeof providerError.status === "number"
            ? { errorStatus: providerError.status } : {}),
          ...(typeof providerError.code === "string"
            ? { errorCode: providerError.code } : {}),
          ...(typeof providerError.type === "string"
            ? { errorType: providerError.type } : {}),
        });
        throw error;
      }
      inputTokens += response.usage?.input_tokens ?? 0;
      outputTokens += response.usage?.output_tokens ?? 0;
      totalTokens += response.usage?.total_tokens ?? 0;
      const calls = response.output.filter(
        (item): item is Extract<ResponseOutputItem, { type: "function_call" }> =>
          item.type === "function_call",
      );

      if (calls.length === 0) {
        const reply = response.output_text.trim();
        if (!reply) throw new Error("Luna returned no text response.");
        onDiagnostic({
          outcome: "succeeded",
          model,
          modelRequestCount,
          toolNames,
          durationMs: Math.max(0, now() - startedAt),
          inputTokens,
          outputTokens,
          totalTokens,
        });
        return { reply, skill, ...(analysisId ? { analysisId } : {}) };
      }

      // The Responses API accepts prior output items as the next input when
      // store=false; the SDK's broad output union is slightly wider here.
      input.push(...response.output as unknown as ResponseInputItem[]);
      for (const call of calls) {
        toolCalls += 1;
        if (toolCalls > maxToolCalls) {
          throw new Error("Luna reached the tool-call safety limit.");
        }
        const definition = definitionsByName.get(call.name);
        if (!definition) throw new Error("Luna requested an unavailable tool.");

        let args: unknown;
        try {
          args = JSON.parse(call.arguments);
        } catch {
          args = {};
        }
        let parsed = definition.inputSchema.safeParse(args);
        if (args && typeof args === "object" && !Array.isArray(args)) {
          const serverOperation = definition.inputSchema.safeParse({
            ...(args as Record<string, unknown>),
            operationId: createOperationId(),
          });
          if (serverOperation.success) parsed = serverOperation;
        }
        if (!parsed.success) {
          input.push({
            type: "function_call_output",
            call_id: call.call_id,
            output: safeToolOutput({ ok: false, message: "The requested tool input was invalid." }),
          });
          continue;
        }

        const execution = await executeTool(call.name, parsed.data, "text");
        toolNames.push(call.name);
        skill = toolSkill(call.name);
        analysisId = analysisId ?? analysisIdFrom(execution.result);
        input.push({
          type: "function_call_output",
          call_id: call.call_id,
          output: safeToolOutput(execution.result),
        });
      }
    }

    throw new Error("Luna reached the response-turn safety limit.");
  };
}

export const runLunaTextTurn = createLunaTextTurnService();
