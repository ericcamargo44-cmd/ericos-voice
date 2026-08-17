import { randomUUID } from "node:crypto";

import { z } from "zod";

import { recordToolRun } from "../db/repository.js";
import {
  getRegisteredTool,
  type ToolAccess,
  type ToolDefinition,
} from "./registry.js";

export class ToolNotFoundError extends Error {
  constructor(toolName: string) {
    super(`Unknown tool: ${toolName}`);
    this.name = "ToolNotFoundError";
  }
}

export class ToolValidationError extends Error {
  readonly details: unknown;

  constructor(details: unknown) {
    super("The tool input was invalid.");
    this.name = "ToolValidationError";
    this.details = details;
  }
}

export type ExecutedToolResult = {
  tool: string;
  access: ToolAccess;
  approvalRequired: boolean;
  result: unknown;
};

function serializeForAudit(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify({
      serializationError: true,
    });
  }
}

function getErrorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[A-Z0-9_]{1,100}$/.test(code)) {
      return code;
    }
  }

  if (error instanceof Error && error.name) {
    return error.name.slice(0, 100);
  }

  return "UNKNOWN_TOOL_ERROR";
}

function applyAuditProjection(
  projector: ((value: unknown) => unknown) | undefined,
  value: unknown,
) {
  if (!projector) {
    return value;
  }

  try {
    return projector(value);
  } catch {
    return {
      projectionError: true,
    };
  }
}

export type ToolAuditWriter = typeof recordToolRun;

export async function executeToolDefinition(
  definition: ToolDefinition,
  rawInput: unknown,
  source = "voice",
  writeAudit: ToolAuditWriter = recordToolRun,
): Promise<ExecutedToolResult> {
  const parsedInput =
    definition.inputSchema.safeParse(rawInput);

  if (!parsedInput.success) {
    throw new ToolValidationError(
      z.treeifyError(parsedInput.error),
    );
  }

  const runId = randomUUID();
  const startedAt = new Date();
  const startedTime = performance.now();

  try {
    const result = await definition.execute(
      parsedInput.data,
    );

    const completedAt = new Date();
    const durationMs = Math.round(
      performance.now() - startedTime,
    );

    writeAudit({
      id: runId,
      toolName: definition.name,
      access: definition.access,
      approvalRequired:
        definition.approvalRequired,
      source,
      status: "success",
      inputJson: serializeForAudit(
        applyAuditProjection(
          definition.auditInput,
          parsedInput.data,
        ),
      ),
      outputJson: serializeForAudit(
        applyAuditProjection(
          definition.auditOutput,
          result,
        ),
      ),
      durationMs,
      startedAt,
      completedAt,
    });

    return {
      tool: definition.name,
      access: definition.access,
      approvalRequired:
        definition.approvalRequired,
      result,
    };
  } catch (error) {
    const completedAt = new Date();
    const durationMs = Math.round(
      performance.now() - startedTime,
    );

    writeAudit({
      id: runId,
      toolName: definition.name,
      access: definition.access,
      approvalRequired:
        definition.approvalRequired,
      source,
      status: "error",
      inputJson: serializeForAudit(
        applyAuditProjection(
          definition.auditInput,
          parsedInput.data,
        ),
      ),
      errorMessage: getErrorMessage(error),
      durationMs,
      startedAt,
      completedAt,
    });

    throw error;
  }
}

export async function executeRegisteredTool(
  toolName: string,
  rawInput: unknown,
  source = "voice",
): Promise<ExecutedToolResult> {
  const definition = getRegisteredTool(toolName);

  if (!definition) {
    throw new ToolNotFoundError(toolName);
  }

  return executeToolDefinition(
    definition,
    rawInput,
    source,
  );
}
