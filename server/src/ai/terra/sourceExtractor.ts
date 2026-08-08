import type {
  AnalysisSource,
} from "../../analysis/contracts.js";

export type TerraWebEvidence = {
  actualWebUsed: boolean;
  webSearchAttempted: boolean;
  webSearchFailed: boolean;
  webToolCallCount: number;
  verifiedSources: AnalysisSource[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeSource(
  titleValue: unknown,
  urlValue: unknown,
): AnalysisSource | null {
  if (typeof titleValue !== "string" ||
      typeof urlValue !== "string") {
    return null;
  }

  const title = titleValue.trim();
  const rawUrl = urlValue.trim();

  if (!title || title.length > 1_000 ||
      !rawUrl || rawUrl.length > 2_048) {
    return null;
  }

  try {
    const parsedUrl = new URL(rawUrl);

    if (parsedUrl.protocol !== "https:" &&
        parsedUrl.protocol !== "http:") {
      return null;
    }

    parsedUrl.hash = "";
    const url = parsedUrl.href;
    const domain = parsedUrl.hostname.toLowerCase();

    if (!domain || domain.length > 255 || url.length > 2_048) {
      return null;
    }

    return { title, url, domain };
  } catch {
    return null;
  }
}

function addSource(
  sourcesByUrl: Map<string, AnalysisSource>,
  title: unknown,
  url: unknown,
) {
  const source = normalizeSource(title, url);

  if (source && !sourcesByUrl.has(source.url)) {
    sourcesByUrl.set(source.url, source);
  }
}

export function extractTerraWebEvidence(
  output: unknown,
): TerraWebEvidence {
  const outputItems = Array.isArray(output) ? output : [];
  const sourcesByUrl = new Map<string, AnalysisSource>();
  let webToolCallCount = 0;
  let completedWebCallCount = 0;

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

      const action = item.action;

      if (completed &&
          isRecord(action) &&
          Array.isArray(action.sources)) {
        for (const source of action.sources) {
          if (isRecord(source)) {
            addSource(
              sourcesByUrl,
              source.title,
              source.url,
            );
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
          addSource(
            sourcesByUrl,
            annotation.title,
            annotation.url,
          );
        }
      }
    }
  }

  const actualWebUsed = completedWebCallCount > 0;

  return {
    actualWebUsed,
    webSearchAttempted: webToolCallCount > 0,
    webSearchFailed:
      webToolCallCount > 0 && !actualWebUsed,
    webToolCallCount,
    verifiedSources: actualWebUsed
      ? Array.from(sourcesByUrl.values()).slice(0, 100)
      : [],
  };
}
