import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";

import { createDatabase } from "../src/db/client.js";
import {
  createLunaTextUsageLedger,
  getLunaTextUsageSummary,
  lunaTextStaleRunErrorCode,
} from "../src/db/lunaTextUsageRepository.js";
import {
  defaultLunaTextDailyRunLimit,
  defaultLunaTextDailyTokenLimit,
  defaultLunaTextMonthlyRunLimit,
  defaultLunaTextMonthlyTokenLimit,
  defaultLunaTextStaleRunMs,
  loadLunaTextConfig,
  type LunaTextConfig,
} from "../src/luna/config.js";
import {
  createLunaTextTurnService,
  LunaTextBudgetError,
  LunaTextDuplicateError,
} from "../src/luna/textTurn.js";
import { createTemporaryAnalysisDatabase } from "./support/temporaryAnalysisDatabase.js";

const fixedNow = new Date("2026-08-16T16:00:00.000Z");
const baseConfig: LunaTextConfig = {
  dailyRunLimit: 10,
  monthlyRunLimit: 100,
  dailyTokenLimit: 100_000,
  monthlyTokenLimit: 1_000_000,
  staleRunMs: 15 * 60_000,
  usageTimeZone: "America/New_York",
};

function response(output: unknown[], text: string, input: number, outputTokens: number) {
  return {
    output,
    output_text: text,
    usage: {
      input_tokens: input,
      output_tokens: outputTokens,
      total_tokens: input + outputTokens,
    },
  };
}

test("Luna text usage policy has explicit conservative defaults", () => {
  const config = loadLunaTextConfig({});
  assert.equal(config.dailyRunLimit, defaultLunaTextDailyRunLimit);
  assert.equal(config.monthlyRunLimit, defaultLunaTextMonthlyRunLimit);
  assert.equal(config.dailyTokenLimit, defaultLunaTextDailyTokenLimit);
  assert.equal(config.monthlyTokenLimit, defaultLunaTextMonthlyTokenLimit);
  assert.equal(config.staleRunMs, defaultLunaTextStaleRunMs);
  assert.throws(() => loadLunaTextConfig({
    LUNA_TEXT_DAILY_RUN_LIMIT: "not-an-integer",
  }));
  assert.throws(() => loadLunaTextConfig({
    LUNA_TEXT_DAILY_RUN_LIMIT: "50",
    LUNA_TEXT_MONTHLY_RUN_LIMIT: "25",
  }));
});

test("stale running rows reconcile conservatively without losing known usage", () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const ledger = createLunaTextUsageLedger({
      database: temporary.database,
      config: baseConfig,
    });
    const stale = ledger.reserve({
      operationId: "fixture-stale-run",
      model: "fixture-luna",
      now: fixedNow,
    });
    assert.equal(stale.state, "reserved");
    assert.ok(stale.state === "reserved");
    ledger.recordUsage({
      runId: stale.runId,
      modelRequestCount: 1,
      inputTokens: 20,
      outputTokens: 5,
      totalTokens: 25,
      now: fixedNow,
    });

    const recoveryNow = new Date(
      fixedNow.getTime() + baseConfig.staleRunMs + 1,
    );
    assert.equal(ledger.reserve({
      operationId: "fixture-after-stale",
      model: "fixture-luna",
      now: recoveryNow,
    }).state, "reserved");

    const recovered = temporary.database.$client.prepare(`
      SELECT status, error_code AS errorCode,
             model_request_count AS modelRequestCount,
             total_tokens AS totalTokens, completed_at AS completedAt
      FROM luna_text_runs WHERE operation_id = ?
    `).get("fixture-stale-run") as Record<string, unknown>;
    assert.equal(recovered.status, "failed");
    assert.equal(recovered.errorCode, lunaTextStaleRunErrorCode);
    assert.equal(recovered.modelRequestCount, 1);
    assert.equal(recovered.totalTokens, 25);
    assert.equal(recovered.completedAt, recoveryNow.getTime());

    assert.equal(ledger.reserve({
      operationId: "fixture-fresh-running",
      model: "fixture-luna",
      now: recoveryNow,
    }).state, "reserved");
    const fresh = temporary.database.$client.prepare(`
      SELECT status FROM luna_text_runs WHERE operation_id = ?
    `).get("fixture-fresh-running") as { status: string };
    assert.equal(fresh.status, "running");
  } finally {
    temporary.close();
  }
});

test("stale rows age out of run windows instead of poisoning future budgets", () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const ledger = createLunaTextUsageLedger({
      database: temporary.database,
      config: {
        ...baseConfig,
        dailyRunLimit: 1,
        monthlyRunLimit: 1,
      },
    });
    assert.equal(ledger.reserve({
      operationId: "fixture-old-stale",
      model: "fixture-luna",
      now: fixedNow,
    }).state, "reserved");
    assert.equal(ledger.reserve({
      operationId: "fixture-next-month",
      model: "fixture-luna",
      now: new Date("2026-09-01T16:00:00.000Z"),
    }).state, "reserved");
  } finally {
    temporary.close();
  }
});

