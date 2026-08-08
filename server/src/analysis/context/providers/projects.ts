import type {
  ContextProvider,
  ContextProviderRequest,
  ContextProviderResult,
  JsonValue,
} from "../types.js";
import {
  getActiveProjectsForContext,
} from "../../../db/repository.js";

export type ProjectContextRecord = ReturnType<
  typeof getActiveProjectsForContext
>[number];

export type ProjectContextSource = (
  limit: number,
) => ProjectContextRecord[];

function toProjectContext(
  record: ProjectContextRecord,
): JsonValue {
  return {
    id: record.id,
    name: record.name,
    objective: record.objective,
    status: record.status,
    currentMilestone: record.currentMilestone,
    nextAction: record.nextAction,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export class ProjectContextProvider implements ContextProvider {
  readonly name = "projects";
  readonly domains = ["projects"] as const;

  constructor(
    private readonly source: ProjectContextSource,
  ) {}

  getContext(
    request: ContextProviderRequest,
  ): ContextProviderResult {
    const records = this.source(request.maxRecords + 1);
    const selected = records.slice(0, request.maxRecords);

    return {
      items: selected.map((record) => ({
        data: toProjectContext(record),
        manifest: {
          provider: this.name,
          recordId: record.id,
          label: record.name,
        },
      })),
      truncated: records.length > selected.length,
    };
  }
}
