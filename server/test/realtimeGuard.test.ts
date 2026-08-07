import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  RealtimeGuard,
  RealtimeGuardError,
  type RealtimeGuardOptions,
} from "../src/runtime/realtimeGuard.js";

type GuardHarness = {
  guard: RealtimeGuard;
  advanceSeconds: (seconds: number) => void;
  restore: () => RealtimeGuard;
  close: () => void;
};

function createGuardHarness(
  overrides: RealtimeGuardOptions = {},
): GuardHarness {
  const directory = mkdtempSync(
    join(tmpdir(), "ericos-guard-test-"),
  );
  const statePath = join(
    directory,
    "realtime-guard.json",
  );
  let nowMs = Date.parse(
    "2026-08-06T12:00:00.000Z",
  );
  const now = () => new Date(nowMs);
  const options: RealtimeGuardOptions = {
    statePath,
    now,
    monthlyLimitSeconds: 100,
    dailyStartLimit: 5,
    maxSessionSeconds: 10,
    leaseGraceSeconds: 30,
    ...overrides,
  };

  return {
    guard: new RealtimeGuard(options),
    advanceSeconds: (seconds) => {
      nowMs += seconds * 1_000;
    },
    restore: () => new RealtimeGuard(options),
    close: () => {
      rmSync(directory, {
        recursive: true,
        force: true,
      });
    },
  };
}

function assertGuardError(
  callback: () => unknown,
  expectedCode:
    | "REALTIME_SESSION_ACTIVE"
    | "REALTIME_MONTHLY_LIMIT"
    | "REALTIME_DAILY_LIMIT",
) {
  assert.throws(callback, (error: unknown) => {
    assert.ok(
      error instanceof RealtimeGuardError,
    );
    assert.equal(error.code, expectedCode);

    return true;
  });
}

test("only one Realtime lease can be active", () => {
  const harness = createGuardHarness();

  try {
    const first = harness.guard.acquireLease(
      "fixture-client-a",
    );

    assert.equal(first.guard.activeSession, true);
    assert.equal(first.guard.dailyStarts, 1);

    assertGuardError(
      () => harness.guard.acquireLease(
        "fixture-client-b",
      ),
      "REALTIME_SESSION_ACTIVE",
    );

    assert.equal(
      harness.guard.getSnapshot().dailyStarts,
      1,
    );
  } finally {
    harness.close();
  }
});

test("releasing a lease records connected time", () => {
  const harness = createGuardHarness();

  try {
    const lease = harness.guard.acquireLease(
      "fixture-client",
    );
    harness.advanceSeconds(5);

    const snapshot = harness.guard.releaseLease(
      lease.leaseId,
    );

    assert.equal(snapshot.activeSession, false);
    assert.equal(snapshot.monthSeconds, 5);
    assert.equal(
      snapshot.remainingMonthlySeconds,
      95,
    );
  } finally {
    harness.close();
  }
});

test("an expired stale lease is cleared and capped", () => {
  const harness = createGuardHarness();

  try {
    harness.guard.acquireLease(
      "fixture-stale-client",
    );
    harness.advanceSeconds(41);

    const snapshot =
      harness.guard.getSnapshot();

    assert.equal(snapshot.activeSession, false);
    assert.equal(snapshot.monthSeconds, 10);

    const restoredSnapshot =
      harness.restore().getSnapshot();

    assert.equal(
      restoredSnapshot.activeSession,
      false,
    );
    assert.equal(
      restoredSnapshot.monthSeconds,
      10,
    );
  } finally {
    harness.close();
  }
});

test("the daily Realtime start limit blocks another lease", () => {
  const harness = createGuardHarness({
    dailyStartLimit: 2,
  });

  try {
    const first = harness.guard.acquireLease(
      "fixture-client-1",
    );
    harness.guard.releaseLease(first.leaseId);

    const second = harness.guard.acquireLease(
      "fixture-client-2",
    );
    harness.guard.releaseLease(second.leaseId);

    assertGuardError(
      () => harness.guard.acquireLease(
        "fixture-client-3",
      ),
      "REALTIME_DAILY_LIMIT",
    );
  } finally {
    harness.close();
  }
});

test("the monthly connected-time limit blocks another lease", () => {
  const harness = createGuardHarness({
    monthlyLimitSeconds: 6,
  });

  try {
    const lease = harness.guard.acquireLease(
      "fixture-client",
    );
    harness.advanceSeconds(6);
    harness.guard.releaseLease(lease.leaseId);

    assertGuardError(
      () => harness.guard.acquireLease(
        "fixture-client-next",
      ),
      "REALTIME_MONTHLY_LIMIT",
    );
  } finally {
    harness.close();
  }
});
