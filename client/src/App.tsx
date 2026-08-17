import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  RealtimeAgent,
  RealtimeSession,
  tool,
  type RealtimeItem,
} from "@openai/agents/realtime";
import { z } from "zod";

import "./App.css";
import {
  AnalysisActivityGate,
  AnalysisOperationIdStore,
  hasSufficientAnalysisWindow,
} from "./lib/analysis";
import {
  createAnalysisRealtimeTools,
} from "./lib/analysisRealtimeTools";
import {
  ANALYSIS_HISTORY_LIMIT,
  loadBoundedAnalysisHistory,
  loadPersistedAnalysis,
} from "./lib/analysisHistory";
import {
  getAnalysisPanelState,
} from "./lib/analysisPresentation";
import { TEXT_HISTORY_LIMIT } from "./lib/textComposer";
import {
  FitnessOperationIdStore,
} from "./lib/fitness";
import {
  createFitnessRealtimeTools,
} from "./lib/fitnessRealtimeTools";
import {
  createFitnessCoachRealtimeTool,
} from "./lib/fitnessCoachRealtimeTools";
import {
  createProgressionRealtimeTools,
} from "./lib/progressionRealtimeTools";
import {
  createRecoveryRealtimeTools,
} from "./lib/recoveryRealtimeTools";
import {
  createTemplateRealtimeTools,
} from "./lib/templateRealtimeTools";
import type {
  AnalysisResult,
  AnalysisSummary,
  AnalysisWebMode,
} from "./types/analysis";
import type {
  WorkoutImportConfirmation,
  WorkoutImportPreview,
} from "./lib/workoutImport";

const AnalysisPanel = lazy(
  () => import("./components/AnalysisPanel"),
);
const WorkoutImportPanel = lazy(
  () => import("./components/WorkoutImportPanel"),
);
const TextComposer = lazy(
  () => import("./components/TextComposer"),
);
const FitnessWorkspace = lazy(
  () => import("./components/FitnessWorkspace"),
);
const HANDS_FREE_STORAGE_KEY =
  "ericos:hands-free-armed";
  const CLIENT_ID_STORAGE_KEY =
  "ericos:client-id";

  type RealtimeGuardSnapshot = {
    monthSeconds: number;
    monthlyLimitSeconds: number;
    remainingMonthlySeconds: number;
    dailyStarts: number;
    dailyStartLimit: number;
    maxSessionSeconds: number;
    activeSession: boolean;
    activeSince: string | null;
  };
const API_BASE_URL = "http://localhost:3001";

type ConnectionStatus =
  | "Disconnected"
  | "Connecting"
  | "Listening"
  | "Thinking"
  | "Speaking"
  | "Error";
  type WakeListenerState =
  | "unconfigured"
  | "paused"
  | "starting"
  | "listening"
  | "error";

type WakeStatusResponse = {
  state: WakeListenerState;
  configured: boolean;
  phrase: "hey_jarvis";
  deviceIndex: number;
  threshold: number;
  processRunning: boolean;
  lastDetectionAt: string | null;
  lastScore: number | null;
  lastError: string | null;
};

type SkillName =
  | "General"
  | "Morning Briefing"
  | "Workout Coach"
  | "Fitness Coach"
  | "Project Manager"
  | "Deep Analysis";

type DisplayMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
};

type SessionResponse = {
  clientSecret?: string;
  model?: string;
  idleTimeoutSeconds?: number;
  terraTimeoutMs?: number;
  leaseId?: string;
  guard?: RealtimeGuardSnapshot;
  lunaInstructions: string;
  error?: string;
};

type AppView = "assistant" | "current" | "history" |
  "templates" | "import" | "analysis";

