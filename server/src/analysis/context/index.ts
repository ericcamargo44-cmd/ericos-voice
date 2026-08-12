import {
  getDatabase,
  type EricOSDatabase,
} from "../../db/client.js";
import {
  getActiveProjectsForContext,
  getRecentWorkoutsForContext,
} from "../../db/repository.js";
import {
  getRecentNormalizedWorkoutsForContext,
} from "../../fitness/repository.js";
import {
  ContextAssembler,
} from "./assembler.js";
import {
  DateTimeContextProvider,
} from "./providers/dateTime.js";
import {
  ProjectContextProvider,
} from "./providers/projects.js";
import {
  WorkoutContextProvider,
} from "./providers/workouts.js";
import type {
  ContextAssemblerLimits,
} from "./types.js";

export type DefaultContextAssemblerOptions = {
  database?: EricOSDatabase;
  now?: () => Date;
  timeZone?: string;
  limits?: Partial<ContextAssemblerLimits>;
};

export function createDefaultContextAssembler(
  options: DefaultContextAssemblerOptions = {},
) {
  const getContextDatabase = () =>
    options.database ?? getDatabase();
  const timeZone = options.timeZone ?? "America/New_York";

  return new ContextAssembler(
    [
      new DateTimeContextProvider(
        options.now,
        timeZone,
      ),
      new WorkoutContextProvider(
        (limit) => getRecentWorkoutsForContext(
          limit,
          getContextDatabase(),
        ),
        timeZone,
        (limit) => getRecentNormalizedWorkoutsForContext(
          limit,
          getContextDatabase(),
        ),
      ),
      new ProjectContextProvider(
        (limit) => getActiveProjectsForContext(
          limit,
          getContextDatabase(),
        ),
      ),
    ],
    options.limits,
  );
}

export {
  ContextAssembler,
  DateTimeContextProvider,
  ProjectContextProvider,
  WorkoutContextProvider,
};

export type {
  AssembledContext,
  ContextAssemblerLimits,
  ContextProvider,
  ContextProviderItem,
  ContextProviderResult,
  ContextSection,
} from "./types.js";
