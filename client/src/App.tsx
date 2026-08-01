import { useRef, useState } from "react";
import {
  RealtimeAgent,
  RealtimeSession,
  tool,
  type RealtimeItem,
} from "@openai/agents/realtime";
import { z } from "zod";

import "./App.css";

const API_BASE_URL = "http://localhost:3001";

type ConnectionStatus =
  | "Disconnected"
  | "Connecting"
  | "Listening"
  | "Thinking"
  | "Speaking"
  | "Error";

type SkillName =
  | "General"
  | "Morning Briefing"
  | "Workout Coach"
  | "Project Manager";

type DisplayMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

type SessionResponse = {
  clientSecret?: string;
  model?: string;
  idleTimeoutSeconds?: number;
  error?: string;
};

type BriefingResponse = {
  date: string;
  calendarConnected: boolean;
  priorities: string[];
  note: string;
};

type ToolExecutionResponse<T> = {
  ok: boolean;
  tool: string;
  access: "read" | "write";
  approvalRequired: boolean;
  result: T;
};

async function readJsonResponse<T>(
  response: Response,
): Promise<T> {
  const data = (await response.json()) as T & {
    error?: string;
  };

  if (!response.ok) {
    throw new Error(
      data.error ?? `Request failed with status ${response.status}.`,
    );
  }

  return data;
}

async function postJson<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  return readJsonResponse<T>(response);
}
async function callTool<T>(
  toolName: string,
  input: Record<string, unknown>,
): Promise<T> {
  const execution =
    await postJson<ToolExecutionResponse<T>>(
      `/api/tools/${toolName}`,
      input,
    );

  return execution.result;
}

function convertHistoryItem(
  item: RealtimeItem,
): DisplayMessage | null {
  if (
    item.type !== "message" ||
    (item.role !== "user" && item.role !== "assistant")
  ) {
    return null;
  }

  const text = item.content
    .map((contentPart) => {
      switch (contentPart.type) {
        case "input_text":
        case "output_text":
          return contentPart.text;

        case "input_audio":
        case "output_audio":
          return contentPart.transcript ?? "";

        default:
          return "";
      }
    })
    .filter(Boolean)
    .join(" ")
    .trim();

  if (!text) {
    return null;
  }

  return {
    id: item.itemId,
    role: item.role,
    text,
  };
}

function detectSkillFromText(text: string): SkillName {
  const normalizedText = text.toLowerCase();

  if (
    normalizedText.includes("morning briefing") ||
    normalizedText.includes("brief me on my day")
  ) {
    return "Morning Briefing";
  }

  if (
    normalizedText.includes("workout check-in") ||
    normalizedText.includes("workout check in") ||
    normalizedText.includes("log my workout") ||
    normalizedText.includes("record my workout")
  ) {
    return "Workout Coach";
  }

  const containsProjectAction =
    normalizedText.includes("create a project") ||
    normalizedText.includes("create a new project") ||
    normalizedText.includes("start a project") ||
    normalizedText.includes("make a project");

  if (containsProjectAction) {
    return "Project Manager";
  }

  return "General";
}

