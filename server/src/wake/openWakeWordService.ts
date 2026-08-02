import {
    spawn,
    type ChildProcessWithoutNullStreams,
  } from "node:child_process";
  import { EventEmitter } from "node:events";
  import { existsSync } from "node:fs";
  import { resolve } from "node:path";
  import { createInterface } from "node:readline";
  import { fileURLToPath } from "node:url";
  
  const serverRoot = fileURLToPath(
    new URL("../../", import.meta.url),
  );
  
  export type WakeListenerState =
    | "unconfigured"
    | "paused"
    | "starting"
    | "listening"
    | "error";
  
  export type WakeStatus = {
    state: WakeListenerState;
    configured: boolean;
    phrase: "hey_jarvis";
    deviceIndex: number;
    threshold: number;
    lastDetectionAt: string | null;
    lastScore: number | null;
    lastError: string | null;
  };
  
  export type WakeDetectedEvent = {
    phrase: "hey_jarvis";
    score: number;
    detectedAt: string;
  };
  
  type WakeProcessMessage =
    | {
        type: "ready";
        phrase: "hey_jarvis";
        threshold: number;
        deviceIndex: number;
      }
    | {
        type: "wake_detected";
        phrase: "hey_jarvis";
        score: number;
        detectedAt: string;
      }
    | {
        type: "error";
        message: string;
      }
    | {
        type: "stopped";
        reason: string;
      };
  
  function getPythonPath() {
    return resolve(
      serverRoot,
      process.env.WAKE_PYTHON_PATH ??
        "../wake/.venv/Scripts/python.exe",
    );
  }
  
  function getScriptPath() {
    return resolve(
      serverRoot,
      process.env.WAKE_SCRIPT_PATH ??
        "../wake/listener.py",
    );
  }
  
  function getDeviceIndex() {
    const parsed = Number(
      process.env.WAKE_DEVICE_INDEX ?? -1,
    );
  
    return Number.isInteger(parsed)
      ? parsed
      : -1;
  }
  
  function getThreshold() {
    const parsed = Number(
      process.env.WAKE_THRESHOLD ?? 0.5,
    );
  
    if (
      !Number.isFinite(parsed) ||
      parsed < 0 ||
      parsed > 1
    ) {
      return 0.5;
    }
  
    return parsed;
  }
  
  export class OpenWakeWordService extends EventEmitter {
    private child:
      | ChildProcessWithoutNullStreams
      | null = null;
  
    private state: WakeListenerState = "paused";
    private expectedStop = false;
    private detectionReceived = false;
  
    private lastDetectionAt: string | null = null;
    private lastScore: number | null = null;
    private lastError: string | null = null;
  
    getStatus(): WakeStatus {
      const configured =
        existsSync(getPythonPath()) &&
        existsSync(getScriptPath());
  
      return {
        state: configured
          ? this.state
          : "unconfigured",
        configured,
        phrase: "hey_jarvis",
        deviceIndex: getDeviceIndex(),
        threshold: getThreshold(),
        lastDetectionAt: this.lastDetectionAt,
        lastScore: this.lastScore,
        lastError: this.lastError,
      };
    }
  
    start(): WakeStatus {
      if (
        this.child &&
        (
          this.state === "starting" ||
          this.state === "listening"
        )
      ) {
        return this.getStatus();
      }
  
      const pythonPath = getPythonPath();
      const scriptPath = getScriptPath();
  
      if (!existsSync(pythonPath)) {
        this.state = "unconfigured";
  
        throw new Error(
          `Wake-word Python executable not found: ${pythonPath}`,
        );
      }
  
      if (!existsSync(scriptPath)) {
        this.state = "unconfigured";
  
        throw new Error(
          `Wake-word script not found: ${scriptPath}`,
        );
      }
  
      this.expectedStop = false;
      this.detectionReceived = false;
      this.lastError = null;
      this.state = "starting";
  
      const child = spawn(
        pythonPath,
        [
          scriptPath,
          "--threshold",
          String(getThreshold()),
          "--device-index",
          String(getDeviceIndex()),
        ],
        {
          cwd: resolve(serverRoot, ".."),
          windowsHide: true,
        },
      );
  
      this.child = child;
  
      const output = createInterface({
        input: child.stdout,
      });
  
      output.on("line", (line) => {
        this.handleOutputLine(line, child);
      });
  
      child.stderr.on("data", (data) => {
        const message = String(data).trim();
  
        if (message) {
          console.error(
            `[wake-python] ${message}`,
          );
        }
      });
  
      child.once("error", (error) => {
        if (this.child !== child) {
          return;
        }
  
        this.child = null;
        this.state = "error";
        this.lastError = error.message;
  
        this.emit("wake_error", {
          message: error.message,
        });
      });
  
      child.once("exit", (code) => {
        if (this.child !== child) {
          return;
        }
  
        this.child = null;
  
        if (
          this.expectedStop ||
          this.detectionReceived
        ) {
          this.state = "paused";
          this.emit(
            "wake_status",
            this.getStatus(),
          );
  
          return;
        }
  
        if (this.state === "error") {
          return;
        }
  
        this.state = "error";
        this.lastError =
          `Wake listener exited unexpectedly with code ${code}.`;
  
        this.emit("wake_error", {
          message: this.lastError,
        });
      });
  
      this.emit(
        "wake_status",
        this.getStatus(),
      );
  
      return this.getStatus();
    }
  
    pause(): WakeStatus {
      this.expectedStop = true;
  
      const child = this.child;
      this.child = null;
  
      if (child && !child.killed) {
        child.kill();
      }
  
      if (this.state !== "unconfigured") {
        this.state = "paused";
      }
  
      this.emit(
        "wake_status",
        this.getStatus(),
      );
  
      return this.getStatus();
    }
  
    release() {
      this.pause();
      this.removeAllListeners();
    }
  
    private handleOutputLine(
      line: string,
      child: ChildProcessWithoutNullStreams,
    ) {
      if (this.child !== child) {
        return;
      }
  
      let message: WakeProcessMessage;
  
      try {
        message = JSON.parse(
          line,
        ) as WakeProcessMessage;
      } catch {
        console.log(
          `[wake-python] ${line}`,
        );
  
        return;
      }
  
      if (message.type === "ready") {
        this.state = "listening";
        this.lastError = null;
  
        this.emit(
          "wake_status",
          this.getStatus(),
        );
  
        return;
      }
  
      if (
        message.type === "wake_detected"
      ) {
        this.detectionReceived = true;
        this.state = "paused";
        this.lastDetectionAt =
          message.detectedAt;
        this.lastScore = message.score;
  
        const event: WakeDetectedEvent = {
          phrase: message.phrase,
          score: message.score,
          detectedAt: message.detectedAt,
        };
  
        this.emit(
          "wake_detected",
          event,
        );
  
        return;
      }
  
      if (message.type === "error") {
        this.state = "error";
        this.lastError = message.message;
  
        this.emit("wake_error", {
          message: message.message,
        });
      }
    }
  }