type TextTurnResponse = {
  reply: string;
  skill: SkillName;
  analysisId?: string;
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

type ProjectStatus =
  | "captured"
  | "active"
  | "paused"
  | "completed"
  | "archived";

type ProjectRecord = {
  id: string;
  name: string;
  objective: string;
  status: ProjectStatus;
  currentMilestone: string | null;
  nextAction: string | null;
  rawTranscript: string | null;
  operationId: string | null;
  source: string;
  createdAt: string;
  updatedAt: string;
};

type CreateProjectResult = {
  record: ProjectRecord;
  created: boolean;
};
type WorkoutType =
  | "push"
  | "pull"
  | "legs"
  | "upper"
  | "lower"
  | "basketball"
  | "cardio"
  | "recovery"
  | "mobility"
  | "mixed"
  | "other";

type WorkoutExercise = {
  name: string;
  sets?: number;
  reps?: string;
  weight?: number;
  weightUnit?: "lb" | "kg";
  notes?: string;
};

type WorkoutRecord = {
  id: string;
  performedAt: string | null;
  workoutType: WorkoutType;
  durationMinutes: number | null;
  basketballMinutes: number | null;
  exercises: WorkoutExercise[] | null;
  energyBefore: number | null;
  energyAfter: number | null;
  sorenessNotes: string | null;
  painNotes: string | null;
  summary: string;
  rawTranscript: string | null;
  source: string;
  createdAt: string;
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
async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 8_000,
) {
  const controller =
    new AbortController();

  const timeout = setTimeout(
    () => {
      controller.abort();
    },
    timeoutMs,
  );

  try {
    return await fetch(input, {
      ...init,
      signal:
        controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}
function getFriendlyErrorMessage(
  error: unknown,
) {
  if (
    error instanceof DOMException &&
    error.name === "AbortError"
  ) {
    return (
      "The EricOS server took too long " +
      "to respond."
    );
  }

  if (
    error instanceof TypeError &&
    error.message
      .toLowerCase()
      .includes("fetch")
  ) {
    return (
      "Unable to reach the EricOS server " +
      "on port 3001."
    );
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "An unexpected EricOS error occurred.";
}
async function postJson<T>(
  path: string,
  body: Record<string, unknown>,
  timeoutMs = 8_000,
  additionalHeaders: Record<string, string> = {},
): Promise<T> {
  const response =
    await fetchWithTimeout(
      `${API_BASE_URL}${path}`,
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/json",
          ...additionalHeaders,
        },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );

  return readJsonResponse<T>(
    response,
  );
}

async function callTool<T>(
  toolName: string,
  input: Record<string, unknown>,
  timeoutMs = 8_000,
  source: "ui" | "voice" = "ui",
): Promise<T> {
  const execution =
    await postJson<ToolExecutionResponse<T>>(
      `/api/tools/${toolName}`,
      input,
      timeoutMs,
      { "X-EricOS-Tool-Source": source },
    );

  return execution.result;
}

async function fetchAnalysisResult(
  analysisId: string,
) {
  const response = await fetchWithTimeout(
    `${API_BASE_URL}/api/analyses/${encodeURIComponent(analysisId)}`,
  );

  return readJsonResponse<{
    result: AnalysisResult;
  }>(response);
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
  const [activeProjects, setActiveProjects] =
  useState<ProjectRecord[]>([]);
  const wakeEventsRef =
  useRef<EventSource | null>(null);
  const assistantUnmuteTimerRef =
  useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const conversationStartInFlightRef =
  useRef(false);

const realtimeLeaseIdRef =
  useRef<string | null>(null);

const hardSessionTimerRef =
  useRef<
    ReturnType<typeof setTimeout>
    | null
  >(null);
const hardSessionDeadlineRef =
  useRef<number | null>(null);
const terraTimeoutMsRef = useRef(120_000);
const analysisActivityRef = useRef(
  new AnalysisActivityGate(),
);
const analysisOperationIdsRef = useRef(
  new AnalysisOperationIdStore(
    () => crypto.randomUUID(),
  ),
);
const fitnessOperationIdsRef = useRef(
  new FitnessOperationIdStore(
    () => crypto.randomUUID(),
  ),
);

  const [
    realtimeGuard,
    setRealtimeGuard,
  ] =
    useState<
      RealtimeGuardSnapshot | null
    >(null);
const wakeAudioContextRef =
  useRef<AudioContext | null>(null);

const handsFreeArmedRef =
  useRef(false);

const wakeResumeInFlightRef =
  useRef(false);

  const [
    handsFreeArmed,
    setHandsFreeArmed,
  ] = useState(false);
  
  const [
    wakeListenerState,
    setWakeListenerState,
  ] =
    useState<WakeListenerState>(
      "paused",
    );
  
  const [
    wakeErrorMessage,
    setWakeErrorMessage,
  ] = useState("");
const [projectsLoading, setProjectsLoading] =
  useState(false);
  const [status, setStatus] =
    useState<ConnectionStatus>("Disconnected");
  const [activeSkill, setActiveSkill] =
    useState<SkillName>("General");
    const [recentWorkouts, setRecentWorkouts] =
  useState<WorkoutRecord[]>([]);

const [workoutsLoading, setWorkoutsLoading] =
  useState(false);
  const [analysisInFlight, setAnalysisInFlight] =
    useState(false);
  const [latestAnalysis, setLatestAnalysis] =
    useState<AnalysisResult | null>(null);
  const [analysisError, setAnalysisError] =
    useState("");
  const [analysisWebMode, setAnalysisWebMode] =
    useState<AnalysisWebMode>("off");
  const [recentAnalyses, setRecentAnalyses] =
    useState<AnalysisSummary[]>([]);
  const [analysisHistoryLoading, setAnalysisHistoryLoading] =
    useState(false);
  const [analysisHistoryError, setAnalysisHistoryError] =
    useState("");
  const [selectedAnalysisId, setSelectedAnalysisId] =
    useState<string | null>(null);
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [activeView, setActiveView] = useState<AppView>("assistant");
  const [textPending, setTextPending] = useState(false);
  const [textError, setTextError] = useState("");
  const [composerPrefill, setComposerPrefill] = useState("");
  const [importSeed, setImportSeed] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [noticeMessage, setNoticeMessage] = useState("");
  const projectOperationIdsRef = useRef(
    new Map<string, string>(),
  );
  const isConnected =
    status !== "Disconnected" &&
    status !== "Connecting" &&
    status !== "Error";
    function clearAssistantUnmuteTimer() {
      if (assistantUnmuteTimerRef.current) {
        clearTimeout(
          assistantUnmuteTimerRef.current,
        );
    
        assistantUnmuteTimerRef.current = null;
      }
    }
    function clearHardSessionTimer() {
      if (
        hardSessionTimerRef.current
      ) {
        clearTimeout(
          hardSessionTimerRef.current,
        );
    
        hardSessionTimerRef.current =
          null;
      }
    }
    function muteInputDuringAssistant(
      session: RealtimeSession,
    ) {
      clearAssistantUnmuteTimer();
    
      try {
        session.mute(true);
      } catch (error) {
        console.error(
          "Unable to mute microphone:",
          error,
        );
      }
    }
    
    function unmuteInputAfterAssistant(
      session: RealtimeSession,
    ) {
      clearAssistantUnmuteTimer();
    
      // Allow the final speaker audio to decay before
      // reopening the laptop microphone.
      assistantUnmuteTimerRef.current =
        setTimeout(() => {
          assistantUnmuteTimerRef.current = null;
    
          if (sessionRef.current !== session) {
            return;
          }
    
          try {
            session.mute(false);
            setStatus("Listening");
          } catch (error) {
            console.error(
              "Unable to unmute microphone:",
              error,
            );
          }
        }, 750);
    }
  function clearIdleTimer() {
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }
  async function releaseRealtimeLease() {
    const leaseId =
      realtimeLeaseIdRef.current;
  
    if (!leaseId) {
      return;
    }
  
    realtimeLeaseIdRef.current =
      null;
  
    try {
      const result =
        await postJson<{
          ok: boolean;
          guard:
            RealtimeGuardSnapshot;
        }>(
          "/api/realtime/session/end",
          {
            leaseId,
          },
        );
  
      setRealtimeGuard(
        result.guard,
      );
    } catch (error) {
      console.error(
        "Unable to release Realtime lease:",
        error,
      );
    }
  }
  async function loadActiveProjects() {
    setProjectsLoading(true);
  
    try {
      const projects = await callTool<ProjectRecord[]>(
        "get_active_projects",
        {
          limit: 5,
        },
      );
  
      setActiveProjects(projects);
    } catch (error) {
      console.error(
        "Unable to load active projects:",
        error,
      );
    } finally {
      setProjectsLoading(false);
    }
  }
  function closeConversation(
    
    notice = "",
    nextStatus: ConnectionStatus = "Disconnected",
    
  ) {
    clearHardSessionTimer();
    hardSessionDeadlineRef.current = null;
void releaseRealtimeLease();
    clearIdleTimer();
    clearAssistantUnmuteTimer();
    const session = sessionRef.current;
    sessionRef.current = null;

    session?.close();

    setStatus(nextStatus);
    setActiveSkill("General");
    analysisOperationIdsRef.current.clear();

    if (notice) {
      setNoticeMessage(notice);
    }
  }

  function resetIdleTimer() {
    clearIdleTimer();

    analysisActivityRef.current.scheduleIdleTimer(() => {
      idleTimerRef.current = setTimeout(() => {
        closeConversation(
          "Session closed automatically after 45 seconds of inactivity.",
        );
      }, idleTimeoutMsRef.current);
    });
  }
  async function loadRealtimeGuard() {
    try {
      const response =
        await fetchWithTimeout(
          `${API_BASE_URL}/api/realtime/guard`,
        );
  
      const guard =
        await readJsonResponse<
          RealtimeGuardSnapshot
        >(response);
  
      setRealtimeGuard(guard);
    } catch (error) {
      console.error(
        "Unable to load Realtime guard:",
        error,
      );
    }
  }
  
  async function loadRecentWorkouts() {
    setWorkoutsLoading(true);
  
    try {
      const workouts = await callTool<WorkoutRecord[]>(
        "get_recent_workouts",
        {
          limit: 5,
        },
      );
  
      setRecentWorkouts(workouts);
    } catch (error) {
      console.error("Unable to load recent workouts:", error);
    } finally {
      setWorkoutsLoading(false);
    }
  }

  async function loadAnalysisHistory() {
    setAnalysisHistoryLoading(true);
    setAnalysisHistoryError("");

    try {
      const analyses = await loadBoundedAnalysisHistory(
        (limit) => callTool("get_recent_analyses", { limit }),
        ANALYSIS_HISTORY_LIMIT,
      );

      setRecentAnalyses(analyses);
    } catch (error) {
      console.error("Unable to load recent analyses:", error);
      setAnalysisHistoryError(
        "Recent analyses are temporarily unavailable.",
      );
    } finally {
      setAnalysisHistoryLoading(false);
    }
  }

  async function openSavedAnalysis(analysisId: string) {
    if (selectedAnalysisId) {
      return;
    }

    setSelectedAnalysisId(analysisId);
    setAnalysisError("");

    try {
      const analysis = await loadPersistedAnalysis(
        analysisId,
        async (id) => (await fetchAnalysisResult(id)).result,
      );

      setLatestAnalysis(analysis);
      setActiveSkill("Deep Analysis");
    } catch (error) {
      console.error("Unable to open saved analysis:", error);
      setAnalysisError(
        "That saved analysis could not be loaded.",
      );
    } finally {
      setSelectedAnalysisId(null);
    }
  }
  
  useEffect(() => {
    void loadRecentWorkouts();
    void loadActiveProjects();
    void loadRealtimeGuard();
    void loadAnalysisHistory();
  }, []);
  useEffect(() => {
    function handleBeforeUnload() {
      const leaseId =
        realtimeLeaseIdRef.current;
  
      if (!leaseId) {
        return;
      }
  
      navigator.sendBeacon(
        `${API_BASE_URL}/api/realtime/session/end?leaseId=${
          encodeURIComponent(
            leaseId,
          )
        }`,
      );
    }
  
    window.addEventListener(
      "beforeunload",
      handleBeforeUnload,
    );
  
    return () => {
      window.removeEventListener(
        "beforeunload",
        handleBeforeUnload,
      );
    };
  }, []);
  useEffect(() => {
    const conversationIsClosed =
      status === "Disconnected" ||
      status === "Error";
  
    const wakeListenerNeedsRestart =
      wakeListenerState === "paused" ||
      wakeListenerState === "error";
  
    if (
      !handsFreeArmed ||
      !conversationIsClosed ||
      !wakeListenerNeedsRestart ||
      analysisInFlight ||
      sessionRef.current
    ) {
      return;
    }
  
    const restartTimer = window.setTimeout(() => {
      void resumeWakeListener();
    }, 250);
  
    return () => {
      window.clearTimeout(restartTimer);
    };
  }, [
    handsFreeArmed,
    status,
    wakeListenerState,
    analysisInFlight,
  ]);
  useEffect(() => {
    return () => {
      handsFreeArmedRef.current = false;
  
      wakeEventsRef.current?.close();
      wakeEventsRef.current = null;
  
      void pauseWakeListener();
  
      void wakeAudioContextRef.current?.close();
    };
  }, []);
  function getProjectOperationId(input: {
    name: string;
    objective: string;
    currentMilestone?: string;
    nextAction: string;
    rawTranscript: string;
  }) {
    const fingerprint = JSON.stringify({
      name: input.name.trim().toLowerCase(),
      objective:
        input.objective.trim().toLowerCase(),
      currentMilestone:
        input.currentMilestone
          ?.trim()
          .toLowerCase() ?? "",
      nextAction:
        input.nextAction.trim().toLowerCase(),
      rawTranscript:
        input.rawTranscript.trim().toLowerCase(),
    });
  
    const existingId =
      projectOperationIdsRef.current.get(
        fingerprint,
      );
  
    if (existingId) {
      return existingId;
    }
  
    const operationId = crypto.randomUUID();
  
    projectOperationIdsRef.current.set(
      fingerprint,
      operationId,
    );
  
    return operationId;
  }
  async function pauseWakeListener() {
    try {
      const status =
        await postJson<WakeStatusResponse>(
          "/api/wake/pause",
          {},
        );
  
      setWakeListenerState(
        status.state,
      );
  
      return status;
    } catch (error) {
      console.error(
        "Unable to pause wake listener:",
        error,
      );
  
      return null;
    }
  }
  
  async function resumeWakeListener() {
    if (wakeResumeInFlightRef.current) {
      return;
    }
  
    wakeResumeInFlightRef.current = true;
  
    try {
      // Give the Realtime browser session enough
      // time to fully release the microphone.
      await new Promise((resolve) => {
        setTimeout(resolve, 450);
      });
  
      if (
        !handsFreeArmedRef.current ||
        sessionRef.current
      ) {
        return;
      }
  
      const status =
        await postJson<WakeStatusResponse>(
          "/api/wake/start",
          {},
        );
  
      setWakeListenerState(status.state);
      setWakeErrorMessage("");
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to restart wake listening.";
  
      console.error(
        "Unable to resume wake listener:",
        error,
      );
  
      setWakeListenerState("paused");
      setWakeErrorMessage(message);
    } finally {
      wakeResumeInFlightRef.current = false;
    }
  }
  
  function playWakeChime() {
    const context =
      wakeAudioContextRef.current;
  
    if (!context) {
      return;
    }
  
    const oscillator =
      context.createOscillator();
  
    const gain =
      context.createGain();
  
    oscillator.frequency.value = 740;
    gain.gain.value = 0.08;
  
    oscillator.connect(gain);
    gain.connect(context.destination);
  
    oscillator.start();
  
    oscillator.stop(
      context.currentTime + 0.12,
    );
  }
  
  async function handleWakeDetected() {
    if (
      !handsFreeArmedRef.current ||
      sessionRef.current
    ) {
      return;
    }
  
    setWakeListenerState("paused");
  
    setNoticeMessage(
      "Hey Jarvis detected. Starting EricOS.",
    );
  
    playWakeChime();
  
    // Allow Python and PortAudio time to
    // release the microphone fully.
    await new Promise((resolve) => {
      setTimeout(resolve, 350);
    });
  
    await startConversation({
      fromWakeWord: true,
    });
  }
  async function armHandsFreeMode() {
    setWakeErrorMessage("");
  
    setNoticeMessage(
      "Preparing hands-free mode...",
    );
  
    try {
      await pauseWakeListener();
  
      const stream =
        await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
  
      stream
        .getTracks()
        .forEach((track) => {
          track.stop();
        });
  
      if (!wakeAudioContextRef.current) {
        wakeAudioContextRef.current =
          new AudioContext();
      }
  
      await wakeAudioContextRef.current.resume();
  
      wakeEventsRef.current?.close();
  
      const events = new EventSource(
        `${API_BASE_URL}/api/wake/events`,
      );
  
      events.addEventListener(
        "wake_detected",
        () => {
          void handleWakeDetected();
        },
      );
  
      events.addEventListener(
        "wake_status",
        (event) => {
          const message =
            event as MessageEvent<string>;
  
          const status = JSON.parse(
            message.data,
          ) as WakeStatusResponse;
  
          setWakeListenerState(
            status.state,
          );
        },
      );
  
      events.addEventListener(
        "wake_error",
        (event) => {
          const message =
            event as MessageEvent<string>;
  
          const payload = JSON.parse(
            message.data,
          ) as {
            message: string;
          };
  
          setWakeListenerState("error");
          setWakeErrorMessage(
            payload.message,
          );
        },
      );
  
      events.onerror = () => {
        console.error(
          "Wake-event connection interrupted.",
        );
      };
  
      wakeEventsRef.current = events;
  
      handsFreeArmedRef.current = true;
      setHandsFreeArmed(true);
      localStorage.setItem(
        HANDS_FREE_STORAGE_KEY,
        "true",
      );
  
      await resumeWakeListener();
  
      setNoticeMessage(
        'Hands-free mode armed. Say “Hey Jarvis.”',
      );
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Unable to arm hands-free mode.";
  
      handsFreeArmedRef.current = false;
      setHandsFreeArmed(false);
      setWakeListenerState("error");
      setWakeErrorMessage(message);
    }
  }
  
  async function disarmHandsFreeMode() {
    handsFreeArmedRef.current = false;
    wakeResumeInFlightRef.current = false;
    setHandsFreeArmed(false);
  
    wakeEventsRef.current?.close();
    wakeEventsRef.current = null;
  
    await pauseWakeListener();
    localStorage.setItem(
      HANDS_FREE_STORAGE_KEY,
      "false",
    );
    setNoticeMessage(
      "Hands-free mode disarmed.",
    );
  }
  async function startConversation(
    options: {
      fromWakeWord?: boolean;
    } = {},
  ) {
    if (
      conversationStartInFlightRef.current ||
      sessionRef.current
    ) {
      return;
    }
    
    conversationStartInFlightRef.current =
      true;
    
    if (handsFreeArmedRef.current) {
      await pauseWakeListener();
    }
    
    setStatus("Connecting");
    setErrorMessage("");
    
    if (options.fromWakeWord) {
      setNoticeMessage(
        "EricOS activated by wake phrase.",
      );
    } else {
      setNoticeMessage("");
    }
    lastRoutedUserMessageRef.current = null;
    
    setMessages([]);
    setActiveSkill("General");
    
    try {
      const response =
      await fetchWithTimeout(
        `${API_BASE_URL}/api/realtime/session`,
        {
          method: "POST",
          headers: {
            "x-ericos-client-id":
              getOrCreateClientId(),
          },
        },
        12_000,
      );
    
    const data =
      await readJsonResponse<SessionResponse>(
        response,
      );
    
    if (
      !data.clientSecret ||
      !data.model ||
      !data.lunaInstructions
    ) {
      throw new Error(
        "The server did not return a valid voice session.",
      );
    }
    
    if (!data.leaseId) {
      throw new Error(
        "The server did not return a Realtime lease.",
      );
    }
    
    realtimeLeaseIdRef.current =
      data.leaseId;
    
    if (data.guard) {
      setRealtimeGuard(
        data.guard,
      );
    }
    
    idleTimeoutMsRef.current =
      (data.idleTimeoutSeconds ?? 45) *
      1_000;
    terraTimeoutMsRef.current =
      data.terraTimeoutMs ?? 120_000;

      const morningBriefingTool = tool({
        name: "get_today_context",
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
        name: "save_workout",
        description:
          "Legacy compatibility only. Save a completed retrospective workout report as one legacy check-in; never use this to start or update a live normalized workout.",
          parameters: z.object({
            workoutType: z
              .enum([
                "push",
                "pull",
                "legs",
                "upper",
                "lower",
                "basketball",
                "cardio",
                "recovery",
                "mobility",
                "mixed",
                "other",
              ])
              .describe(
                "The best matching workout category. Use mixed when the workout combines categories such as basketball and strength training.",
              ),
          
            durationMinutes: z
              .number()
              .int()
              .min(1)
              .max(600)
              .optional()
              .describe(
                "Total workout duration only when Eric states or clearly estimates it.",
              ),
          
            basketballMinutes: z
              .number()
              .int()
              .min(1)
              .max(600)
              .optional()
              .describe(
                "Basketball duration only when Eric states or clearly estimates it.",
              ),
          
            exercises: z
              .array(
                z.object({
                  name: z.string(),
          
                  sets: z
                    .number()
                    .int()
                    .min(1)
                    .optional(),
          
                  reps: z
                    .string()
                    .optional(),
          
                  weight: z
                    .number()
                    .min(0)
                    .optional(),
          
                  weightUnit: z
                    .enum(["lb", "kg"])
                    .optional(),
          
                  notes: z
                    .string()
                    .optional(),
                }),
              )
              .describe(
                "Every strength, mobility, recovery, or cardio exercise Eric explicitly reports.",
              ),
          
            energyBefore: z
              .number()
              .int()
              .min(1)
              .max(10)
              .optional(),
          
            energyAfter: z
              .number()
              .int()
              .min(1)
              .max(10)
              .optional(),
          
            sorenessNotes: z
              .string()
              .optional()
              .describe(
                "Any fatigue, stiffness, or muscle soreness Eric reports.",
              ),
          
            painNotes: z
              .string()
              .optional()
              .describe(
                "Any joint pain, injury symptom, or explicit statement that a previously problematic area felt fine.",
              ),
          
            summary: z
              .string()
              .describe(
                "A concise factual summary. Do not invent sets, reps, weight, duration, energy, pain, or exercises.",
              ),
          
            rawTranscript: z
              .string()
              .describe(
                "Eric's original workout report as accurately as possible.",
              ),
          }),
          async execute({
            workoutType,
            durationMinutes,
            basketballMinutes,
            exercises,
            energyBefore,
            energyAfter,
            sorenessNotes,
            painNotes,
            summary,
            rawTranscript,
          }) {
            const hasConcreteWorkoutDetails =
  workoutType !== "other" ||
  typeof durationMinutes === "number" ||
  typeof basketballMinutes === "number" ||
  exercises.length > 0 ||
  typeof energyBefore === "number" ||
  typeof energyAfter === "number" ||
  Boolean(sorenessNotes?.trim()) ||
  Boolean(painNotes?.trim());

if (!hasConcreteWorkoutDetails) {
  return [
    "The workout was not saved because Eric",
    "has not provided any concrete workout details yet.",
    "Ask him one follow-up question about what he did,",
    "how long it lasted, or which exercises he performed.",
  ].join(" ");
}

setActiveSkill("Workout Coach");
            setActiveSkill("Workout Coach");
            resetIdleTimer();
          
            const result = await callTool<WorkoutRecord>(
              "save_workout",
              {
                workoutType,
                durationMinutes,
                basketballMinutes,
                exercises,
                energyBefore,
                energyAfter,
                sorenessNotes,
                painNotes,
                summary,
                rawTranscript,
              },
            );
          
            setRecentWorkouts((current) => [
              result,
              ...current.filter(
                (workout) => workout.id !== result.id,
              ),
            ].slice(0, 5));
          
            return [
              "The workout was saved successfully.",
              `Workout type: ${result.workoutType}.`,
              `Saved summary: ${result.summary}`,
            ].join(" ");
          },
          
      });

      const createProjectTool = tool({
        name: "create_project",
      
        description:
          "Use this tool exactly once when Eric explicitly asks to create, start, or capture a new project.",
      
        parameters: z.object({
          name: z
            .string()
            .describe(
              "A short, descriptive project name.",
            ),
      
          objective: z
            .string()
            .describe(
              "The specific result Eric is trying to accomplish.",
            ),
      
          currentMilestone: z
            .string()
            .optional()
            .describe(
              "The current high-level milestone only when Eric clearly describes one.",
            ),
      
          nextAction: z
            .string()
            .describe(
              "One small, concrete action Eric can take next.",
            ),
      
          rawTranscript: z
            .string()
            .describe(
              "Eric's original project request as accurately as possible.",
            ),
        }),
      
        async execute({
          name,
          objective,
          currentMilestone,
          nextAction,
          rawTranscript,
        }) {
          setActiveSkill("Project Manager");
          resetIdleTimer();
      
          const operationId = getProjectOperationId({
            name,
            objective,
            currentMilestone,
            nextAction,
            rawTranscript,
          });
      
          const result =
            await callTool<CreateProjectResult>(
              "create_project",
              {
                name,
                objective,
                status: "captured",
                currentMilestone,
                nextAction,
                rawTranscript,
                operationId,
              },
            );
      
          setActiveProjects((current) => [
            result.record,
            ...current.filter(
              (project) =>
                project.id !== result.record.id,
            ),
          ].slice(0, 5));
      
          if (!result.created) {
            return [
              "That project request was already saved,",
              "so I did not create another copy.",
              `The next action is ${result.record.nextAction}.`,
            ].join(" ");
          }
      
          return [
            `I created the project ${result.record.name}.`,
            `The immediate next action is ${result.record.nextAction}.`,
          ].join(" ");
        },
      });

      const getActiveProjectsTool = tool({
        name: "get_active_projects",
      
        description:
          "Use this tool when Eric asks what projects he is working on, what ideas he has captured, or what project he should work on next.",
      
        parameters: z.object({
          limit: z
            .number()
            .int()
            .min(1)
            .max(10)
            .optional(),
        }),
      
        async execute({ limit }) {
          setActiveSkill("Project Manager");
          resetIdleTimer();
      
          const projects = await callTool<ProjectRecord[]>(
            "get_active_projects",
            {
              limit: limit ?? 3,
            },
          );
      
          setActiveProjects(projects.slice(0, 5));
      
          return JSON.stringify(projects);
        },
      });
      const getRecentWorkoutsTool = tool({
        name: "get_recent_workouts",
      
        description:
          "Use this tool when Eric asks what he did recently, what his last workout was, or asks for recent workout history.",
      
        parameters: z.object({
          limit: z
            .number()
            .int()
            .min(1)
            .max(10)
            .optional()
            .describe(
              "How many recent workouts to retrieve. Use 3 unless Eric requests another amount.",
            ),
        }),
      
        async execute({ limit }) {
          
          setActiveSkill("Workout Coach");
          resetIdleTimer();
      
          const workouts = await callTool<WorkoutRecord[]>(
            "get_recent_workouts",
            {
              limit: limit ?? 3,
            },
            8_000,
            "voice",
          );
      
          setRecentWorkouts(workouts.slice(0, 5));
      
          return JSON.stringify(workouts);
        },
      });

      const {
        startWorkoutSessionTool,
        addWorkoutExerciseTool,
        logWorkoutSetTool,
        correctWorkoutSetTool,
        skipWorkoutSetTool,
        getCurrentWorkoutTool,
        getPreviousExercisePerformanceTool,
        completeWorkoutSessionTool,
        cancelWorkoutSessionTool,
      } = createFitnessRealtimeTools({
        callTool: (toolName, input) =>
          callTool(toolName, input, 8_000, "voice"),
        getOperationId: (action, input) => {
          const logicalRequestId =
            lastRoutedUserMessageRef.current ??
            `fallback:${action}:${JSON.stringify(input)}`;

          return fitnessOperationIdsRef.current.getOrCreate(
            logicalRequestId,
            action,
            input,
          );
        },
        recordActivity: resetIdleTimer,
        activateWorkout: () => {
          setActiveSkill("Workout Coach");
        },
      });

      const {
        createWorkoutTemplateTool,
        updateWorkoutTemplateTool,
        addTemplateExerciseTool,
        updateTemplateExerciseTool,
        removeTemplateExerciseTool,
        reorderTemplateExercisesTool,
        listWorkoutTemplatesTool,
        getWorkoutTemplateTool,
        archiveWorkoutTemplateTool,
        startWorkoutFromTemplateTool,
      } = createTemplateRealtimeTools({
        callTool: (toolName, input) => callTool(toolName, input, 8_000, "voice"),
        getOperationId: (action, input) => {
          const logicalRequestId =
            lastRoutedUserMessageRef.current ??
            `fallback:${action}:${JSON.stringify(input)}`;

          return fitnessOperationIdsRef.current.getOrCreate(
            logicalRequestId,
            action,
            input,
          );
        },
        recordActivity: resetIdleTimer,
        activateWorkout: () => setActiveSkill("Workout Coach"),
      });

      const {
        setTemplateProgressionPolicyTool,
        evaluateTemplateProgressionTool,
        evaluateWorkoutTemplateProgressionTool,
        applyTemplateProgressionTool,
      } = createProgressionRealtimeTools({
        callTool: (toolName, input) => callTool(toolName, input, 8_000, "voice"),
        getOperationId: (action, input) => {
          const logicalRequestId =
            lastRoutedUserMessageRef.current ??
            `fallback:${action}:${JSON.stringify(input)}`;

          return fitnessOperationIdsRef.current.getOrCreate(
            logicalRequestId,
            action,
            input,
          );
        },
        recordActivity: resetIdleTimer,
        activateWorkout: () => setActiveSkill("Workout Coach"),
      });

      const {
        updateWorkoutRecoveryCheckinTool,
        evaluateWorkoutReadinessTool,
        evaluateRecoveryAwareProgressionTool,
      } = createRecoveryRealtimeTools({
        callTool: (toolName, input) => callTool(toolName, input, 8_000, "voice"),
        getOperationId: (action, input) => {
          const logicalRequestId =
            lastRoutedUserMessageRef.current ??
            `fallback:${action}:${JSON.stringify(input)}`;

          return fitnessOperationIdsRef.current.getOrCreate(
            logicalRequestId,
            action,
            input,
          );
        },
        recordActivity: resetIdleTimer,
        activateWorkout: () => setActiveSkill("Workout Coach"),
      });

      const {
        runDeepAnalysisTool,
        getRecentAnalysesTool,
        getAnalysisTool,
      } = createAnalysisRealtimeTools({
        canStartAnalysis: () =>
          hasSufficientAnalysisWindow(
            hardSessionDeadlineRef.current,
            Date.now(),
            terraTimeoutMsRef.current,
          ),
        getOperationId: (input) => {
          const logicalRequestId =
            lastRoutedUserMessageRef.current ??
            `fallback:${input.request.trim().toLowerCase()}`;

          return analysisOperationIdsRef.current.getOrCreate(
            logicalRequestId,
            input,
          );
        },
        beginAnalysis: (input) => {
          analysisActivityRef.current.begin(clearIdleTimer);
          setAnalysisInFlight(true);
          setAnalysisWebMode(input.webMode);
          setAnalysisError("");
          setActiveSkill("Deep Analysis");
          setStatus("Thinking");
        },
        finishAnalysis: () => {
          analysisActivityRef.current.finish(() => {
            if (sessionRef.current === session) {
              resetIdleTimer();
            }
          });
          setAnalysisInFlight(
            analysisActivityRef.current.isInFlight,
          );
        },
        runAnalysis: (input, operationId) =>
          callTool(
            "run_deep_analysis",
            { ...input, operationId },
            terraTimeoutMsRef.current + 5_000,
            "voice",
          ),
        loadAnalysis: async (analysisId) =>
          (await fetchAnalysisResult(analysisId)).result,
        preserveAnalysis: (analysis) => {
          setLatestAnalysis(analysis);
          void loadAnalysisHistory();
        },
        setAnalysisError,
        normalizeError: getFriendlyErrorMessage,
        recordReadActivity: resetIdleTimer,
        getRecentAnalyses: (limit) =>
          callTool("get_recent_analyses", { limit }, 8_000, "voice"),
        getAnalysis: (analysisId) =>
          callTool("get_analysis", { analysisId }, 8_000, "voice"),
      });

      const runFitnessCoachAnalysisTool =
        createFitnessCoachRealtimeTool({
          canStartAnalysis: () =>
            hasSufficientAnalysisWindow(
              hardSessionDeadlineRef.current,
              Date.now(),
              terraTimeoutMsRef.current,
            ),
          getOperationId: (input) => {
            const logicalRequestId =
              lastRoutedUserMessageRef.current ??
              `fallback:${input.question.trim().toLowerCase()}`;

            return fitnessOperationIdsRef.current.getOrCreate(
              logicalRequestId,
              "run_fitness_coach_analysis",
              input,
            );
          },
          beginAnalysis: () => {
            analysisActivityRef.current.begin(clearIdleTimer);
            setAnalysisInFlight(true);
            setAnalysisWebMode("off");
            setAnalysisError("");
            setActiveSkill("Fitness Coach");
            setStatus("Thinking");
          },
          finishAnalysis: () => {
            analysisActivityRef.current.finish(() => {
              if (sessionRef.current === session) {
                resetIdleTimer();
              }
            });
            setAnalysisInFlight(
              analysisActivityRef.current.isInFlight,
            );
          },
          runAnalysis: (input, operationId) =>
            callTool(
              "run_fitness_coach_analysis",
              { ...input, operationId },
              terraTimeoutMsRef.current + 5_000,
              "voice",
            ),
          loadAnalysis: async (analysisId) =>
            (await fetchAnalysisResult(analysisId)).result,
          preserveAnalysis: (analysis) => {
            setLatestAnalysis(analysis);
            void loadAnalysisHistory();
          },
          setAnalysisError,
          normalizeError: getFriendlyErrorMessage,
        });

      const agent = new RealtimeAgent({
        name: "EricOS",
        instructions: data.lunaInstructions,
        tools: [
          morningBriefingTool,
          startWorkoutSessionTool,
          addWorkoutExerciseTool,
          logWorkoutSetTool,
          correctWorkoutSetTool,
          skipWorkoutSetTool,
          getCurrentWorkoutTool,
          getPreviousExercisePerformanceTool,
          completeWorkoutSessionTool,
          cancelWorkoutSessionTool,
          createWorkoutTemplateTool,
          updateWorkoutTemplateTool,
          addTemplateExerciseTool,
          updateTemplateExerciseTool,
          removeTemplateExerciseTool,
          reorderTemplateExercisesTool,
          listWorkoutTemplatesTool,
          getWorkoutTemplateTool,
          archiveWorkoutTemplateTool,
          startWorkoutFromTemplateTool,
          setTemplateProgressionPolicyTool,
          evaluateTemplateProgressionTool,
          evaluateWorkoutTemplateProgressionTool,
          applyTemplateProgressionTool,
          updateWorkoutRecoveryCheckinTool,
          evaluateWorkoutReadinessTool,
          evaluateRecoveryAwareProgressionTool,
          saveWorkoutTool,
          getRecentWorkoutsTool,
          createProjectTool,
          getActiveProjectsTool,
          runDeepAnalysisTool,
          runFitnessCoachAnalysisTool,
          getRecentAnalysesTool,
          getAnalysisTool,
        ],
      });

      const session = new RealtimeSession(agent, {
        model: data.model,
      
        config: {
          audio: {
            input: {
              turnDetection: {
                type: "semantic_vad",
      
                // Wait slightly longer before deciding
                // that Eric has finished speaking.
                eagerness: "low",
      
                createResponse: true,
      
                // EricOS currently uses half-duplex audio.
                // Stray audio must not cancel its response.
                interruptResponse: false,
              },
            },
          },
        },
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
      session.on("audio_interrupted", () => {
        console.warn(
          "EricOS response was interrupted.",
        );
      });
      session.on("agent_start", () => {
        if (sessionRef.current !== session) {
          return;
        }
      
        resetIdleTimer();
      
        // Prevent EricOS speaker output from being
        // interpreted as another user utterance.
        muteInputDuringAssistant(session);
      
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
        muteInputDuringAssistant(session);
        setStatus("Speaking");
      });

      session.on("audio_stopped", () => {
        if (sessionRef.current !== session) {
          return;
        }
      
        resetIdleTimer();
      
        // Do not mark the microphone as listening until
        // the speaker tail has finished.
        unmuteInputAfterAssistant(session);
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
      
      session.mute(false);
      
      const maximumSessionSeconds =
        data.guard?.maxSessionSeconds ??
        180;
      hardSessionDeadlineRef.current =
        Date.now() + maximumSessionSeconds * 1_000;
      
      hardSessionTimerRef.current =
        setTimeout(() => {
          closeConversation(
            "Session closed at the Realtime safety limit.",
          );
        }, maximumSessionSeconds * 1_000);
      
      setStatus("Listening");
      resetIdleTimer();
    } catch (error) {
      console.error(error);
    
      setErrorMessage(
        getFriendlyErrorMessage(
          error,
        ),
      );
    
      closeConversation(
        "",
        "Error",
      );
    } finally {
      conversationStartInFlightRef.current =
        false;
    }
  }

  function stopConversation() {
    closeConversation();
  }

  async function submitTextTurn(text: string) {
    const operationId = crypto.randomUUID();
    setTextPending(true);
    setTextError("");
    setMessages((current) => [...current, {
      id: crypto.randomUUID(), role: "user", text,
    } satisfies DisplayMessage].slice(-TEXT_HISTORY_LIMIT));

    try {
      const result = await postJson<TextTurnResponse>(
        "/api/luna/text-turn",
        { text, operationId },
        75_000,
      );
      setActiveSkill(result.skill);
      setMessages((current) => [...current, {
        id: crypto.randomUUID(), role: "assistant", text: result.reply,
      } satisfies DisplayMessage].slice(-TEXT_HISTORY_LIMIT));

      if (result.analysisId) {
        const { result: analysis } = await fetchAnalysisResult(result.analysisId);
        setLatestAnalysis(analysis);
        setSelectedAnalysisId(result.analysisId);
        setActiveView("analysis");
        void loadAnalysisHistory();
      }
    } catch (error) {
      setTextError(getFriendlyErrorMessage(error));
    } finally {
      setTextPending(false);
    }
  }

  const analysisPanelState = getAnalysisPanelState({
    inFlight: analysisInFlight,
    webMode: analysisWebMode,
    hasAnalysis: latestAnalysis !== null,
    hasError: Boolean(analysisError),
  });

  return (
    <main
      className="app-shell"
      data-analysis-in-flight={analysisInFlight}
      data-latest-analysis-id={latestAnalysis?.id ?? ""}
      data-analysis-error={analysisError ? "true" : "false"}
    >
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

        <nav className="workspace-nav" aria-label="EricOS workspace">
          {([
            ["assistant", "Assistant"], ["current", "Current"],
            ["history", "History"], ["templates", "Templates"],
            ["import", "Import"], ["analysis", "Analysis"],
          ] as const).map(([view, label]) => (
            <button key={view} type="button"
              aria-current={activeView === view ? "page" : undefined}
              className={activeView === view ? "active" : ""}
              onClick={() => setActiveView(view)}>{label}</button>
          ))}
        </nav>

        <Suspense fallback={<p className="loading-message">Loading text composer…</p>}>
          <TextComposer
            prefill={composerPrefill}
            pending={textPending}
            error={textError}
            onSubmit={submitTextTurn}
            onImportWorkout={(text) => {
              setImportSeed(text);
              setActiveView("import");
            }}
            onPrefillConsumed={() => setComposerPrefill("")}
          />
        </Suspense>

        <div className="controls">
          <button
            className="primary-button"
            type="button"
            onClick={() => {
              void startConversation();
            }}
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
        {realtimeGuard && (
  <p className="usage-note">
    Realtime allowance:{" "}
    {Math.ceil(
      realtimeGuard
        .remainingMonthlySeconds /
        60,
    )}{" "}
    minutes remaining this month.
    {" "}
    Sessions today:{" "}
    {realtimeGuard.dailyStarts}/
    {realtimeGuard.dailyStartLimit}.
  </p>
)}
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

<section className="hands-free-panel" hidden={activeView !== "assistant"}>
  <div className="section-heading">
    <div>
      <p className="eyebrow">
        Room activation
      </p>

      <h2>Hands-free mode</h2>
    </div>

    <div
      className={
        `wake-state wake-state-${wakeListenerState}`
      }
    >
      <span className="status-dot" />

      {handsFreeArmed
        ? wakeListenerState
        : "disarmed"}
    </div>
  </div>

  <p className="hands-free-description">
    When armed, EricOS listens locally
    for “Hey Jarvis” without keeping an
    OpenAI session active.
  </p>

  <div className="controls">
    <button
      className="primary-button"
      type="button"
      onClick={() => {
        void armHandsFreeMode();
      }}
      disabled={handsFreeArmed}
    >
      Arm hands-free mode
    </button>

    <button
      className="secondary-button"
      type="button"
      onClick={() => {
        void disarmHandsFreeMode();
      }}
      disabled={!handsFreeArmed}
    >
      Disarm
    </button>
  </div>

  {wakeErrorMessage && (
    <div className="error-message">
      {wakeErrorMessage}
    </div>
  )}
</section>
        {activeView === "analysis" && <Suspense
          fallback={
            <section className="analysis-panel-fallback" aria-live="polite">
              Loading analysis view…
            </section>
          }
        >
          <AnalysisPanel
            state={analysisPanelState}
            analysis={latestAnalysis}
            errorMessage={analysisError}
            recentAnalyses={recentAnalyses}
            historyLoading={analysisHistoryLoading}
            historyError={analysisHistoryError}
            selectedAnalysisId={selectedAnalysisId}
            onSelectAnalysis={(analysisId) => {
              void openSavedAnalysis(analysisId);
            }}
            onRefreshHistory={() => {
              void loadAnalysisHistory();
            }}
          />
        </Suspense>}
        {activeView === "import" && <Suspense
          fallback={
            <section className="analysis-panel-fallback" aria-live="polite">
              Loading workout import…
            </section>
          }
        >
          <WorkoutImportPanel
            initialRawNote={importSeed}
            onParse={async (input) => {
              const result = await callTool<{
                ok: true;
                preview: WorkoutImportPreview;
              }>("parse_workout_import", input);

              return result.preview;
            }}
            onConfirm={(input) => callTool<WorkoutImportConfirmation>(
              "confirm_workout_import",
              input,
            )}
          />
        </Suspense>}
        {(activeView === "current" || activeView === "history" || activeView === "templates") &&
          <Suspense fallback={<p className="loading-message" aria-live="polite">Loading fitness workspace…</p>}>
            <FitnessWorkspace
              view={activeView}
              callTool={callTool}
              onAskCoach={(request) => {
                setComposerPrefill(request);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            />
          </Suspense>}
<section className="workout-dashboard" hidden={activeView !== "assistant"}>
  <div className="section-heading">
    <div>
      <p className="eyebrow">Workout Coach</p>
      <h2>Recent workouts</h2>
    </div>

    <button
      className="secondary-button compact-button"
      type="button"
      onClick={() => void loadRecentWorkouts()}
      disabled={workoutsLoading}
    >
      {workoutsLoading ? "Loading..." : "Refresh"}
    </button>
  </div>

  {recentWorkouts.length === 0 ? (
    <p className="empty-message">
      No workouts have been recorded yet.
    </p>
  ) : (
    <div className="workout-list">
      {recentWorkouts.map((workout) => (
        <article
          className="workout-card"
          key={workout.id}
        >
          <div className="workout-card-header">
            <strong>
              {workout.workoutType.replace("-", " ")}
            </strong>

            <span>
              {new Date(
                workout.performedAt ??
                  workout.createdAt,
              ).toLocaleDateString()}
            </span>
          </div>

          <p>{workout.summary}</p>

          <div className="workout-metadata">
            {workout.durationMinutes && (
              <span>
                Total: {workout.durationMinutes} min
              </span>
            )}

            {workout.basketballMinutes && (
              <span>
                Basketball:{" "}
                {workout.basketballMinutes} min
              </span>
            )}

            {workout.energyAfter && (
              <span>
                Energy after:{" "}
                {workout.energyAfter}/10
              </span>
            )}
          </div>

          {workout.exercises &&
            workout.exercises.length > 0 && (
              <p className="workout-detail">
                Exercises:{" "}
                {workout.exercises
                  .map((exercise) => {
                    const details = [
                      exercise.sets
                        ? `${exercise.sets} sets`
                        : "",
                      exercise.reps
                        ? `${exercise.reps} reps`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" × ");

                    return details
                      ? `${exercise.name} (${details})`
                      : exercise.name;
                  })
                  .join(", ")}
              </p>
            )}

          {workout.sorenessNotes && (
            <p className="workout-detail">
              <strong>Soreness:</strong>{" "}
              {workout.sorenessNotes}
            </p>
          )}

          {workout.painNotes && (
            <p className="workout-detail">
              <strong>Pain/status:</strong>{" "}
              {workout.painNotes}
            </p>
          )}
        </article>
      ))}
    </div>
  )}
  </section>
  <section className="project-dashboard" hidden={activeView !== "assistant"}>
  <div className="section-heading">
    <div>
      <p className="eyebrow">
        Project Manager
      </p>

      <h2>Active projects</h2>
    </div>

    <button
      className="secondary-button compact-button"
      type="button"
      onClick={() => void loadActiveProjects()}
      disabled={projectsLoading}
    >
      {projectsLoading
        ? "Loading..."
        : "Refresh"}
    </button>
  </div>

  {activeProjects.length === 0 ? (
    <p className="empty-message">
      No active projects have been captured.
    </p>
  ) : (
    <div className="project-list">
      {activeProjects.map((project) => (
        <article
          className="project-card"
          key={project.id}
        >
          <div className="project-card-header">
            <strong>{project.name}</strong>

            <span>{project.status}</span>
          </div>

          <p>{project.objective}</p>

          {project.currentMilestone && (
            <p className="project-detail">
              <strong>Milestone:</strong>{" "}
              {project.currentMilestone}
            </p>
          )}

          {project.nextAction && (
            <p className="project-detail">
              <strong>Next action:</strong>{" "}
              {project.nextAction}
            </p>
          )}

          <p className="project-date">
            Captured{" "}
            {new Date(
              project.createdAt,
            ).toLocaleDateString()}
          </p>
        </article>
      ))}
    </div>
  )}

</section>
        <section className="transcript" hidden={activeView !== "assistant"}>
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
function getOrCreateClientId() {
  const existingId =
    localStorage.getItem(
      CLIENT_ID_STORAGE_KEY,
    );

  if (existingId) {
    return existingId;
  }

  const clientId =
    crypto.randomUUID();

  localStorage.setItem(
    CLIENT_ID_STORAGE_KEY,
    clientId,
  );

  return clientId;
}

export default App;
