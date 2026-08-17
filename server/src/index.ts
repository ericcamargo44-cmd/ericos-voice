import "dotenv/config";
import {
    acquireRealtimeLease,
    getRealtimeGuardSnapshot,
    releaseRealtimeLease,
    RealtimeGuardError,
  } from "./runtime/realtimeGuard.js";
import {
  createLocalOriginGuard,
  getToolAuditSource,
  validateLocalClientOrigin,
} from "./runtime/localRequestSecurity.js";
import cors from "cors";
import express, {
    type Request,
    type Response,
  } from "express";
import { z } from "zod";

import {
  toCompletedAnalysisResult,
} from "./analysis/presentation.js";
import {
  getAnalysisById,
} from "./db/analysisRepository.js";

import {
    getRecentProjects,
    getRecentToolRuns,
    getRecentWorkouts,
    saveProject,
    saveWorkout,
  } from "./db/repository.js";

  import {
    OpenWakeWordService,
    type WakeDetectedEvent,
    type WakeStatus,
  } from "./wake/openWakeWordService.js";

import {
  executeRegisteredTool,
  ToolNotFoundError,
  ToolValidationError,
} from "./tools/executor.js";

import {
  listRegisteredTools,
} from "./tools/registry.js";
import { lunaInstructions } from "./luna/instructions.js";
import {
  LunaTextBudgetError,
  LunaTextDuplicateError,
  lunaTextInputSchema,
  runLunaTextTurn,
} from "./luna/textTurn.js";
const app = express();
const wakeWordService =
  new OpenWakeWordService();

const wakeEventClients =
  new Set<Response>();

function sendServerEvent(
  response: Response,
  eventName: string,
  data: unknown,
) {
  response.write(
    `event: ${eventName}\n`,
  );

  response.write(
    `data: ${JSON.stringify(data)}\n\n`,
  );
}

function broadcastWakeEvent(
  eventName: string,
  data: unknown,
) {
  for (
    const client of wakeEventClients
  ) {
    sendServerEvent(
      client,
      eventName,
      data,
    );
  }
}

wakeWordService.on(
  "wake_status",
  (status: WakeStatus) => {
    broadcastWakeEvent(
      "wake_status",
      status,
    );
  },
);

wakeWordService.on(
  "wake_detected",
  (event: WakeDetectedEvent) => {
    console.log(
      `Wake phrase detected with score ${event.score.toFixed(3)}.`,
    );

    broadcastWakeEvent(
      "wake_detected",
      event,
    );
  },
);

wakeWordService.on(
  "wake_error",
  (event: { message: string }) => {
    console.error(
      "Wake listener error:",
      event.message,
    );

    broadcastWakeEvent(
      "wake_error",
      event,
    );
  },
);
const port = Number(process.env.SERVER_PORT ?? 3001);
const serverHost = "127.0.0.1";
const clientOrigin =
  validateLocalClientOrigin(
    process.env.CLIENT_ORIGIN ?? "http://localhost:5173",
  );

const workoutSchema = z.object({
  summary: z.string().trim().min(1).max(3000),
  rawTranscript: z.string().trim().max(6000).optional(),
});

const projectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  objective: z.string().trim().min(1).max(3000),
  rawTranscript: z.string().trim().max(6000).optional(),
});

const analysisIdSchema = z.string().trim().min(1).max(200);

app.use(
  createLocalOriginGuard(clientOrigin),
);

app.use(
  cors({
    origin: clientOrigin,
  }),
);

app.use(express.json({
  limit: "64kb",
  strict: true,
}));

app.use((
  error: unknown,
  _request: Request,
  response: Response,
  next: (error?: unknown) => void,
) => {
  if (error instanceof SyntaxError ||
      (typeof error === "object" && error !== null &&
       "type" in error && error.type === "entity.too.large")) {
    response.status(
      "type" in Object(error) &&
      (error as { type?: string }).type === "entity.too.large"
        ? 413
        : 400,
    ).json({
      error: "Invalid or oversized JSON request body.",
    });
    return;
  }

  next(error);
});

