function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableValue);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }

  if (typeof value === "string") {
    return value.trim().toLowerCase();
  }

  return value;
}

export class FitnessOperationIdStore {
  private readonly ids = new Map<string, string>();
  private readonly createId: () => string;

  constructor(createId: () => string) {
    this.createId = createId;
  }

  getOrCreate(
    logicalRequestId: string,
    action: string,
    input: unknown,
  ) {
    const fingerprint = JSON.stringify({
      logicalRequestId,
      action,
      input: stableValue(input),
    });
    const existing = this.ids.get(fingerprint);

    if (existing) {
      return existing;
    }

    const operationId = this.createId();
    this.ids.set(fingerprint, operationId);

    return operationId;
  }
}