test("daily and monthly run ceilings reserve atomically across database handles", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const secondDatabase = createDatabase(temporary.databasePath);
  try {
    const config = { ...baseConfig, dailyRunLimit: 1, monthlyRunLimit: 2 };
    const first = createLunaTextUsageLedger({ database: temporary.database, config });
    const second = createLunaTextUsageLedger({ database: secondDatabase, config });
    const reservations = await Promise.all([
      Promise.resolve().then(() => first.reserve({
        operationId: "fixture-race-first", model: "fixture-luna", now: fixedNow,
      })),
      Promise.resolve().then(() => second.reserve({
        operationId: "fixture-race-second", model: "fixture-luna", now: fixedNow,
      })),
    ]);
    assert.equal(reservations.filter((item) => item.state === "reserved").length, 1);
    const blocked = reservations.find((item) => item.state === "blocked");
    assert.equal(blocked?.state === "blocked" && blocked.violation.code,
      "LUNA_TEXT_DAILY_RUN_LIMIT_REACHED");

    const nextDay = new Date("2026-08-17T16:00:00.000Z");
    assert.equal(second.reserve({
      operationId: "fixture-next-day", model: "fixture-luna", now: nextDay,
    }).state, "reserved");
    const monthlyBlocked = first.reserve({
      operationId: "fixture-monthly-block", model: "fixture-luna",
      now: new Date("2026-08-18T16:00:00.000Z"),
    });
    assert.equal(monthlyBlocked.state === "blocked" && monthlyBlocked.violation.code,
      "LUNA_TEXT_MONTHLY_RUN_LIMIT_REACHED");
  } finally {
    secondDatabase.$client.close();
    temporary.close();
  }
});

test("monthly run ceiling race permits only one final reservation", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const secondDatabase = createDatabase(temporary.databasePath);
  try {
    const config = { ...baseConfig, dailyRunLimit: 10, monthlyRunLimit: 1 };
    const ledgers = [
      createLunaTextUsageLedger({ database: temporary.database, config }),
      createLunaTextUsageLedger({ database: secondDatabase, config }),
    ];
    const reservations = await Promise.all(ledgers.map((ledger, index) =>
      Promise.resolve().then(() => ledger.reserve({
        operationId: `fixture-month-race-${index}`,
        model: "fixture-luna",
        now: fixedNow,
      }))));
    assert.equal(reservations.filter((item) => item.state === "reserved").length, 1);
    assert.equal(reservations.filter((item) => item.state === "blocked" &&
      item.violation.code === "LUNA_TEXT_MONTHLY_RUN_LIMIT_REACHED").length, 1);
  } finally {
    secondDatabase.$client.close();
    temporary.close();
  }
});

test("token ceilings use persisted provider usage and survive a new database handle", () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const config = {
      ...baseConfig,
      dailyTokenLimit: 100,
      monthlyTokenLimit: 150,
    };
    const first = createLunaTextUsageLedger({ database: temporary.database, config });
    const reserved = first.reserve({
      operationId: "fixture-token-run", model: "fixture-luna", now: fixedNow,
    });
    assert.equal(reserved.state, "reserved");
    assert.ok(reserved.state === "reserved");
    first.recordUsage({
      runId: reserved.runId,
      modelRequestCount: 1,
      inputTokens: 80,
      outputTokens: 20,
      totalTokens: 100,
      now: fixedNow,
    });
    first.complete({ runId: reserved.runId, now: fixedNow });

    const restartedDatabase = createDatabase(temporary.databasePath);
    try {
      const restarted = createLunaTextUsageLedger({
        database: restartedDatabase,
        config,
      });
      const blocked = restarted.reserve({
        operationId: "fixture-after-restart", model: "fixture-luna", now: fixedNow,
      });
      assert.equal(blocked.state === "blocked" && blocked.violation.code,
        "LUNA_TEXT_DAILY_TOKEN_LIMIT_REACHED");
    } finally {
      restartedDatabase.$client.close();
    }
  } finally {
    temporary.close();
  }
});