function getIdleTimeoutSeconds(): number {
  const configuredValue = Number(
    process.env.IDLE_TIMEOUT_SECONDS ?? 45,
  );

  if (!Number.isFinite(configuredValue)) {
    return 45;
  }

  return Math.max(15, configuredValue);
}

function getTerraTimeoutMs(): number {
  const configuredValue = Number(
    process.env.TERRA_TIMEOUT_MS ?? 120_000,
  );

  if (!Number.isFinite(configuredValue)) {
    return 120_000;
  }

  return Math.min(
    150_000,
    Math.max(1_000, Math.floor(configuredValue)),
  );
}

app.get("/health", (_request: Request, response: Response) => {
  response.status(200).json({
    status: "ok",
    service: "ericos-voice-server",
    timestamp: new Date().toISOString(),
  });
});

app.post(
    "/api/realtime/session",
    async (
      request: Request,
      response: Response,
    ) => {
      const apiKey =
        process.env.OPENAI_API_KEY;
  
      const model =
        process.env.REALTIME_MODEL ??
        "gpt-realtime-2.1-mini";
  
      const ownerId =
        request
          .header("x-ericos-client-id")
          ?.trim() ||
        "unknown-ericos-client";
  
      let leaseId: string | null = null;
  
      if (!apiKey) {
        response.status(500).json({
          error:
            "OPENAI_API_KEY is not configured on the server.",
        });
  
        return;
      }
  
      try {
        const lease =
          acquireRealtimeLease(
            ownerId,
          );
  
        leaseId = lease.leaseId;
  
        const openAIResponse =
          await fetch(
            "https://api.openai.com/v1/realtime/client_secrets",
            {
              method: "POST",
              headers: {
                Authorization:
                  `Bearer ${apiKey}`,
                "Content-Type":
                  "application/json",
              },
              body: JSON.stringify({
                session: {
                  type: "realtime",
                  model,
                },
              }),
            },
          );
  
        const data =
          (await openAIResponse.json()) as {
            value?: string;
            error?: {
              message?: string;
            };
          };
  
        if (
          !openAIResponse.ok ||
          !data.value
        ) {
          console.error(
            "OpenAI session creation failed:",
            data,
          );
  
          releaseRealtimeLease(
            lease.leaseId,
          );
  
          leaseId = null;
  
          response
            .status(
              openAIResponse.status ||
                500,
            )
            .json({
              error:
                data.error?.message ??
                "OpenAI did not return a temporary client credential.",
            });
  
          return;
        }
  
        response.status(200).json({
          clientSecret: data.value,
          model,
          idleTimeoutSeconds:
            getIdleTimeoutSeconds(),
          terraTimeoutMs:
            getTerraTimeoutMs(),
          lunaInstructions,
  
          leaseId: lease.leaseId,
          guard: lease.guard,
        });
      } catch (error) {
        if (leaseId) {
          releaseRealtimeLease(
            leaseId,
          );
  
          leaseId = null;
        }
  
        if (
          error instanceof
          RealtimeGuardError
        ) {
          response
            .status(
              error.statusCode,
            )
            .json({
              error: error.message,
              code: error.code,
              guard: error.guard,
            });
  
          return;
        }
  
        console.error(
          "Realtime session error:",
          error,
        );
  
        response.status(500).json({
          error:
            "Unable to create the Realtime session.",
        });
      }
    },
  );
app.get(
    "/api/realtime/guard",
    (_req, res) => {
      res.json(
        getRealtimeGuardSnapshot(),
      );
    },
  );

  app.post(
    "/api/realtime/session/end",
    (req, res) => {
      const bodyLeaseId =
        typeof req.body?.leaseId ===
        "string"
          ? req.body.leaseId
          : "";
  
      const queryLeaseId =
        typeof req.query.leaseId ===
        "string"
          ? req.query.leaseId
          : "";
  
      const leaseId =
        bodyLeaseId ||
        queryLeaseId;
  
      if (!leaseId) {
        res.status(400).json({
          error:
            "A leaseId is required.",
        });
  
        return;
      }
  
      const guard =
        releaseRealtimeLease(
          leaseId,
        );
  
      res.json({
        ok: true,
        guard,
      });
    },
  );
