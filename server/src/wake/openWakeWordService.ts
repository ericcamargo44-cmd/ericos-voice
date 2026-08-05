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
    processRunning: boolean;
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
        type: "process_ready";
        state: "paused";
        phrase: "hey_jarvis";
        threshold: number;
        deviceIndex: number;
      }
    | {
        type: "status";
        state:
          | "paused"
          | "listening";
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
        recoverable: boolean;
      }
    | {
        type: "stopped";
        reason: string;
      };
  
  type WakeCommand =
    | "pause"
    | "resume"
    | "status"
    | "shutdown";
  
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
  
  export class OpenWakeWordService
    extends EventEmitter {
    private child:
      | ChildProcessWithoutNullStreams
      | null = null;
  
    private state: WakeListenerState =
      "paused";
  
    private processReady = false;
    private desiredListening = false;
    private expectedStop = false;
  
    private restartTimer:
      | ReturnType<typeof setTimeout>
      | null = null;
  
    private resumeRetryTimer:
      | ReturnType<typeof setTimeout>
      | null = null;
  
    private restartAttempts = 0;
  
    private lastDetectionAt:
      | string
      | null = null;
  
    private lastScore:
      | number
      | null = null;
  
    private lastError:
      | string
      | null = null;
  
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
        processRunning:
          this.child !== null,
        lastDetectionAt:
          this.lastDetectionAt,
        lastScore: this.lastScore,
        lastError: this.lastError,
      };
    }
  
    start(): WakeStatus {
      this.desiredListening = true;
  
      this.ensureProcess();
  
      if (this.processReady) {
        this.requestResume();
      }
  
      return this.getStatus();
    }
  
    pause(): WakeStatus {
      this.desiredListening = false;
  
      this.clearResumeRetry();
  
      if (this.processReady) {
        this.sendCommand("pause");
      }
  
      if (
        this.state !== "unconfigured"
      ) {
        this.state = "paused";
      }
  
      this.emitStatus();
  
      return this.getStatus();
    }
  
    release(): void {
      this.desiredListening = false;
      this.expectedStop = true;
  
      this.clearRestartTimer();
      this.clearResumeRetry();
  
      const child = this.child;
  
      if (!child) {
        return;
      }
  
      if (this.processReady) {
        this.sendCommand("shutdown");
      } else {
        child.kill();
      }
  
      setTimeout(() => {
        if (
          this.child === child &&
          !child.killed
        ) {
          child.kill();
        }
      }, 1_500);
    }
  
    private ensureProcess(): void {
      if (this.child) {
        return;
      }
  
      const pythonPath =
        getPythonPath();
  
      const scriptPath =
        getScriptPath();
  
      if (!existsSync(pythonPath)) {
        this.state = "unconfigured";
  
        throw new Error(
          `Wake Python executable not found: ${pythonPath}`,
        );
      }
  
      if (!existsSync(scriptPath)) {
        this.state = "unconfigured";
  
        throw new Error(
          `Wake script not found: ${scriptPath}`,
        );
      }
  
      this.expectedStop = false;
      this.processReady = false;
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
          cwd: resolve(
            serverRoot,
            "..",
          ),
          windowsHide: true,
        },
      );
  
      this.child = child;
  
      const output = createInterface({
        input: child.stdout,
      });
  
      output.on("line", (line) => {
        this.handleOutputLine(
          line,
          child,
        );
      });
  
      child.stderr.on(
        "data",
        (data) => {
          const message =
            String(data).trim();
  
          if (message) {
            console.error(
              `[wake-python] ${message}`,
            );
          }
        },
      );
  
      child.once(
        "error",
        (error) => {
          if (this.child !== child) {
            return;
          }
  
          this.child = null;
          this.processReady = false;
          this.state = "error";
          this.lastError =
            error.message;
  
          this.emit("wake_error", {
            message: error.message,
          });
  
          this.scheduleProcessRestart();
        },
      );
  
      child.once(
        "exit",
        (code) => {
          if (this.child !== child) {
            return;
          }
  
          this.child = null;
          this.processReady = false;
  
          if (this.expectedStop) {
            this.state = "paused";
            this.expectedStop = false;
            this.emitStatus();
            return;
          }
  
          this.state = "error";
  
          this.lastError =
            `Wake process exited unexpectedly with code ${code}.`;
  
          this.emit("wake_error", {
            message: this.lastError,
          });
  
          this.scheduleProcessRestart();
        },
      );
  
      this.emitStatus();
    }
  
    private handleOutputLine(
      line: string,
      child:
        ChildProcessWithoutNullStreams,
    ): void {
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
  
      if (
        message.type ===
        "process_ready"
      ) {
        this.processReady = true;
        this.restartAttempts = 0;
        this.state = "paused";
        this.lastError = null;
  
        this.emitStatus();
  
        if (this.desiredListening) {
          this.requestResume();
        }
  
        return;
      }
  
      if (message.type === "status") {
        this.state = message.state;
  
        if (
          message.state ===
          "listening"
        ) {
          this.lastError = null;
          this.restartAttempts = 0;
        }
  
        this.emitStatus();
        return;
      }
  
      if (
        message.type ===
        "wake_detected"
      ) {
        this.desiredListening = false;
        this.state = "paused";
  
        this.lastDetectionAt =
          message.detectedAt;
  
        this.lastScore =
          message.score;
  
        const event: WakeDetectedEvent = {
          phrase: message.phrase,
          score: message.score,
          detectedAt:
            message.detectedAt,
        };
  
        this.emit(
          "wake_detected",
          event,
        );
  
        this.emitStatus();
        return;
      }
  
      if (message.type === "error") {
        this.lastError =
          message.message;
  
        if (
          message.recoverable &&
          this.desiredListening
        ) {
          this.state = "paused";
  
          console.warn(
            "Wake microphone temporarily unavailable:",
            message.message,
          );
  
          this.emitStatus();
          this.scheduleResumeRetry();
          return;
        }
  
        this.state = "error";
  
        this.emit("wake_error", {
          message: message.message,
        });
  
        return;
      }
    }
  
    private requestResume(): void {
      if (
        !this.processReady ||
        !this.child
      ) {
        return;
      }
  
      this.clearResumeRetry();
  
      this.state = "starting";
      this.sendCommand("resume");
      this.emitStatus();
    }
  
    private sendCommand(
      command: WakeCommand,
    ): boolean {
      const child = this.child;
  
      if (
        !child ||
        !child.stdin.writable
      ) {
        return false;
      }
  
      child.stdin.write(
        `${JSON.stringify({
          command,
        })}\n`,
      );
  
      return true;
    }
  
    private scheduleResumeRetry(): void {
      if (
        this.resumeRetryTimer ||
        !this.desiredListening ||
        !this.processReady
      ) {
        return;
      }
  
      this.resumeRetryTimer =
        setTimeout(() => {
          this.resumeRetryTimer = null;
  
          if (
            this.desiredListening &&
            this.processReady
          ) {
            this.requestResume();
          }
        }, 750);
    }
  
    private scheduleProcessRestart(): void {
      if (
        !this.desiredListening ||
        this.restartTimer
      ) {
        return;
      }
  
      const delay = Math.min(
        1_000 *
          2 ** this.restartAttempts,
        10_000,
      );
  
      this.restartAttempts += 1;
  
      this.restartTimer =
        setTimeout(() => {
          this.restartTimer = null;
  
          if (
            !this.desiredListening ||
            this.child
          ) {
            return;
          }
  
          try {
            this.ensureProcess();
          } catch (error) {
            this.lastError =
              error instanceof Error
                ? error.message
                : "Unable to restart wake process.";
  
            this.scheduleProcessRestart();
          }
        }, delay);
    }
  
    private clearRestartTimer(): void {
      if (!this.restartTimer) {
        return;
      }
  
      clearTimeout(
        this.restartTimer,
      );
  
      this.restartTimer = null;
    }
  
    private clearResumeRetry(): void {
      if (!this.resumeRetryTimer) {
        return;
      }
  
      clearTimeout(
        this.resumeRetryTimer,
      );
  
      this.resumeRetryTimer = null;
    }
  
    private emitStatus(): void {
      this.emit(
        "wake_status",
        this.getStatus(),
      );
    }
  }