test("monthly token ceiling applies across local calendar days", () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const config = {
      ...baseConfig,
      dailyTokenLimit: 100,
      monthlyTokenLimit: 100,
    };
    const ledger = createLunaTextUsageLedger({ database: temporary.database, config });
    const first = ledger.reserve({
      operationId: "fixture-month-token", model: "fixture-luna", now: fixedNow,
    });
    assert.equal(first.state, "reserved");
    assert.ok(first.state === "reserved");
    ledger.recordUsage({
      runId: first.runId,
      modelRequestCount: 1,
      inputTokens: 90,
      outputTokens: 10,
      totalTokens: 100,
      now: fixedNow,
    });
    ledger.complete({ runId: first.runId, now: fixedNow });
    const nextDay = ledger.reserve({
      operationId: "fixture-month-token-block", model: "fixture-luna",
      now: new Date("2026-08-17T16:00:00.000Z"),
    });
    assert.equal(nextDay.state === "blocked" && nextDay.violation.code,
      "LUNA_TEXT_MONTHLY_TOKEN_LIMIT_REACHED");
  } finally {
    temporary.close();
  }
});

test("duplicate client operation IDs never create or bill a second run", () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const ledger = createLunaTextUsageLedger({
      database: temporary.database,
      config: baseConfig,
    });
    assert.equal(ledger.reserve({
      operationId: "fixture-duplicate", model: "fixture-luna", now: fixedNow,
    }).state, "reserved");
    assert.equal(ledger.reserve({
      operationId: "fixture-duplicate", model: "fixture-luna", now: fixedNow,
    }).state, "duplicate");
    assert.equal(getLunaTextUsageSummary({
      now: fixedNow,
      timeZone: baseConfig.usageTimeZone,
      database: temporary.database,
    }).daily.runCount, 1);
  } finally {
    temporary.close();
  }
});

test("the text service blocks budget and duplicate submissions before provider calls", async () => {
  for (const state of ["blocked", "duplicate"] as const) {
    let providerCalls = 0;
    const ledger = {
      reserve: () => state === "blocked"
        ? {
            state,
            violation: {
              code: "LUNA_TEXT_DAILY_RUN_LIMIT_REACHED" as const,
              used: 1,
              limit: 1,
              period: "day" as const,
              category: "runs" as const,
            },
          }
        : { state, runId: "existing-run" },
      checkTokenBudget: () => null,
      recordUsage: () => undefined,
      complete: () => undefined,
      fail: () => undefined,
    };
    const run = createLunaTextTurnService({
      client: { responses: { create: async () => {
        providerCalls += 1;
        return response([], "Never reached.", 1, 1);
      } } } as never,
      model: "fixture-luna",
      tools: [],
      usageLedger: ledger,
    });
    await assert.rejects(
      run({ text: "Fixture request.", operationId: "fixture-operation" }),
      state === "blocked" ? LunaTextBudgetError : LunaTextDuplicateError,
    );
    assert.equal(providerCalls, 0);
  }
});

test("multi-request success records aggregate Luna usage exactly once", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  const outputs = [
    response([{
      type: "function_call", id: "item-1", call_id: "call-1",
      name: "fixture_read", arguments: "{}",
    }], "", 40, 5),
    response([], "Fixture complete.", 55, 10),
  ];
  try {
    const run = createLunaTextTurnService({
      client: { responses: { create: async () => outputs.shift()! } } as never,
      model: "fixture-luna",
      tools: [{
        name: "fixture_read",
        description: "Read a deterministic fixture.",
        access: "read",
        approvalRequired: false,
        inputSchema: z.object({}).strict(),
        execute: () => undefined,
      }],
      executeTool: (async () => ({
        tool: "fixture_read",
        access: "read",
        approvalRequired: false,
        result: { ok: true },
      })) as never,
      usageLedger: createLunaTextUsageLedger({
        database: temporary.database,
        config: baseConfig,
      }),
      nowDate: () => fixedNow,
    });
    await run({ text: "Read fixture.", operationId: "fixture-multi-request" });
    const row = temporary.database.$client.prepare(`
      SELECT status, model_request_count AS modelRequestCount,
             input_tokens AS inputTokens, output_tokens AS outputTokens,
             total_tokens AS totalTokens
      FROM luna_text_runs WHERE operation_id = ?
    `).get("fixture-multi-request");
    assert.equal((row as { status: string }).status, "succeeded");
    assert.equal((row as { modelRequestCount: number }).modelRequestCount, 2);
    assert.equal((row as { inputTokens: number }).inputTokens, 95);
    assert.equal((row as { outputTokens: number }).outputTokens, 15);
    assert.equal((row as { totalTokens: number }).totalTokens, 110);
  } finally {
    temporary.close();
  }
});

