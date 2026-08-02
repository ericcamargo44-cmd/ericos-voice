import "dotenv/config";

import cors from "cors";
import express, { type Request, type Response } from "express";
import { z } from "zod";

import {
    getRecentProjects,
    getRecentToolRuns,
    getRecentWorkouts,
    saveProject,
    saveWorkout,
  } from "./db/repository.js";

import {
  executeRegisteredTool,
  ToolNotFoundError,
  ToolValidationError,
} from "./tools/executor.js";

import {
  listRegisteredTools,
} from "./tools/registry.js";
const app = express();

const port = Number(process.env.SERVER_PORT ?? 3001);
const clientOrigin =
  process.env.CLIENT_ORIGIN ?? "http://localhost:5173";

const workoutSchema = z.object({
  summary: z.string().trim().min(1).max(3000),
  rawTranscript: z.string().trim().max(6000).optional(),
});

const projectSchema = z.object({
  name: z.string().trim().min(1).max(200),
  objective: z.string().trim().min(1).max(3000),
  rawTranscript: z.string().trim().max(6000).optional(),
});

app.use(
  cors({
    origin: clientOrigin,
  }),
);

app.use(express.json());

function getIdleTimeoutSeconds(): number {
  const configuredValue = Number(
    process.env.IDLE_TIMEOUT_SECONDS ?? 45,
  );

  if (!Number.isFinite(configuredValue)) {
    return 45;
  }

  return Math.max(15, configuredValue);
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
  async (_request: Request, response: Response) => {
    const apiKey = process.env.OPENAI_API_KEY;
    const model =
      process.env.REALTIME_MODEL ?? "gpt-realtime-2.1-mini";

    if (!apiKey) {
      response.status(500).json({
        error: "OPENAI_API_KEY is not configured on the server.",
      });
      return;
    }

    try {
      const openAIResponse = await fetch(
        "https://api.openai.com/v1/realtime/client_secrets",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            session: {
              type: "realtime",
              model,
            },
          }),
        },
      );

      const data = (await openAIResponse.json()) as {
        value?: string;
        error?: {
          message?: string;
        };
      };

      if (!openAIResponse.ok || !data.value) {
        console.error("OpenAI session creation failed:", data);

        response.status(openAIResponse.status || 500).json({
          error:
            data.error?.message ??
            "OpenAI did not return a temporary client credential.",
        });

        return;
      }

      response.status(200).json({
        clientSecret: data.value,
        model,
        idleTimeoutSeconds: getIdleTimeoutSeconds(),
      });
    } catch (error) {
      console.error("Realtime session error:", error);

      response.status(500).json({
        error: "Unable to create the Realtime session.",
      });
    }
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
          "voice",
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
app.listen(port, () => {
  console.log(`EricOS server running at http://localhost:${port}`);
});