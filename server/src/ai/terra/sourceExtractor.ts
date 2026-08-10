import type {
  AnalysisSource,
} from "../../analysis/contracts.js";

export type TerraWebEvidence = {
  actualWebUsed: boolean;
  webSearchAttempted: boolean;
  webSearchFailed: boolean;
  webToolCallCount: number;
  verifiedSources: AnalysisSource[];
  diagnostics: TerraWebEvidenceDiagnostics;
};

export type TerraWebEvidenceDiagnostics = {
  webSearchCallCount: number;
  completedWebSearchCallCount: number;
  failedWebSearchCallCount: number;
  nonCompletedWebSearchCallCount: number;
  inProgressWebSearchCallCount: number;
  searchingWebSearchCallCount: number;
  unknownStatusWebSearchCallCount: number;
  searchActionCount: number;
  openPageActionCount: number;
  findInPageActionCount: number;
  rawWebSourceCount: number;
  urlCitationCount: number;
  verifiedSourceCount: number;
  rejectedSourceCount: number;
  duplicateSourceCount: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeSource(
  titleValue: unknown,
  urlValue: unknown,
): {
  source: AnalysisSource;
  hasExplicitTitle: boolean;
} | null {
  if (typeof urlValue !== "string") {
    return null;
  }

  const rawUrl = urlValue.trim();

  if (!rawUrl || rawUrl.length > 2_048) {
    return null;
  }

  try {
    const parsedUrl = new URL(rawUrl);

    if (parsedUrl.protocol !== "https:") {
      return null;
    }

    parsedUrl.hash = "";
    const url = parsedUrl.href;
    const domain = parsedUrl.hostname.toLowerCase();

    if (!domain || domain.length > 255 || url.length > 2_048) {
      return null;
    }

    const explicitTitle =
      typeof titleValue === "string"
        ? titleValue.trim()
        : "";
    const hasExplicitTitle =
      explicitTitle.length > 0 && explicitTitle.length <= 1_000;

    return {
      source: {
        title: hasExplicitTitle ? explicitTitle : domain,
        url,
        domain,
      },
      hasExplicitTitle,
    };
  } catch {
    return null;
  }
}

function addSource(
  sourcesByUrl: Map<string, {
    source: AnalysisSource;
    hasExplicitTitle: boolean;
  }>,
  title: unknown,
  url: unknown,
) {
  const normalized = normalizeSource(title, url);

  if (!normalized) {
    return "rejected" as const;
  }

  const existing = sourcesByUrl.get(normalized.source.url);

  if (!existing ||
      (!existing.hasExplicitTitle && normalized.hasExplicitTitle)) {
    sourcesByUrl.set(normalized.source.url, normalized);
    return existing ? "upgraded" as const : "accepted" as const;
  }

  return "duplicate" as const;
}

export function extractTerraWebEvidence(
  output: unknown,
): TerraWebEvidence {
  const outputItems = Array.isArray(output) ? output : [];
  const sourcesByUrl = new Map<string, {
    source: AnalysisSource;
    hasExplicitTitle: boolean;
  }>();
  let webToolCallCount = 0;
  let completedWebCallCount = 0;
  let failedWebCallCount = 0;
  let inProgressWebCallCount = 0;
  let searchingWebCallCount = 0;
  let unknownStatusWebCallCount = 0;
  let searchActionCount = 0;
  let openPageActionCount = 0;
  let findInPageActionCount = 0;
  let rawWebSourceCount = 0;
  let urlCitationCount = 0;
  let rejectedSourceCount = 0;
  let duplicateSourceCount = 0;

  for (const item of outputItems) {
    if (!isRecord(item)) {
      continue;
    }

    if (item.type === "web_search_call") {
      webToolCallCount += 1;

      const completed = item.status === "completed";

      if (completed) {
        completedWebCallCount += 1;
      }

      if (item.status === "failed") {
        failedWebCallCount += 1;
      } else if (item.status === "in_progress") {
        inProgressWebCallCount += 1;
      } else if (item.status === "searching") {
        searchingWebCallCount += 1;
      } else if (!completed) {
        unknownStatusWebCallCount += 1;
      }

      const action = item.action;

      if (isRecord(action)) {
        if (action.type === "search") {
          searchActionCount += 1;
        } else if (action.type === "open_page") {
          openPageActionCount += 1;
        } else if (action.type === "find_in_page") {
          findInPageActionCount += 1;
        }

        if (Array.isArray(action.sources)) {
          rawWebSourceCount += action.sources.length;

          if (!completed) {
            rejectedSourceCount += action.sources.length;
          }
        }
      }

      if (completed &&
          isRecord(action) &&
          Array.isArray(action.sources)) {
        for (const source of action.sources) {
          if (isRecord(source)) {
            const result = addSource(
              sourcesByUrl,
              source.title,
              source.url,
            );

            if (result === "rejected") {
              rejectedSourceCount += 1;
            } else if (result === "duplicate") {
              duplicateSourceCount += 1;
            }
          } else {
            rejectedSourceCount += 1;
          }
        }
      }

      continue;
    }

    if (item.type !== "message" || !Array.isArray(item.content)) {
      continue;
    }

    for (const content of item.content) {
      if (!isRecord(content) ||
          content.type !== "output_text" ||
          !Array.isArray(content.annotations)) {
        continue;
      }

      for (const annotation of content.annotations) {
        if (isRecord(annotation) &&
            annotation.type === "url_citation") {
          urlCitationCount += 1;
          const result = addSource(
            sourcesByUrl,
            annotation.title,
            annotation.url,
          );

          if (result === "rejected") {
            rejectedSourceCount += 1;
          } else if (result === "duplicate") {
            duplicateSourceCount += 1;
          }
        }
      }
    }
  }

  const actualWebUsed = completedWebCallCount > 0;
  const verifiedSources = actualWebUsed
    ? Array.from(
        sourcesByUrl.values(),
        ({ source }) => source,
      ).slice(0, 100)
    : [];

  if (!actualWebUsed) {
    rejectedSourceCount += sourcesByUrl.size;
  }

  return {
    actualWebUsed,
    webSearchAttempted: webToolCallCount > 0,
    webSearchFailed:
      failedWebCallCount > 0 ||
      (webToolCallCount > 0 && !actualWebUsed),
    webToolCallCount,
    verifiedSources,
    diagnostics: {
      webSearchCallCount: webToolCallCount,
      completedWebSearchCallCount: completedWebCallCount,
      failedWebSearchCallCount: failedWebCallCount,
      nonCompletedWebSearchCallCount:
        webToolCallCount - completedWebCallCount,
      inProgressWebSearchCallCount: inProgressWebCallCount,
      searchingWebSearchCallCount: searchingWebCallCount,
      unknownStatusWebSearchCallCount:
        unknownStatusWebCallCount,
      searchActionCount,
      openPageActionCount,
      findInPageActionCount,
      rawWebSourceCount,
      urlCitationCount,
      verifiedSourceCount: verifiedSources.length,
      rejectedSourceCount,
      duplicateSourceCount,
    },
  };
}
