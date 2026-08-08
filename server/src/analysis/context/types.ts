import type {
  AnalysisDomain,
  AnalysisRequest,
  ContextManifestEntry,
  RequestedDomains,
} from "../contracts.js";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | {
      [key: string]: JsonValue | undefined;
    };

export type ContextProviderItem = {
  data: JsonValue;
  manifest?: ContextManifestEntry;
};

export type ContextAnalysisRequest = Omit<
  AnalysisRequest,
  "rawTranscript"
>;

export type ContextProviderRequest = {
  analysisRequest: ContextAnalysisRequest;
  maxRecords: number;
};

export type ContextProviderResult = {
  items: ContextProviderItem[];
  truncated: boolean;
};

export interface ContextProvider {
  readonly name: string;
  readonly domains: readonly AnalysisDomain[];
  readonly universal?: boolean;
  getContext(
    request: ContextProviderRequest,
  ): ContextProviderResult | Promise<ContextProviderResult>;
}

export type ContextSection = {
  provider: string;
  data: JsonValue[];
};

export type ContextProviderStats = {
  provider: string;
  recordCount: number;
  serializedBytes: number;
  truncated: boolean;
};

export type AssembledContext = {
  domains: RequestedDomains;
  sections: ContextSection[];
  manifest: ContextManifestEntry[];
  metadata: {
    recordCount: number;
    /** UTF-8 bytes for domains, sections, and manifest. */
    serializedBytes: number;
    truncated: boolean;
    providers: ContextProviderStats[];
  };
};

export type ContextAssemblerLimits = {
  maxRecordsPerProvider: number;
  maxBytesPerProvider: number;
  maxTotalBytes: number;
};
