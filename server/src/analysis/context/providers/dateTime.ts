import type {
  ContextProvider,
  ContextProviderResult,
} from "../types.js";

function getDatePart(
  date: Date,
  timeZone: string,
  type: "year" | "month" | "day",
) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date).find((part) => part.type === type)?.value;
}

function getCurrentDate(date: Date, timeZone: string) {
  const year = getDatePart(date, timeZone, "year");
  const month = getDatePart(date, timeZone, "month");
  const day = getDatePart(date, timeZone, "day");

  return `${year}-${month}-${day}`;
}

function getUtcOffset(date: Date, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "longOffset",
  }).formatToParts(date).find(
    (part) => part.type === "timeZoneName",
  )?.value ?? "unknown";
}

export class DateTimeContextProvider implements ContextProvider {
  readonly name = "date_time";
  readonly domains = ["daily_context"] as const;
  readonly universal = true;

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly timeZone = "America/New_York",
  ) {}

  getContext(): ContextProviderResult {
    const now = this.now();

    return {
      items: [
        {
          data: {
            currentTimestamp: now.toISOString(),
            currentDate: getCurrentDate(now, this.timeZone),
            dayOfWeek: new Intl.DateTimeFormat("en-US", {
              timeZone: this.timeZone,
              weekday: "long",
            }).format(now),
            timeZone: this.timeZone,
            utcOffset: getUtcOffset(now, this.timeZone),
          },
        },
      ],
      truncated: false,
    };
  }
}
