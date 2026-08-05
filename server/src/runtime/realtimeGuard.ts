import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(
  new URL("../../", import.meta.url),
);

const runtimeDirectory = resolve(
  serverRoot,
  "..",
  ".runtime",
);

const statePath = resolve(
  runtimeDirectory,
  "realtime-guard.json",
);

type RealtimeLease = {
  id: string;
  ownerId: string;
  startedAt: string;
  expiresAt: string;
};

type RealtimeGuardState = {
  monthKey: string;
  monthSeconds: number;
  dailyKey: string;
  dailyStarts: number;
  activeLease: RealtimeLease | null;
};

export type RealtimeGuardSnapshot = {
  monthSeconds: number;
  monthlyLimitSeconds: number;
  remainingMonthlySeconds: number;
  dailyStarts: number;
  dailyStartLimit: number;
  maxSessionSeconds: number;
  activeSession: boolean;
  activeSince: string | null;
};

export type RealtimeLeaseResult = {
  leaseId: string;
  guard: RealtimeGuardSnapshot;
};

type GuardErrorCode =
  | "REALTIME_SESSION_ACTIVE"
  | "REALTIME_MONTHLY_LIMIT"
  | "REALTIME_DAILY_LIMIT";

export class RealtimeGuardError extends Error {
  constructor(
    public readonly code: GuardErrorCode,
    public readonly statusCode: number,
    message: string,
    public readonly guard:
      RealtimeGuardSnapshot,
  ) {
    super(message);
    this.name = "RealtimeGuardError";
  }
}

function readPositiveInteger(
  name: string,
  fallback: number,
) {
  const parsed = Number(
    process.env[name],
  );

  if (
    !Number.isInteger(parsed) ||
    parsed <= 0
  ) {
    return fallback;
  }

  return parsed;
}

function getMonthlyLimitSeconds() {
  return readPositiveInteger(
    "REALTIME_MAX_MONTHLY_SECONDS",
    3_600,
  );
}

function getDailyStartLimit() {
  return readPositiveInteger(
    "REALTIME_MAX_DAILY_SESSION_STARTS",
    25,
  );
}

function getMaxSessionSeconds() {
  return readPositiveInteger(
    "REALTIME_MAX_SESSION_SECONDS",
    180,
  );
}

function getMonthKey(now: Date) {
  return now
    .toISOString()
    .slice(0, 7);
}

function getDayKey(now: Date) {
  return now
    .toISOString()
    .slice(0, 10);
}

function createInitialState():
  RealtimeGuardState {
  const now = new Date();

  return {
    monthKey: getMonthKey(now),
    monthSeconds: 0,
    dailyKey: getDayKey(now),
    dailyStarts: 0,
    activeLease: null,
  };
}

function loadState():
  RealtimeGuardState {
  mkdirSync(runtimeDirectory, {
    recursive: true,
  });

  try {
    const rawState = readFileSync(
      statePath,
      "utf8",
    );

    const parsed = JSON.parse(
      rawState,
    ) as Partial<RealtimeGuardState>;

    return {
      monthKey:
        parsed.monthKey ??
        getMonthKey(new Date()),

      monthSeconds:
        typeof parsed.monthSeconds ===
        "number"
          ? parsed.monthSeconds
          : 0,

      dailyKey:
        parsed.dailyKey ??
        getDayKey(new Date()),

      dailyStarts:
        typeof parsed.dailyStarts ===
        "number"
          ? parsed.dailyStarts
          : 0,

      activeLease:
        parsed.activeLease ?? null,
    };
  } catch {
    return createInitialState();
  }
}

let state = loadState();

function saveState() {
  mkdirSync(runtimeDirectory, {
    recursive: true,
  });

  writeFileSync(
    statePath,
    JSON.stringify(
      state,
      null,
      2,
    ),
    "utf8",
  );
}

