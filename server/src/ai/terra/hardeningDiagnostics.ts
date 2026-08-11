export type TerraHardeningDiagnostic =
  | {
      event: "terra_usage_guard";
      stage: "before_reservation";
      errorCode: string;
      webMode: "off" | "auto" | "required";
      dailyRunsUsed: number;
      dailyRunLimit: number;
      monthlyRunsUsed: number;
      monthlyRunLimit: number;
      dailyTokensUsed: number;
      dailyTokenLimit: number;
      monthlyTokensUsed: number;
      monthlyTokenLimit: number;
    }
  | {
      event: "terra_stale_recovery";
      stage: "before_reservation";
      staleRunsRecovered: number;
    }
  | {
      event: "terra_source_truncation";
      stage: "before_persistence";
      rawTrustedCount: number;
      persistedTrustedCount: number;
      truncatedCount: number;
    };

export type TerraHardeningDiagnosticLogger = (
  diagnostic: TerraHardeningDiagnostic,
) => void;

export const logTerraHardeningDiagnostic:
TerraHardeningDiagnosticLogger = (diagnostic) => {
  console.error(
    "EricOS Terra safety diagnostic:",
    JSON.stringify(diagnostic),
  );
};
