import {
  analysisRequestSchema,
  contextManifestEntrySchema,
  type AnalysisRequest,
  type ContextManifestEntry,
  type RequestedDomains,
} from "../contracts.js";
import type {
  AssembledContext,
  ContextAssemblerLimits,
  ContextProvider,
  ContextProviderStats,
  ContextSection,
  JsonValue,
} from "./types.js";

export const defaultContextLimits: ContextAssemblerLimits = {
  maxRecordsPerProvider: 5,
  maxBytesPerProvider: 16 * 1_024,
  maxTotalBytes: 32 * 1_024,
};

function serializedBytes(value: unknown) {
  return Buffer.byteLength(
    JSON.stringify(value),
    "utf8",
  );
}

function normalizeJson(value: JsonValue): JsonValue {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    throw new Error("Context provider returned non-JSON data.");
  }

  return JSON.parse(serialized) as JsonValue;
}

function validateLimit(name: string, value: number) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }

  return value;
}

function getPayloadBytes(
  domains: RequestedDomains,
  sections: ContextSection[],
  manifest: ContextManifestEntry[],
) {
  return serializedBytes({
    domains,
    sections,
    manifest,
  });
}

function selectsProvider(
  provider: ContextProvider,
  request: AnalysisRequest,
) {
  return provider.universal === true ||
    provider.domains.some((domain) =>
      request.domains.includes(domain));
}

export class ContextAssembler {
  private readonly providers: ContextProvider[];
  private readonly limits: ContextAssemblerLimits;

  constructor(
    providers: ContextProvider[],
    limits: Partial<ContextAssemblerLimits> = {},
  ) {
    const names = providers.map((provider) => provider.name);

    if (new Set(names).size !== names.length) {
      throw new Error("Context provider names must be unique.");
    }

    this.providers = [...providers];
    this.limits = {
      maxRecordsPerProvider: validateLimit(
        "maxRecordsPerProvider",
        limits.maxRecordsPerProvider ??
          defaultContextLimits.maxRecordsPerProvider,
      ),
      maxBytesPerProvider: validateLimit(
        "maxBytesPerProvider",
        limits.maxBytesPerProvider ??
          defaultContextLimits.maxBytesPerProvider,
      ),
      maxTotalBytes: validateLimit(
        "maxTotalBytes",
        limits.maxTotalBytes ??
          defaultContextLimits.maxTotalBytes,
      ),
    };
  }

  async assemble(
    input: AnalysisRequest,
  ): Promise<AssembledContext> {
    const request = analysisRequestSchema.parse(input);
    const providerAnalysisRequest = {
      request: request.request,
      analysisType: request.analysisType,
      domains: request.domains,
      webMode: request.webMode,
      operationId: request.operationId,
    };
    const selectedProviders = this.providers.filter(
      (provider) => selectsProvider(provider, request),
    );
    const sections: ContextSection[] = [];
    const manifest: ContextManifestEntry[] = [];
    const providerStats: ContextProviderStats[] = [];
    let truncated = false;

    for (const provider of selectedProviders) {
      const result = await provider.getContext({
        analysisRequest: providerAnalysisRequest,
        maxRecords: this.limits.maxRecordsPerProvider,
      });
      const candidateItems = result.items.slice(
        0,
        this.limits.maxRecordsPerProvider,
      );
      const providerData: JsonValue[] = [];
      const providerManifest: ContextManifestEntry[] = [];
      let providerTruncated = result.truncated ||
        result.items.length > candidateItems.length;

      for (const item of candidateItems) {
        const normalizedItem = normalizeJson(item.data);
        const normalizedManifest = item.manifest
          ? contextManifestEntrySchema.parse(item.manifest)
          : undefined;
        const nextData = [...providerData, normalizedItem];
        const nextManifest = normalizedManifest
          ? [...providerManifest, normalizedManifest]
          : providerManifest;
        const nextProviderBytes = serializedBytes({
          data: nextData,
          manifest: nextManifest,
        });

        if (
          nextProviderBytes >
          this.limits.maxBytesPerProvider
        ) {
          providerTruncated = true;
          truncated = true;
          break;
        }

        const nextSection: ContextSection = {
          provider: provider.name,
          data: nextData,
        };
        const nextSections = [...sections, nextSection];
        const nextGlobalManifest = [
          ...manifest,
          ...nextManifest,
        ];

        if (
          getPayloadBytes(
            request.domains,
            nextSections,
            nextGlobalManifest,
          ) > this.limits.maxTotalBytes
        ) {
          providerTruncated = true;
          truncated = true;
          break;
        }

        providerData.push(normalizedItem);

        if (normalizedManifest) {
          providerManifest.push(normalizedManifest);
        }
      }

      if (providerData.length > 0) {
        sections.push({
          provider: provider.name,
          data: providerData,
        });
        manifest.push(...providerManifest);
      } else if (result.items.length === 0) {
        const emptySection: ContextSection = {
          provider: provider.name,
          data: [],
        };
        const nextSections = [...sections, emptySection];

        if (
          getPayloadBytes(
            request.domains,
            nextSections,
            manifest,
          ) <= this.limits.maxTotalBytes
        ) {
          sections.push(emptySection);
        } else {
          providerTruncated = true;
          truncated = true;
        }
      }

      const providerBytes = serializedBytes({
        data: providerData,
        manifest: providerManifest,
      });

      providerStats.push({
        provider: provider.name,
        recordCount: providerData.length,
        serializedBytes: providerBytes,
        truncated: providerTruncated,
      });
      truncated ||= providerTruncated;
    }

    return {
      domains: request.domains,
      sections,
      manifest,
      metadata: {
        recordCount: sections.reduce(
          (count, section) => count + section.data.length,
          0,
        ),
        serializedBytes: getPayloadBytes(
          request.domains,
          sections,
          manifest,
        ),
        truncated,
        providers: providerStats,
      },
    };
  }
}
