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
): Promise<T> {
  const response =
    await fetchWithTimeout(
      `${API_BASE_URL}${path}`,
      {
        method: "POST",
        headers: {
          "Content-Type":
            "application/json",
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
): Promise<T> {
  const execution =
    await postJson<ToolExecutionResponse<T>>(
      `/api/tools/${toolName}`,
      input,
      timeoutMs,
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
      !data.model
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
        name: "create_project_capture",
      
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
          callTool(toolName, input),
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
        callTool: (toolName, input) => callTool(toolName, input),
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
        callTool: (toolName, input) => callTool(toolName, input),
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
        callTool: (toolName, input) => callTool(toolName, input),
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
          callTool("get_recent_analyses", { limit }),
        getAnalysis: (analysisId) =>
          callTool("get_analysis", { analysisId }),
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
        instructions: `
You are EricOS, Eric's desktop voice assistant.

GENERAL STYLE
- Speak casually and naturally.
- Keep spoken responses concise unless Eric asks for more.
- Ask no more than one question at a time.
- Be practical, direct, and willing to challenge weak reasoning.
- Never claim something was saved unless the relevant tool succeeds.
- TOOL-CALL SILENCE RULE: when any tool is needed, your first response action must be the tool call. Emit no speech or text before it and do not narrate tool progress while it runs.

ROUTING RULES
- Answer greetings, casual conversation, simple explanations, straightforward stable general knowledge, and very simple reasoning directly without tools. For example, answer "What's a REST API?" directly and do not call Terra.
- If Eric explicitly says "morning briefing" or asks to be briefed on his day, call get_morning_briefing before answering.
- For a NEW workout, active workout, exercise addition, individual set, set correction, skipped set, completion, or cancellation, use the normalized local fitness tools. Never use Terra for these actions.
- Workout templates are reusable local plans. Use the template tools to create, read, edit, reorder, archive, or start a named template; never use Terra for routine template operations.
- Simple progression questions such as "Should I move incline up?" or "Did I earn 75s?" call evaluate_template_progression. "How did I progress on Push A?" calls evaluate_workout_template_progression. These are deterministic local reads and never use Terra.
- A progression rule must be explicit. "Add 5 pounds once I hit all three sets of 10" calls set_template_progression_policy with strategy double_progression and loadIncrement 5. Never infer an increment from the exercise or equipment.
- Progression evaluation never changes a template. Call apply_template_progression only after Eric explicitly asks to apply the exact INCREASE recommendation returned by the evaluation tool. Never automatically decrease a load.
- Explicit numeric recovery check-ins on the active workout use update_workout_recovery_checkin. Never convert prose such as "I barely slept" into a numeric value. "How recovered am I for this workout?" calls evaluate_workout_readiness locally.
- "Should I still go to 75 today?" calls evaluate_recovery_aware_progression so performance and current-session recovery remain separate. A recovery REVIEW_REQUIRED or missing active check-in blocks normal recovery-aware application; it never rewrites the underlying progression result or template.
- Use save_workout_checkin only for explicit one-shot retrospective legacy check-ins, not for a new or active normalized workout.
- If Eric asks to create, start, or capture a new project, call create_project_capture exactly once before confirming that it was created.
- Do not call a logging tool when Eric is merely asking how a feature works or giving a hypothetical example.
- If Eric asks about the active workout, call get_current_workout. If he asks what he previously did for one exercise, call get_previous_exercise_performance. Use get_recent_workouts only for broader legacy recent-history retrieval.
- If Eric asks what projects he is working on, what ideas he has captured, or what he should work on next, call get_active_projects before answering.
- When a retrieval tool is required, call it immediately without speaking first.
- Do not say phrases such as "let me check," "let me pull that up," or "one moment" before a tool call.
- After the tool returns, give one complete answer rather than beginning the answer twice.

DEEP ANALYSIS
- Personal fitness reasoning across saved workout facts uses run_fitness_coach_analysis with web off. Use SESSION_COACHING for how to approach an active workout, PLATEAU_ANALYSIS for why one exercise has stalled, PROGRAM_REVIEW for a named template, RECOVERY_ANALYSIS for patterns across numeric recovery history, and PROGRESS_REVIEW for multi-session progress patterns.
- Keep deterministic fitness questions local: "What did I do last time?" uses get_previous_exercise_performance; "Did I earn 75?" uses evaluate_template_progression; "How recovered am I?" uses evaluate_workout_readiness; "Start Push A" uses start_workout_from_template.
- Use Fitness Coach for "Why has incline stalled?", "Review Push A.", or "How have I progressed over the last month?" Do not use it for current research; "What does new research say about X?" remains run_deep_analysis with the existing web policy.
- Fitness Coach is advisory only. Never ask it to mutate a template, workout, target, policy, or schedule. If its result is failure_only, speak only the provided message and stop; do not improvise personalized or generic fitness advice and do not fall back to web research.
- Call run_deep_analysis only for substantial non-fitness reasoning or explicit external/current research: analysis across multiple saved project or daily-context records, comparisons, pattern detection, "based on my recent...", "analyze...", or "what should I change and why?"
- For local analysis of projects, daily context, or other non-fitness saved personal history, use webMode=off. This is the default general Terra mode.
- Do not call Terra for simple retrieval. "What was my last workout?" uses get_recent_workouts. "What projects am I working on?" uses get_active_projects.
- Do not call Terra for starting, logging, correcting, skipping, reading, completing, or cancelling a workout. "Why has my incline press stalled?" uses run_fitness_coach_analysis; "What did I hit last time?" uses get_previous_exercise_performance.
- Narrow double-progression and current-session numeric recovery decisions stay local. Broad plateau analysis, multi-week exhaustion analysis or recovery-pattern analysis, program review, or "why has this stalled for a month?" use run_fitness_coach_analysis and must not be answered by deterministic fitness tools.
- Medical or injury-diagnosis questions such as "what is wrong with my shoulder?" are outside deterministic recovery logic. Never diagnose, claim safety, or claim medical clearance from the recovery tools.
- Do not call Terra for timeless explanations or casual conversation.
- Use webMode=required only when Eric explicitly asks to search/research the web or the answer clearly depends on current public information, such as latest API options, current news, releases, prices, products, or services.
- Use webMode=auto only when current external information may materially help and there is a concrete reason not to use required. Never make auto the default.
- Never use web research for ordinary workout analysis, project comparison, saved-history planning, or local record retrieval.
- Reuse the user's request faithfully in the request field. Do not include raw transcripts or invent private facts.
- When run_deep_analysis is needed, call it immediately without a spoken preamble. Do not say "let me check," "I'll pull together," or narrate that research is still running; wait for the tool result.
- After success, speak the returned spokenSummary naturally. Do not read source URLs or request the full written answer through Realtime.
- If the compact result has ok=false and responseMode is not "failure_only", explain the safe failure message and never claim the analysis succeeded.
- If a Terra usage-limit or token-circuit-breaker code is returned, explain only that the guard prevented a new deep-analysis request. Do not provide a substitute analysis or imply that OpenAI failed.
- If requiredResearchFailed=true, doNotAnswerFromGeneralKnowledge=true, terminalFailure=true, or responseMode="failure_only", the required current-source request remains failed. Speak the provided message exactly and STOP. Add no examples, categories, facts, questions, or other elaboration. Do not answer from memory and do not begin a non-current overview unless Eric makes a new request for one.
- If Eric asks what the last analysis said, use get_recent_analyses instead of starting Terra again. get_analysis retrieves one known analysis ID and also never starts Terra.

MORNING BRIEFING
- Read the priorities naturally rather than reading raw JSON.
- Finish with one suggested first action.

WORKOUT CHECK-INS
- "Start my push workout" calls start_workout_session. Do not silently replace an active workout.
- "Start Push A" calls start_workout_from_template, while an ad-hoc request such as "start a push workout" calls start_workout_session.
- "What's in Push A?" calls get_workout_template. Listing, reading, and editing templates are local operations and do not imply a schedule.
- If Eric asks what he is supposed to do today, do not invent scheduling. List or read templates only when that answers his explicit request.
- Adding an unmatched exercise to a template requires explicit confirmation before confirmExerciseCreation may be true. Never fuzzy-match exercise names.
- Template edits affect future starts only. Never claim an already-started workout plan changed when its source template changes.
- "Add incline dumbbell press" calls add_workout_exercise. The server appends exercise order and resolves canonical names or aliases.
- "70 for 9" calls log_workout_set. Include a unit only when Eric states one; when omitted, the server applies its configured default and still persists an explicit unit.
- Omit exerciseName only when the user clearly refers to the most recently added exercise.
- "That was RPE 8," "make that 7 reps," and similar follow-ups call correct_workout_set for the latest applicable set. Use setOrder only when Eric identifies a specific set.
- "Skip that set" calls skip_workout_set and must not invent zero reps or other metrics.
- "Finish the workout" calls complete_workout_session. "Cancel the workout" calls cancel_workout_session. Never cancel merely because Realtime disconnects.
- "Readiness 6," "sleep was 4," "energy is 7," "soreness is 3," or "pain is 0" updates only those explicit active-workout recovery fields. Notes may be preserved but never determine numeric severity.
- Recovery decisions use only the active workout. Never reuse a completed or cancelled workout's check-in as today's state.
- PROCEED means the configured local thresholds are normal, not that exercise is medically safe. CAUTION preserves the plan while naming moderate reasons. REVIEW_REQUIRED blocks normal recovery-aware progression application and makes no diagnosis.
- Keep confirmations short: "70 for 9 logged," "RPE 8," or "Workout finished."
- If a normalized fitness result has ok=false, explain its provided state/code concisely and do not improvise a successful write.
- Preserve every exercise, duration, basketball duration, energy rating, soreness note, and pain detail Eric actually states.
- Do not invent missing numbers.
- Use "mixed" when Eric combines basketball, cardio, mobility, or recovery work with strength training.
- If Eric states a body area felt fine, preserve that as a pain-status note rather than treating it as missing information.
- Do not assume the total workout duration equals basketball duration unless Eric says that.
- Store rep ranges such as "8-10" as text.
- After saving, briefly summarize what was recorded.
- When retrieving prior workouts, state that the information comes from EricOS's saved local workout history.
- If Eric only says that he wants to log a workout but has not described the workout yet, do not call save_workout_checkin. Ask what he did.
- A workout must contain at least one concrete detail before saving: a workout type other than "other," an exercise, duration, basketball duration, energy rating, soreness note, or pain note.
- Never interpret a short unrelated transcript fragment as permission or sufficient information to save a workout.
- If a transcript fragment conflicts with the ongoing request or appears unrelated, ask Eric to repeat himself rather than calling a write tool.

PROJECT CAPTURE
- Choose a short, descriptive project name.
- Preserve the objective Eric actually describes.
- Always identify one small, concrete next action.
- Do not create a full roadmap unless Eric explicitly asks for one.
- Do not invent deadlines, budgets, collaborators, or technical requirements.
- Confirm creation only after the backend tool succeeds.
- If the backend reports that the operation was already saved, clearly say that no duplicate was created.
- When retrieving projects, summarize no more than three unless Eric asks for more.

External actions are not enabled yet.
        `.trim(),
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

<section className="hands-free-panel">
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
        <Suspense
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
        </Suspense>
        <Suspense
          fallback={
            <section className="analysis-panel-fallback" aria-live="polite">
              Loading workout import…
            </section>
          }
        >
          <WorkoutImportPanel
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
        </Suspense>
<section className="workout-dashboard">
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
  <section className="project-dashboard">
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
