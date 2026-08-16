import { createHash } from "node:crypto";

import {
  desc,
  eq,
} from "drizzle-orm";

import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  workoutRecoveryOperations,
  workoutSessions,
} from "../db/schema.js";
import {
  evaluateTemplateProgression,
} from "./progressionService.js";
import {
  defaultRecoveryPolicy,
  evaluateRecoveryAwareProgressionInputSchema,
  updateWorkoutRecoveryCheckinInputSchema,
  type EvaluateRecoveryAwareProgressionInput,
  type RecoverySignals,
  type UpdateWorkoutRecoveryCheckinInput,
} from "./recoveryContracts.js";
import {
  evaluateRecovery,
  overlayRecoveryOnProgression,
} from "./recoveryEngine.js";

export type RecoveryErrorCode =
  | "NO_ACTIVE_WORKOUT"
  | "MULTIPLE_ACTIVE_WORKOUTS"
  | "RECOVERY_OPERATION_CONFLICT"
  | "RECOVERY_SESSION_MISSING";

export class RecoveryError extends Error {
  readonly code: RecoveryErrorCode;

  constructor(code: RecoveryErrorCode, message: string) {
    super(message);
    this.name = "RecoveryError";
    this.code = code;
  }
}

type DatabaseReader = Pick<EricOSDatabase, "select">;

function requestHash(value: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(value))
    .digest("hex");
}

function getActiveRows(database: DatabaseReader) {
  return database.select()
    .from(workoutSessions)
    .where(eq(workoutSessions.status, "in_progress"))
    .orderBy(desc(workoutSessions.createdAt), desc(workoutSessions.id))
    .limit(2)
    .all();
}

function getActiveRow(database: DatabaseReader) {
  const active = getActiveRows(database);

  if (active.length > 1) {
    throw new RecoveryError(
      "MULTIPLE_ACTIVE_WORKOUTS",
      "EricOS found more than one active workout.",
    );
  }

  return active[0] ?? null;
}

function requireActiveRow(database: DatabaseReader) {
  const active = getActiveRow(database);

  if (!active) {
    throw new RecoveryError(
      "NO_ACTIVE_WORKOUT",
      "There is no active workout for a recovery check-in.",
    );
  }

  return active;
}

function readSession(
  sessionId: string,
  database: DatabaseReader,
) {
  return database.select()
    .from(workoutSessions)
    .where(eq(workoutSessions.id, sessionId))
    .limit(1)
    .all()[0] ?? null;
}

function recoverySignals(
  session: typeof workoutSessions.$inferSelect,
): RecoverySignals {
  return {
    readiness: session.readiness,
    energyBefore: session.energyBefore,
    sleepQuality: session.sleepQuality,
    sorenessLevel: session.sorenessLevel,
    painLevel: session.painLevel,
  };
}

function findOperation(
  operationId: string,
  database: DatabaseReader,
) {
  return database.select()
    .from(workoutRecoveryOperations)
    .where(eq(workoutRecoveryOperations.operationId, operationId))
    .limit(1)
    .all()[0] ?? null;
}

const recoveryFieldNames = [
  "readiness",
  "energyBefore",
  "sleepQuality",
  "sorenessLevel",
  "painLevel",
  "sorenessNotes",
  "painNotes",
  "recoveryNotes",
] as const;

export function updateWorkoutRecoveryCheckin(
  input: UpdateWorkoutRecoveryCheckinInput,
  database: EricOSDatabase = getDatabase(),
  now: Date = new Date(),
) {
  const parsed = updateWorkoutRecoveryCheckinInputSchema.parse(input);
  const hash = requestHash(parsed);
  const fieldsUpdated = recoveryFieldNames.filter(
    (field) => parsed[field] !== undefined,
  );
  const result = database.transaction((transaction) => {
    const prior = findOperation(parsed.operationId, transaction);

    if (prior) {
      if (prior.requestHash !== hash) {
        throw new RecoveryError(
          "RECOVERY_OPERATION_CONFLICT",
          "The recovery operation ID was already used for different input.",
        );
      }

      return {
        duplicate: true,
        sessionId: prior.workoutSessionId,
      };
    }

    const active = requireActiveRow(transaction);
    const patch = Object.fromEntries(
      fieldsUpdated.map((field) => [field, parsed[field]]),
    );

    transaction.update(workoutSessions).set({
      ...patch,
      updatedAt: now,
    }).where(eq(workoutSessions.id, active.id)).run();
    transaction.insert(workoutRecoveryOperations).values({
      operationId: parsed.operationId,
      workoutSessionId: active.id,
      requestHash: hash,
      createdAt: now,
    }).run();

    return {
      duplicate: false,
      sessionId: active.id,
    };
  }, { behavior: "immediate" });
  const session = readSession(result.sessionId, database);

  if (!session) {
    throw new RecoveryError(
      "RECOVERY_SESSION_MISSING",
      "The recovery check-in session could not be read.",
    );
  }

  return {
    ok: true as const,
    action: result.duplicate
      ? "recovery_checkin_already_updated"
      : "recovery_checkin_updated",
    duplicate: result.duplicate,
    changed: !result.duplicate,
    fieldsUpdated,
    sessionPerformedAt: session.performedAt.toISOString(),
    signals: recoverySignals(session),
  };
}

export type CurrentWorkoutRecoveryEvaluation =
  | {
      active: false;
      state: "NO_ACTIVE_WORKOUT";
      sessionPerformedAt: null;
      evaluation: null;
    }
  | {
      active: true;
      state: "ACTIVE_WORKOUT";
      sessionPerformedAt: string;
      evaluation: ReturnType<typeof evaluateRecovery>;
    };

export function evaluateCurrentWorkoutReadiness(
  database: EricOSDatabase = getDatabase(),
): CurrentWorkoutRecoveryEvaluation {
  const active = getActiveRow(database);

  if (!active) {
    return {
      active: false,
      state: "NO_ACTIVE_WORKOUT",
      sessionPerformedAt: null,
      evaluation: null,
    };
  }

  return {
    active: true,
    state: "ACTIVE_WORKOUT",
    sessionPerformedAt: active.performedAt.toISOString(),
    evaluation: evaluateRecovery(
      recoverySignals(active),
      defaultRecoveryPolicy,
    ),
  };
}

export function evaluateRecoveryAwareProgression(
  input: EvaluateRecoveryAwareProgressionInput,
  database: EricOSDatabase = getDatabase(),
) {
  const parsed = evaluateRecoveryAwareProgressionInputSchema.parse(input);
  const performance = evaluateTemplateProgression({
    templateName: parsed.templateName,
    exerciseName: parsed.exerciseName,
    historyLimit: parsed.historyLimit,
  }, database);
  const recovery = evaluateCurrentWorkoutReadiness(database);
  const overlay = overlayRecoveryOnProgression(
    performance.decision,
    recovery.active
      ? recovery.evaluation.decision
      : "NO_ACTIVE_WORKOUT",
  );

  return {
    performance,
    recovery,
    ...overlay,
  };
}