function App() {
  const sessionRef = useRef<RealtimeSession | null>(null);
  const idleTimerRef =
    useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleTimeoutMsRef = useRef(45_000);
  const lastRoutedUserMessageRef = useRef<string | null>(null);

  const [status, setStatus] =
    useState<ConnectionStatus>("Disconnected");
  const [activeSkill, setActiveSkill] =
    useState<SkillName>("General");
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [errorMessage, setErrorMessage] = useState("");
  const [noticeMessage, setNoticeMessage] = useState("");

  const isConnected =
    status !== "Disconnected" &&
    status !== "Connecting" &&
    status !== "Error";

  function clearIdleTimer() {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }

  function closeConversation(
    notice = "",
    nextStatus: ConnectionStatus = "Disconnected",
  ) {
    clearIdleTimer();

    const session = sessionRef.current;
    sessionRef.current = null;

    session?.close();

    setStatus(nextStatus);
    setActiveSkill("General");

    if (notice) {
      setNoticeMessage(notice);
    }
  }

  function resetIdleTimer() {
    clearIdleTimer();

    idleTimerRef.current = setTimeout(() => {
      closeConversation(
        "Session closed automatically after 45 seconds of inactivity.",
      );
    }, idleTimeoutMsRef.current);
  }

  async function startConversation() {
    if (sessionRef.current) {
      return;
    }

    setStatus("Connecting");
    setErrorMessage("");
    setNoticeMessage("");
    setMessages([]);
    setActiveSkill("General");
    lastRoutedUserMessageRef.current = null;

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/realtime/session`,
        {
          method: "POST",
        },
      );

      const data = await readJsonResponse<SessionResponse>(
        response,
      );

      if (!data.clientSecret || !data.model) {
        throw new Error(
          "The server did not return a valid voice session.",
        );
      }

      idleTimeoutMsRef.current =
        (data.idleTimeoutSeconds ?? 45) * 1000;

      const morningBriefingTool = tool({
        name: "get_morning_briefing",
        description:
          'Use this tool when Eric explicitly says "morning briefing" or asks to be briefed on his day.',
        parameters: z.object({
          request: z
            .string()
            .describe("Eric's morning briefing request."),
        }),
        async execute() {
          setActiveSkill("Morning Briefing");
          resetIdleTimer();
        
          const briefing = await callTool<BriefingResponse>(
            "get_today_context",
            {},
          );
        
          return JSON.stringify(briefing);
        },
      });

      const saveWorkoutTool = tool({
        name: "save_workout_checkin",
        description:
          'Use this tool exactly once when Eric explicitly says "workout check-in," asks to log a workout, or reports a workout and asks for it to be recorded.',
        parameters: z.object({
          summary: z
            .string()
            .describe(
              "A concise, factual summary of the workout. Do not invent sets, reps, duration, pain, or exercises.",
            ),
          rawTranscript: z
            .string()
            .describe(
              "Eric's original workout report as accurately as possible.",
            ),
        }),
        async execute({ summary, rawTranscript }) {
          setActiveSkill("Workout Coach");
          resetIdleTimer();

          const result = await callTool<{
            id: string;
            summary: string;
          }>("save_workout", {
            summary,
            rawTranscript,
          });
          
          return [
            "The workout was saved successfully.",
            `Saved summary: ${result.summary}`,
          ].join(" ");
        },
      });

      const createProjectTool = tool({
        name: "create_project_capture",
        description:
          "Use this tool exactly once when Eric explicitly asks to create, start, or capture a new project.",
        parameters: z.object({
          name: z
            .string()
            .describe(
              "A short, descriptive name for the project.",
            ),
          objective: z
            .string()
            .describe(
              "What Eric is trying to build, solve, or accomplish.",
            ),
          rawTranscript: z
            .string()
            .describe(
              "Eric's original project request as accurately as possible.",
            ),
        }),
        async execute({ name, objective, rawTranscript }) {
          setActiveSkill("Project Manager");
          resetIdleTimer();

          const result = await callTool<{
            id: string;
            name: string;
            objective: string;
          }>("create_project", {
            name,
            objective,
            rawTranscript,
          });
          
          return [
            "The project was captured successfully.",
            `Project name: ${result.name}.`,
            `Objective: ${result.objective}`,
          ].join(" ");
        },
      });

      const agent = new RealtimeAgent({
        name: "EricOS",
        instructions: `
You are EricOS, Eric's desktop voice assistant.

GENERAL STYLE
- Speak casually and naturally.
- Keep spoken responses concise unless Eric asks for more.
- Ask no more than one question at a time.
- Be practical, direct, and willing to challenge weak reasoning.
- Never claim something was saved unless the relevant tool succeeds.

ROUTING RULES
- If Eric explicitly says "morning briefing" or asks to be briefed on his day, call get_morning_briefing before answering.
- If Eric explicitly says "workout check-in," asks to log his workout, or asks to record a workout report, call save_workout_checkin exactly once before confirming that it was saved.
- If Eric asks to create, start, or capture a new project, call create_project_capture exactly once before confirming that it was created.
- Do not call a logging tool when Eric is merely asking how a feature works or giving a hypothetical example.

MORNING BRIEFING
- Clearly mention that Google Calendar is not connected yet.
- Read the priorities naturally rather than reading raw JSON.
- Finish with one suggested first action.

WORKOUT CHECK-INS
- Preserve the exercises, durations, energy, soreness, and pain details Eric actually states.
- Do not invent missing numbers.
- After saving, briefly summarize what was recorded.

PROJECT CAPTURE
- Choose a short project name.
- Capture the actual objective Eric described.
- Do not generate a giant roadmap yet.
- After saving, briefly state the project name and immediate objective.

External actions are not enabled yet.
        `.trim(),
        tools: [
          morningBriefingTool,
          saveWorkoutTool,
          createProjectTool,
        ],
      });

      const session = new RealtimeSession(agent, {
        model: data.model,
      });

      sessionRef.current = session;

      session.on("history_updated", (history) => {
        if (sessionRef.current !== session) {
          return;
        }

        resetIdleTimer();

        const displayMessages = history
          .map(convertHistoryItem)
          .filter(
            (message): message is DisplayMessage =>
              message !== null,
          );

        setMessages(displayMessages);

        const latestUserMessage = [...displayMessages]
          .reverse()
          .find((message) => message.role === "user");

        if (
          latestUserMessage &&
          latestUserMessage.id !==
            lastRoutedUserMessageRef.current
        ) {
          lastRoutedUserMessageRef.current =
            latestUserMessage.id;

          setActiveSkill(
            detectSkillFromText(latestUserMessage.text),
          );
        }
      });

      session.on("agent_start", () => {
        if (sessionRef.current !== session) {
          return;
        }

        resetIdleTimer();
        setStatus("Thinking");
      });

      session.on("agent_tool_start", () => {
        if (sessionRef.current !== session) {
          return;
        }

        resetIdleTimer();
        setStatus("Thinking");
      });

      session.on("agent_tool_end", () => {
        if (sessionRef.current !== session) {
          return;
        }

        resetIdleTimer();
      });

      session.on("audio_start", () => {
        if (sessionRef.current !== session) {
          return;
        }

        resetIdleTimer();
        setStatus("Speaking");
      });

      session.on("audio_stopped", () => {
        if (sessionRef.current !== session) {
          return;
        }

        resetIdleTimer();
        setStatus("Listening");
      });

      session.on("transport_event", (event) => {
        if (sessionRef.current !== session) {
          return;
        }

        const rawEvent = event as {
          type?: string;
        };

        if (
          rawEvent.type ===
            "input_audio_buffer.speech_started" ||
          rawEvent.type ===
            "input_audio_buffer.speech_stopped"
        ) {
          resetIdleTimer();
        }
      });

      session.on("error", (error) => {
        console.error("Realtime session error:", error);

        if (sessionRef.current !== session) {
          return;
        }

        setErrorMessage(
          "The voice session encountered an error.",
        );

        closeConversation("", "Error");
      });

      await session.connect({
        apiKey: data.clientSecret,
      });

      setStatus("Listening");
      resetIdleTimer();
    } catch (error) {
      console.error(error);

      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Unable to start the conversation.",
      );

      closeConversation("", "Error");
    }
  }

  function stopConversation() {
    closeConversation();
  }

  return (
    <main className="app-shell">
      <section className="assistant-card">
        <header>
          <p className="eyebrow">Desktop voice assistant</p>
          <h1>EricOS Voice</h1>

          <div className="assistant-state">
            <div
              className={`status status-${status.toLowerCase()}`}
            >
              <span className="status-dot" />
              {status}
            </div>

            <div className="active-skill">
              <span>Active skill</span>
              <strong>{activeSkill}</strong>
            </div>
          </div>
        </header>

        <div className="controls">
          <button
            className="primary-button"
            type="button"
            onClick={startConversation}
            disabled={
              status === "Connecting" || isConnected
            }
          >
            {status === "Connecting"
              ? "Connecting..."
              : "Start conversation"}
          </button>

          <button
            className="secondary-button"
            type="button"
            onClick={stopConversation}
            disabled={!isConnected}
          >
            Stop conversation
          </button>
        </div>

        <p className="instruction">
          Try “Morning briefing,” “Workout check-in,” or
          “Create a new project.”
        </p>

        {noticeMessage && (
          <div className="notice-message">
            {noticeMessage}
          </div>
        )}

        {errorMessage && (
          <div className="error-message">{errorMessage}</div>
        )}

        <section className="transcript">
          <h2>Transcript</h2>

          {messages.length === 0 ? (
            <p className="empty-message">
              Your conversation will appear here.
            </p>
          ) : (
            <div className="message-list">
              {messages.map((message) => (
                <article
                  className={`message message-${message.role}`}
                  key={message.id}
                >
                  <strong>
                    {message.role === "user"
                      ? "Eric"
                      : "EricOS"}
                  </strong>

                  <p>{message.text}</p>
                </article>
              ))}
            </div>
          )}
        </section>
      </section>
    </main>
  );
}

export default App;