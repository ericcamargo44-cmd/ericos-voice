import type {
  AssembledContext,
  ContextAnalysisRequest,
} from "../../analysis/context/types.js";

export type SerializedTerraRequest = {
  userRequest: string;
  requestMetadata: {
    analysisType: ContextAnalysisRequest["analysisType"];
    domains: ContextAnalysisRequest["domains"];
    webMode: ContextAnalysisRequest["webMode"];
    operationId: string;
  };
  localEricOSContext: {
    domains: AssembledContext["domains"];
    sections: AssembledContext["sections"];
    metadata: AssembledContext["metadata"];
  };
  contextManifest: AssembledContext["manifest"];
};

export function buildTerraRequestRepresentation(
  request: ContextAnalysisRequest,
  context: AssembledContext,
): SerializedTerraRequest {
  return {
    userRequest: request.request,
    requestMetadata: {
      analysisType: request.analysisType,
      domains: request.domains,
      webMode: request.webMode,
      operationId: request.operationId,
    },
    localEricOSContext: {
      domains: context.domains,
      sections: context.sections,
      metadata: context.metadata,
    },
    contextManifest: context.manifest,
  };
}

export function serializeTerraRequest(
  request: ContextAnalysisRequest,
  context: AssembledContext,
) {
  const representation = buildTerraRequestRepresentation(
    request,
    context,
  );

  return [
    "USER REQUEST",
    representation.userRequest,
    "",
    "REQUEST METADATA",
    JSON.stringify(representation.requestMetadata),
    "",
    "LOCAL ERICOS CONTEXT",
    JSON.stringify(representation.localEricOSContext),
    "",
    "CONTEXT MANIFEST",
    JSON.stringify(representation.contextManifest),
  ].join("\n");
}