function addLeaseDuration(
  lease: RealtimeLease,
  endedAt: Date,
) {
  const startedAtMs = Date.parse(
    lease.startedAt,
  );

  if (!Number.isFinite(startedAtMs)) {
    return;
  }

  const elapsedSeconds = Math.max(
    0,
    Math.floor(
      (
        endedAt.getTime() -
        startedAtMs
      ) / 1_000,
    ),
  );

  state.monthSeconds += Math.min(
    elapsedSeconds,
    getMaxSessionSeconds(),
  );
}

function refreshState() {
  const now = new Date();
  let changed = false;

  const monthKey =
    getMonthKey(now);

  if (state.monthKey !== monthKey) {
    state.monthKey = monthKey;
    state.monthSeconds = 0;
    changed = true;
  }

  const dailyKey =
    getDayKey(now);

  if (state.dailyKey !== dailyKey) {
    state.dailyKey = dailyKey;
    state.dailyStarts = 0;
    changed = true;
  }

  const lease = state.activeLease;

  if (
    lease &&
    Date.parse(lease.expiresAt) <=
      now.getTime()
  ) {
    addLeaseDuration(
      lease,
      now,
    );

    state.activeLease = null;
    changed = true;
  }

  if (changed) {
    saveState();
  }
}

export function getRealtimeGuardSnapshot():
  RealtimeGuardSnapshot {
  refreshState();

  const monthlyLimitSeconds =
    getMonthlyLimitSeconds();

  return {
    monthSeconds:
      state.monthSeconds,

    monthlyLimitSeconds,

    remainingMonthlySeconds:
      Math.max(
        0,
        monthlyLimitSeconds -
          state.monthSeconds,
      ),

    dailyStarts:
      state.dailyStarts,

    dailyStartLimit:
      getDailyStartLimit(),

    maxSessionSeconds:
      getMaxSessionSeconds(),

    activeSession:
      state.activeLease !== null,

    activeSince:
      state.activeLease?.startedAt ??
      null,
  };
}

export function acquireRealtimeLease(
  ownerId: string,
): RealtimeLeaseResult {
  refreshState();

  let snapshot =
    getRealtimeGuardSnapshot();

  if (state.activeLease) {
    throw new RealtimeGuardError(
      "REALTIME_SESSION_ACTIVE",
      409,
      "Another EricOS voice session is already active.",
      snapshot,
    );
  }

  if (
    snapshot.remainingMonthlySeconds <= 0
  ) {
    throw new RealtimeGuardError(
      "REALTIME_MONTHLY_LIMIT",
      429,
      "The local monthly Realtime allowance has been reached.",
      snapshot,
    );
  }

  if (
    snapshot.dailyStarts >=
    snapshot.dailyStartLimit
  ) {
    throw new RealtimeGuardError(
      "REALTIME_DAILY_LIMIT",
      429,
      "The local daily voice-session limit has been reached.",
      snapshot,
    );
  }

  const now = new Date();

  const expiresAt = new Date(
    now.getTime() +
      (
        getMaxSessionSeconds() +
        30
      ) *
        1_000,
  );

  const lease: RealtimeLease = {
    id: randomUUID(),
    ownerId,
    startedAt: now.toISOString(),
    expiresAt:
      expiresAt.toISOString(),
  };

  state.activeLease = lease;
  state.dailyStarts += 1;

  saveState();

  snapshot =
    getRealtimeGuardSnapshot();

  return {
    leaseId: lease.id,
    guard: snapshot,
  };
}

export function releaseRealtimeLease(
  leaseId: string,
): RealtimeGuardSnapshot {
  refreshState();

  const lease = state.activeLease;

  if (
    !lease ||
    lease.id !== leaseId
  ) {
    return getRealtimeGuardSnapshot();
  }

  addLeaseDuration(
    lease,
    new Date(),
  );

  state.activeLease = null;
  saveState();

  return getRealtimeGuardSnapshot();
}