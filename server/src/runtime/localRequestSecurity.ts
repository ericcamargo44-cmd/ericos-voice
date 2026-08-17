import type {
  NextFunction,
  Request,
  RequestHandler,
  Response,
} from "express";

const loopbackHostnames = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
]);

export function validateLocalClientOrigin(origin: string) {
  let parsed: URL;

  try {
    parsed = new URL(origin);
  } catch {
    throw new Error("CLIENT_ORIGIN must be a valid URL.");
  }

  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !loopbackHostnames.has(parsed.hostname) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== "/" ||
      parsed.search ||
      parsed.hash) {
    throw new Error(
      "CLIENT_ORIGIN must be an HTTP(S) loopback origin without credentials or a path.",
    );
  }

  return parsed.origin;
}

export function isAllowedLocalRequestOrigin(
  requestOrigin: string | undefined,
  allowedOrigin: string,
) {
  if (requestOrigin === undefined) {
    // Native local scripts and the smoke test do not send Origin.
    return true;
  }

  try {
    return new URL(requestOrigin).origin === allowedOrigin;
  } catch {
    return false;
  }
}

export function getToolAuditSource(
  requestedSource: string | undefined,
): "ui" | "voice" {
  return requestedSource === "ui" ? "ui" : "voice";
}

export function createLocalOriginGuard(
  allowedOrigin: string,
): RequestHandler {
  return (
    request: Request,
    response: Response,
    next: NextFunction,
  ) => {
    if (!isAllowedLocalRequestOrigin(
      request.get("origin"),
      allowedOrigin,
    )) {
      response.status(403).json({
        error: "Request origin is not allowed.",
      });
      return;
    }

    next();
  };
}