app.get(
  "/api/briefing/today",
  (_request: Request, response: Response) => {
    const formattedDate = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    }).format(new Date());

    response.status(200).json({
      date: formattedDate,
      calendarConnected: false,
      priorities: [
        "Handle your most important work responsibility.",
        "Choose either your planned workout or a recovery session.",
        "Move EricOS forward by one defined milestone.",
      ],
      note:
        "Google Calendar is not connected yet, so calendar events are not included.",
    });
  },
);

app.post(
  "/api/logs/workouts",
  (request: Request, response: Response) => {
    const parsed = workoutSchema.safeParse(request.body);

    if (!parsed.success) {
      response.status(400).json({
        error: "Invalid workout entry.",
        details: parsed.error.flatten(),
      });

      return;
    }

    try {
      const record = saveWorkout(parsed.data);

      response.status(201).json({
        saved: true,
        record,
      });
    } catch (error) {
      console.error("Workout logging failed:", error);

      response.status(500).json({
        error: "Unable to save the workout entry.",
      });
    }
  },
);

app.get(
  "/api/logs/workouts",
  (_request: Request, response: Response) => {
    try {
      const records = getRecentWorkouts();

      response.status(200).json({
        records,
      });
    } catch (error) {
      console.error("Workout retrieval failed:", error);

      response.status(500).json({
        error: "Unable to retrieve workouts.",
      });
    }
  },
);

app.post(
  "/api/logs/projects",
  (request: Request, response: Response) => {
    const parsed = projectSchema.safeParse(request.body);

    if (!parsed.success) {
      response.status(400).json({
        error: "Invalid project entry.",
        details: parsed.error.flatten(),
      });

      return;
    }

    try {
        const result = saveProject(parsed.data);

        response.status(201).json({
          saved: true,
          ...result,
        });
    } catch (error) {
      console.error("Project logging failed:", error);

      response.status(500).json({
        error: "Unable to save the project entry.",
      });
    }
  },
);

app.get(
  "/api/logs/projects",
  (_request: Request, response: Response) => {
    try {
      const records = getRecentProjects();

      response.status(200).json({
        records,
      });
    } catch (error) {
      console.error("Project retrieval failed:", error);

      response.status(500).json({
        error: "Unable to retrieve projects.",
      });
    }
  },
);
app.get(
  "/api/analyses/:analysisId",
  (
    request: Request<{ analysisId: string }>,
    response: Response,
  ) => {
    try {
      const parsedAnalysisId = analysisIdSchema.safeParse(
        request.params.analysisId,
      );

      if (!parsedAnalysisId.success) {
        response.status(400).json({
          error: "Invalid analysis ID.",
        });
        return;
      }

      const analysis = getAnalysisById(
        parsedAnalysisId.data,
      );

      if (!analysis) {
        response.status(404).json({
          error: "Analysis not found.",
        });
        return;
      }

      const result = toCompletedAnalysisResult(analysis);

      if (!result) {
        response.status(409).json({
          error: "Analysis is not complete.",
          status: analysis.status,
        });
        return;
      }

      response.status(200).json({ result });
    } catch (error) {
      console.error("Analysis retrieval failed:", error);
      response.status(500).json({
        error: "Unable to retrieve the analysis.",
      });
    }
  },
);

