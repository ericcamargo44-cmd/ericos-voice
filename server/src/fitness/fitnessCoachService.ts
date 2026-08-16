import {
  loadTerraConfig,
  logTerraWebFailureDiagnostic,
  getDefaultOpenAITerraAdapter,
  TerraError,
  TerraService,
  type TerraAnalysisOutcome,
  type TerraConfig,
  type TerraModelAdapter,
} from "../ai/terra/index.js";
import {
  logTerraHardeningDiagnostic,
} from "../ai/terra/hardeningDiagnostics.js";
import {
  getDatabase,
  type EricOSDatabase,
} from "../db/client.js";
import {
  FitnessCoachContextAssembler,
} from "./fitnessCoachContext.js";
import {
  fitnessCoachRequestSchema,
  type FitnessCoachRequest,
} from "./fitnessCoachContracts.js";
import {
  fitnessCoachTerraProfile,
} from "./fitnessCoachProfile.js";

export type FitnessCoachServiceOptions = {
  database: EricOSDatabase;
  adapter: TerraModelAdapter;
  config: TerraConfig;
  contextAssembler?: Pick<FitnessCoachContextAssembler, "assemble">;
  now?: () => Date;
};

export class FitnessCoachService {
  private readonly contextAssembler: Pick<
    FitnessCoachContextAssembler,
    "assemble"
  >;

  constructor(private readonly options: FitnessCoachServiceOptions) {
    this.contextAssembler = options.contextAssembler ??
      new FitnessCoachContextAssembler(options.database);
  }

  async runFitnessCoachAnalysis(
    input: unknown,
  ): Promise<TerraAnalysisOutcome> {
    let request: FitnessCoachRequest;

    try {
      request = fitnessCoachRequestSchema.parse(input);
    } catch (error) {
      throw new TerraError(
        "TERRA_REQUEST_INVALID",
        "The Fitness Coach request was invalid.",
        { cause: error, shouldFailRun: false },
      );
    }

    const service = new TerraService({
      database: this.options.database,
      adapter: this.options.adapter,
      config: this.options.config,
      now: this.options.now,
      diagnosticLogger: logTerraWebFailureDiagnostic,
      hardeningDiagnosticLogger: logTerraHardeningDiagnostic,
      contextAssembler: {
        assemble: () => this.contextAssembler.assemble(request),
      },
    });

    return service.runTerraAnalysis({
      request: request.question,
      analysisType: "recommendation",
      domains: ["workouts"],
      webMode: "off",
      operationId: request.operationId,
    });
  }
}

export function createDefaultFitnessCoachService(
  options: {
    database?: EricOSDatabase;
    environment?: NodeJS.ProcessEnv;
    now?: () => Date;
  } = {},
) {
  const environment = options.environment ?? process.env;
  const config = loadTerraConfig(environment);
  const database = options.database ?? getDatabase();
  const adapter = getDefaultOpenAITerraAdapter(config, {
    apiKey: environment.OPENAI_API_KEY,
    profile: fitnessCoachTerraProfile,
  });

  return new FitnessCoachService({
    database,
    adapter,
    config,
    now: options.now,
  });
}
