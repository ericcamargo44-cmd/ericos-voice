import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import {
  dirname,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(
  new URL("../../", import.meta.url),
);

const defaultStatePath = resolve(
  serverRoot,
  "..",
  ".runtime",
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
    public readonly guard: RealtimeGuardSnapshot,
  ) {
    super(message);
    this.name = "RealtimeGuardError";
  }
}

export type RealtimeGuardOptions = {
  statePath?: string;
  now?: () => Date;
  monthlyLimitSeconds?: number;
  dailyStartLimit?: number;
  maxSessionSeconds?: number;
  leaseGraceSeconds?: number;
};

function readPositiveInteger(
  name: string,
  fallback: number,
) {
  const parsed = Number(process.env[name]);

  if (
    !Number.isInteger(parsed) ||
    parsed <= 0
  ) {
    return fallback;
  }

  return parsed;
}

function getMonthKey(now: Date) {
  return now.toISOString().slice(0, 7);
}

function getDayKey(now: Date) {
  return now.toISOString().slice(0, 10);
}

function usePositiveInteger(
  value: number | undefined,
  fallback: number,
) {
  return Number.isInteger(value) &&
    (value ?? 0) > 0
    ? value as number
    : fallback;
}

export class RealtimeGuard {
  private readonly statePath: string;
  private readonly runtimeDirectory: string;
  private readonly now: () => Date;
  private readonly monthlyLimitSeconds: number;
  private readonly dailyStartLimit: number;
  private readonly maxSessionSeconds: number;
  private readonly leaseGraceSeconds: number;
  private state: RealtimeGuardState;

  constructor(options: RealtimeGuardOptions = {}) {
    this.statePath = options.statePath ?? defaultStatePath;
    this.runtimeDirectory = dirname(this.statePath);
    this.now = options.now ?? (() => new Date());
    this.monthlyLimitSeconds = usePositiveInteger(
      options.monthlyLimitSeconds,
      readPositiveInteger(
        "REALTIME_MAX_MONTHLY_SECONDS",
        3_600,
      ),
    );
    this.dailyStartLimit = usePositiveInteger(
      options.dailyStartLimit,
      readPositiveInteger(
        "REALTIME_MAX_DAILY_SESSION_STARTS",
        25,
      ),
    );
    this.maxSessionSeconds = usePositiveInteger(
      options.maxSessionSeconds,
      readPositiveInteger(
        "REALTIME_MAX_SESSION_SECONDS",
        180,
      ),
    );
    this.leaseGraceSeconds = usePositiveInteger(
      options.leaseGraceSeconds,
      30,
    );
    this.state = this.loadState();
  }

  getSnapshot(): RealtimeGuardSnapshot {
    this.refreshState();

    return {
      monthSeconds: this.state.monthSeconds,
      monthlyLimitSeconds:
        this.monthlyLimitSeconds,
      remainingMonthlySeconds: Math.max(
        0,
        this.monthlyLimitSeconds -
          this.state.monthSeconds,
      ),
      dailyStarts: this.state.dailyStarts,
      dailyStartLimit: this.dailyStartLimit,
      maxSessionSeconds:
        this.maxSessionSeconds,
      activeSession:
        this.state.activeLease !== null,
      activeSince:
        this.state.activeLease?.startedAt ??
        null,
    };
  }

  acquireLease(ownerId: string): RealtimeLeaseResult {
    this.refreshState();

    let snapshot = this.getSnapshot();

    if (this.state.activeLease) {
      throw new RealtimeGuardError(
        "REALTIME_SESSION_ACTIVE",
        409,
        "Another EricOS voice session is already active.",
        snapshot,
      );
    }

    if (snapshot.remainingMonthlySeconds <= 0) {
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

    const now = this.now();
    const expiresAt = new Date(
      now.getTime() +
        (
          this.maxSessionSeconds +
          this.leaseGraceSeconds
        ) * 1_000,
    );

    const lease: RealtimeLease = {
      id: randomUUID(),
      ownerId,
      startedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };

    this.state.activeLease = lease;
    this.state.dailyStarts += 1;
    this.saveState();

    snapshot = this.getSnapshot();

    return {
      leaseId: lease.id,
      guard: snapshot,
    };
  }

  releaseLease(
    leaseId: string,
  ): RealtimeGuardSnapshot {
    this.refreshState();

    const lease = this.state.activeLease;

    if (
      !lease ||
      lease.id !== leaseId
    ) {
      return this.getSnapshot();
    }

    this.addLeaseDuration(
      lease,
      this.now(),
    );
    this.state.activeLease = null;
    this.saveState();

    return this.getSnapshot();
  }

  private createInitialState(): RealtimeGuardState {
    const now = this.now();

    return {
      monthKey: getMonthKey(now),
      monthSeconds: 0,
      dailyKey: getDayKey(now),
      dailyStarts: 0,
      activeLease: null,
    };
  }

  private loadState(): RealtimeGuardState {
    mkdirSync(this.runtimeDirectory, {
      recursive: true,
    });

    try {
      const rawState = readFileSync(
        this.statePath,
        "utf8",
      );
      const parsed = JSON.parse(
        rawState,
      ) as Partial<RealtimeGuardState>;

      return {
        monthKey:
          parsed.monthKey ??
          getMonthKey(this.now()),
        monthSeconds:
          typeof parsed.monthSeconds ===
          "number"
            ? parsed.monthSeconds
            : 0,
        dailyKey:
          parsed.dailyKey ??
          getDayKey(this.now()),
        dailyStarts:
          typeof parsed.dailyStarts ===
          "number"
            ? parsed.dailyStarts
            : 0,
        activeLease:
          parsed.activeLease ?? null,
      };
    } catch {
      return this.createInitialState();
    }
  }

  private saveState() {
    mkdirSync(this.runtimeDirectory, {
      recursive: true,
    });
    writeFileSync(
      this.statePath,
      JSON.stringify(this.state, null, 2),
      "utf8",
    );
  }

  private addLeaseDuration(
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

    this.state.monthSeconds += Math.min(
      elapsedSeconds,
      this.maxSessionSeconds,
    );
  }

  private refreshState() {
    const now = this.now();
    let changed = false;
    const monthKey = getMonthKey(now);

    if (this.state.monthKey !== monthKey) {
      this.state.monthKey = monthKey;
      this.state.monthSeconds = 0;
      changed = true;
    }

    const dailyKey = getDayKey(now);

    if (this.state.dailyKey !== dailyKey) {
      this.state.dailyKey = dailyKey;
      this.state.dailyStarts = 0;
      changed = true;
    }

    const lease = this.state.activeLease;

    if (
      lease &&
      Date.parse(lease.expiresAt) <=
        now.getTime()
    ) {
      this.addLeaseDuration(lease, now);
      this.state.activeLease = null;
      changed = true;
    }

    if (changed) {
      this.saveState();
    }
  }
}

let defaultRealtimeGuard: RealtimeGuard | null = null;

function getDefaultRealtimeGuard() {
  defaultRealtimeGuard ??= new RealtimeGuard();

  return defaultRealtimeGuard;
}

export function getRealtimeGuardSnapshot() {
  return getDefaultRealtimeGuard().getSnapshot();
}

export function acquireRealtimeLease(
  ownerId: string,
) {
  return getDefaultRealtimeGuard().acquireLease(ownerId);
}

export function releaseRealtimeLease(
  leaseId: string,
) {
  return getDefaultRealtimeGuard().releaseLease(leaseId);
}