app.get(
    "/api/tools",
    (_request: Request, response: Response) => {
      response.status(200).json({
        tools: listRegisteredTools(),
      });
    },
  );
  
  app.post(
  "/api/tools/:toolName",
  async (
    request: Request<{ toolName: string }>,
    response: Response,
  ) => {
    const { toolName } = request.params;
  
      try {
        const execution = await executeRegisteredTool(
          toolName,
          request.body,
          getToolAuditSource(request.get("X-EricOS-Tool-Source")),
        );
  
        response.status(200).json({
          ok: true,
          ...execution,
        });
      } catch (error) {
        if (error instanceof ToolNotFoundError) {
          response.status(404).json({
            error: error.message,
          });
  
          return;
        }
  
        if (error instanceof ToolValidationError) {
          response.status(400).json({
            error: error.message,
            details: error.details,
          });
  
          return;
        }
  
        console.error(
          `Tool execution failed: ${toolName}`,
          error,
        );
  
        response.status(500).json({
          error: "The requested tool failed.",
        });
      }
    },
  );
  
  app.get(
    "/api/tool-runs",
    (_request: Request, response: Response) => {
      try {
        response.status(200).json({
          records: getRecentToolRuns(),
        });
      } catch (error) {
        console.error(
          "Tool-run retrieval failed:",
          error,
        );
  
        response.status(500).json({
          error: "Unable to retrieve tool runs.",
        });
      }
    },
  );

  app.get(
  "/api/wake/status",
  (
    _request: Request,
    response: Response,
  ) => {
    response.status(200).json(
      wakeWordService.getStatus(),
    );
  },
);

app.post(
  "/api/wake/start",
  (
    _request: Request,
    response: Response,
  ) => {
    try {
      const status =
        wakeWordService.start();

      response.status(200).json(
        status,
      );
    } catch (error) {
      console.error(
        "Unable to start wake listener:",
        error,
      );

      response.status(500).json({
        error:
          error instanceof Error
            ? error.message
            : "Unable to start wake listener.",
      });
    }
  },
);

app.post(
  "/api/wake/pause",
  (
    _request: Request,
    response: Response,
  ) => {
    const status =
      wakeWordService.pause();

    response.status(200).json(
      status,
    );
  },
);

app.get(
  "/api/wake/events",
  (
    request: Request,
    response: Response,
  ) => {
    response.setHeader(
      "Content-Type",
      "text/event-stream",
    );

    response.setHeader(
      "Cache-Control",
      "no-cache",
    );

    response.setHeader(
      "Connection",
      "keep-alive",
    );

    response.flushHeaders();

    wakeEventClients.add(response);

    sendServerEvent(
      response,
      "wake_status",
      wakeWordService.getStatus(),
    );

    const keepAlive =
      setInterval(() => {
        response.write(
          ": keep-alive\n\n",
        );
      }, 25_000);

    request.on("close", () => {
      clearInterval(keepAlive);
      wakeEventClients.delete(response);
    });
  },
);
app.post(
  "/api/luna/text-turn",
  async (request: Request, response: Response) => {
    const parsed = lunaTextInputSchema.safeParse(request.body);
    if (!parsed.success) {
      response.status(400).json({
        error: "Enter a message between 1 and 4,000 characters.",
      });
      return;
    }

    if (!process.env.OPENAI_API_KEY) {
      response.status(503).json({ error: "Luna text is not configured." });
      return;
    }

    try {
      response.status(200).json(await runLunaTextTurn(parsed.data));
    } catch (error) {
      if (error instanceof LunaTextBudgetError) {
        response.status(429).json({
          error:
            "Luna text has reached its local usage limit. Try again after the limit resets.",
          code: error.violation.code,
        });
        return;
      }
      if (error instanceof LunaTextDuplicateError) {
        response.status(409).json({
          error: "That Luna text request was already submitted.",
          code: "LUNA_TEXT_DUPLICATE",
        });
        return;
      }
      console.error("Luna text turn failed:",
        error instanceof Error ? error.name : "unknown error");
      response.status(502).json({
        error: "Luna could not complete that text request.",
      });
    }
  },
);

const httpServer = app.listen(port, serverHost, () => {
  console.log(`EricOS server running at http://localhost:${port}`);
});

void httpServer;

function releaseWakeWordService() {
    wakeWordService.release();
    httpServer.close();
  }
  
  process.on(
    "SIGINT",
    releaseWakeWordService,
  );
  
  process.on(
    "SIGTERM",
    releaseWakeWordService,
  );