test("provider and tool-loop failures persist bounded accounting without private text", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    let calls = 0;
    const run = createLunaTextTurnService({
      client: { responses: { create: async () => {
        calls += 1;
        if (calls === 1) {
          return response([{
            type: "function_call", id: "item-1", call_id: "call-1",
            name: "fixture_read", arguments: "{}",
          }], "", 20, 3);
        }
        throw new Error("PRIVATE_PROVIDER_FAILURE_DETAIL");
      } } } as never,
      model: "fixture-luna",
      tools: [{
        name: "fixture_read",
        description: "Read a deterministic fixture.",
        access: "read",
        approvalRequired: false,
        inputSchema: z.object({}).strict(),
        execute: () => undefined,
      }],
      executeTool: (async () => ({
        tool: "fixture_read", access: "read", approvalRequired: false,
        result: { ok: true },
      })) as never,
      usageLedger: createLunaTextUsageLedger({
        database: temporary.database,
        config: baseConfig,
      }),
      nowDate: () => fixedNow,
      onDiagnostic: () => undefined,
    });
    await assert.rejects(run({
      text: "PRIVATE_TEXT_MUST_NOT_BE_STORED",
      operationId: "fixture-provider-failure",
    }));
    const row = temporary.database.$client.prepare(`
      SELECT * FROM luna_text_runs WHERE operation_id = ?
    `).get("fixture-provider-failure") as Record<string, unknown>;
    assert.equal(row.status, "failed");
    assert.equal(row.model_request_count, 2);
    assert.equal(row.total_tokens, 23);
    const serialized = JSON.stringify(row);
    assert.doesNotMatch(serialized, /PRIVATE_TEXT|PRIVATE_PROVIDER|Fixture complete/);
  } finally {
    temporary.close();
  }
});

test("known token usage blocks a function-loop continuation before another provider call", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    let providerCalls = 0;
    const run = createLunaTextTurnService({
      client: { responses: { create: async () => {
        providerCalls += 1;
        return response([{
          type: "function_call", id: "item-1", call_id: "call-1",
          name: "fixture_read", arguments: "{}",
        }], "", 9, 1);
      } } } as never,
      model: "fixture-luna",
      tools: [{
        name: "fixture_read",
        description: "Read a deterministic fixture.",
        access: "read",
        approvalRequired: false,
        inputSchema: z.object({}).strict(),
        execute: () => undefined,
      }],
      executeTool: (async () => ({
        tool: "fixture_read", access: "read", approvalRequired: false,
        result: { ok: true },
      })) as never,
      usageLedger: createLunaTextUsageLedger({
        database: temporary.database,
        config: {
          ...baseConfig,
          dailyTokenLimit: 10,
          monthlyTokenLimit: 100,
        },
      }),
      nowDate: () => fixedNow,
      onDiagnostic: () => undefined,
    });
    await assert.rejects(run({
      text: "Read fixture.", operationId: "fixture-continuation-budget",
    }), LunaTextBudgetError);
    assert.equal(providerCalls, 1);
    const row = temporary.database.$client.prepare(`
      SELECT status, error_code AS errorCode, total_tokens AS totalTokens
      FROM luna_text_runs WHERE operation_id = ?
    `).get("fixture-continuation-budget") as Record<string, unknown>;
    assert.equal(row.status, "failed");
    assert.equal(row.errorCode, "LUNA_TEXT_DAILY_TOKEN_LIMIT_REACHED");
    assert.equal(row.totalTokens, 10);
  } finally {
    temporary.close();
  }
});

test("an overlong tool batch aborts safely and persists the response usage", async () => {
  const temporary = createTemporaryAnalysisDatabase();
  try {
    const calls = Array.from({ length: 9 }, (_, index) => ({
      type: "function_call",
      id: `item-${index}`,
      call_id: `call-${index}`,
      name: "fixture_read",
      arguments: "{}",
    }));
    const run = createLunaTextTurnService({
      client: { responses: {
        create: async () => response(calls, "", 12, 2),
      } } as never,
      model: "fixture-luna",
      tools: [{
        name: "fixture_read",
        description: "Read a deterministic fixture.",
        access: "read",
        approvalRequired: false,
        inputSchema: z.object({}).strict(),
        execute: () => undefined,
      }],
      executeTool: (async () => ({
        tool: "fixture_read", access: "read", approvalRequired: false,
        result: { ok: true },
      })) as never,
      usageLedger: createLunaTextUsageLedger({
        database: temporary.database,
        config: baseConfig,
      }),
      nowDate: () => fixedNow,
      onDiagnostic: () => undefined,
    });
    await assert.rejects(run({
      text: "Read fixture repeatedly.", operationId: "fixture-tool-limit",
    }), /tool-call safety limit/);
    const row = temporary.database.$client.prepare(`
      SELECT status, error_code AS errorCode, total_tokens AS totalTokens
      FROM luna_text_runs WHERE operation_id = ?
    `).get("fixture-tool-limit") as Record<string, unknown>;
    assert.equal(row.status, "failed");
    assert.equal(row.errorCode, "LUNA_TEXT_TOOL_CALL_LIMIT");
    assert.equal(row.totalTokens, 14);
  } finally {
    temporary.close();
  }
});
