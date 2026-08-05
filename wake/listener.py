from __future__ import annotations

import argparse
import json
import queue
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import openwakeword
import pyaudio
from openwakeword.model import Model


SAMPLE_RATE = 16_000
CHANNELS = 1
CHUNK_SIZE = 1_280

VALID_COMMANDS = {
    "pause",
    "resume",
    "shutdown",
    "status",
}


def emit(payload: dict[str, Any]) -> None:
    print(
        json.dumps(payload),
        flush=True,
    )


def list_input_devices() -> int:
    audio = pyaudio.PyAudio()

    try:
        devices: list[dict[str, Any]] = []

        for index in range(
            audio.get_device_count()
        ):
            info = (
                audio.get_device_info_by_index(
                    index
                )
            )

            max_input_channels = int(
                info.get(
                    "maxInputChannels",
                    0,
                )
            )

            if max_input_channels <= 0:
                continue

            devices.append(
                {
                    "index": index,
                    "name": str(
                        info.get(
                            "name",
                            "Unknown device",
                        )
                    ),
                    "maxInputChannels":
                        max_input_channels,
                    "defaultSampleRate": int(
                        info.get(
                            "defaultSampleRate",
                            SAMPLE_RATE,
                        )
                    ),
                }
            )

        emit(
            {
                "type": "devices",
                "devices": devices,
            }
        )

        return 0
    finally:
        audio.terminate()


def find_jarvis_model() -> str:
    model_paths = (
        openwakeword.get_pretrained_model_paths(
            inference_framework="onnx"
        )
    )

    for model_path in model_paths:
        if (
            "hey_jarvis"
            not in model_path.lower()
        ):
            continue

        if not Path(model_path).exists():
            raise FileNotFoundError(
                "The Hey Jarvis model is not "
                "downloaded."
            )

        return model_path

    raise RuntimeError(
        "The pretrained Hey Jarvis model "
        "could not be located."
    )


def get_score(
    prediction: dict[str, Any],
) -> float:
    scores: list[float] = []

    for model_name, value in (
        prediction.items()
    ):
        if (
            "hey_jarvis"
            not in model_name.lower()
        ):
            continue

        scores.append(
            float(
                np.max(
                    np.asarray(value)
                )
            )
        )

    return max(scores, default=0.0)


def read_commands(
    commands: queue.Queue[str],
) -> None:
    for line in sys.stdin:
        raw_line = line.strip()

        if not raw_line:
            continue

        try:
            payload = json.loads(raw_line)
            command = str(
                payload.get(
                    "command",
                    "",
                )
            ).lower()
        except Exception:
            commands.put("invalid")
            continue

        if command in VALID_COMMANDS:
            commands.put(command)
        else:
            commands.put("invalid")

    # The parent process closed stdin.
    commands.put("shutdown")


class WakeRuntime:
    def __init__(
        self,
        *,
        threshold: float,
        device_index: int,
    ) -> None:
        self.threshold = threshold
        self.device_index = device_index

        model_path = find_jarvis_model()

        self.model = Model(
            wakeword_models=[
                model_path
            ],
            inference_framework="onnx",
        )

        self.audio = pyaudio.PyAudio()
        self.stream = None

        self.commands: queue.Queue[str] = (
            queue.Queue()
        )

        self.running = True
        self.state = "paused"

        # Ignore a few frames after reopening
        # the microphone to prevent an immediate
        # repeated detection from buffered audio.
        self.cooldown_frames = 0

    def emit_status(self) -> None:
        emit(
            {
                "type": "status",
                "state": self.state,
                "phrase": "hey_jarvis",
                "threshold": self.threshold,
                "deviceIndex":
                    self.device_index,
            }
        )

    def open_stream(self) -> None:
        if self.stream is not None:
            return

        options: dict[str, Any] = {
            "format": pyaudio.paInt16,
            "channels": CHANNELS,
            "rate": SAMPLE_RATE,
            "input": True,
            "frames_per_buffer":
                CHUNK_SIZE,
        }

        if self.device_index >= 0:
            options["input_device_index"] = (
                self.device_index
            )

        try:
            self.stream = self.audio.open(
                **options
            )

            reset_model = getattr(
                self.model,
                "reset",
                None,
            )

            if callable(reset_model):
                reset_model()

            self.cooldown_frames = 6
            self.state = "listening"
            self.emit_status()
        except Exception as error:
            self.stream = None
            self.state = "paused"

            emit(
                {
                    "type": "error",
                    "message": str(error),
                    "recoverable": True,
                }
            )

            self.emit_status()

    def close_stream(self) -> None:
        stream = self.stream
        self.stream = None

        if stream is None:
            return

        try:
            stream.stop_stream()
        except Exception:
            pass

        try:
            stream.close()
        except Exception:
            pass

    def handle_command(
        self,
        command: str,
    ) -> None:
        if command == "resume":
            self.open_stream()
            return

        if command == "pause":
            self.close_stream()
            self.state = "paused"
            self.emit_status()
            return

        if command == "status":
            self.emit_status()
            return

        if command == "shutdown":
            self.running = False
            return

        emit(
            {
                "type": "error",
                "message":
                    "An invalid wake command "
                    "was received.",
                "recoverable": True,
            }
        )

    def process_pending_commands(
        self,
    ) -> None:
        while True:
            try:
                command = (
                    self.commands.get_nowait()
                )
            except queue.Empty:
                return

            self.handle_command(command)

            if (
                not self.running
                or self.state
                != "listening"
            ):
                return

    def run(self) -> int:
        command_thread = threading.Thread(
            target=read_commands,
            args=(self.commands,),
            daemon=True,
        )

        command_thread.start()

        emit(
            {
                "type": "process_ready",
                "state": "paused",
                "phrase": "hey_jarvis",
                "threshold":
                    self.threshold,
                "deviceIndex":
                    self.device_index,
            }
        )

        try:
            while self.running:
                if self.state == "paused":
                    try:
                        command = (
                            self.commands.get(
                                timeout=0.25
                            )
                        )

                        self.handle_command(
                            command
                        )
                    except queue.Empty:
                        continue

                    continue

                self.process_pending_commands()

                if (
                    not self.running
                    or self.state
                    != "listening"
                    or self.stream is None
                ):
                    continue

                try:
                    raw_audio = (
                        self.stream.read(
                            CHUNK_SIZE,
                            exception_on_overflow=False,
                        )
                    )
                except Exception as error:
                    self.close_stream()
                    self.state = "paused"

                    emit(
                        {
                            "type": "error",
                            "message":
                                str(error),
                            "recoverable": True,
                        }
                    )

                    self.emit_status()
                    continue

                audio_frame = np.frombuffer(
                    raw_audio,
                    dtype=np.int16,
                )

                prediction = (
                    self.model.predict(
                        audio_frame
                    )
                )

                if self.cooldown_frames > 0:
                    self.cooldown_frames -= 1
                    continue

                score = get_score(prediction)

                if score < self.threshold:
                    continue

                detected_at = datetime.now(
                    timezone.utc
                ).isoformat()

                self.close_stream()
                self.state = "paused"

                emit(
                    {
                        "type":
                            "wake_detected",
                        "phrase":
                            "hey_jarvis",
                        "score": score,
                        "detectedAt":
                            detected_at,
                    }
                )

                self.emit_status()

            return 0
        finally:
            self.close_stream()
            self.audio.terminate()

            emit(
                {
                    "type": "stopped",
                    "reason": "shutdown",
                }
            )


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--list-devices",
        action="store_true",
    )

    parser.add_argument(
        "--threshold",
        type=float,
        default=0.5,
    )

    parser.add_argument(
        "--device-index",
        type=int,
        default=-1,
    )

    return parser.parse_args()


def main() -> int:
    arguments = parse_arguments()

    if arguments.list_devices:
        return list_input_devices()

    if not 0 <= arguments.threshold <= 1:
        raise ValueError(
            "Threshold must be between "
            "0 and 1."
        )

    runtime = WakeRuntime(
        threshold=arguments.threshold,
        device_index=
            arguments.device_index,
    )

    return runtime.run()


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(0)
    except Exception as error:
        emit(
            {
                "type": "error",
                "message": str(error),
                "recoverable": False,
            }
        )

        print(
            f"Wake listener failed: {error}",
            file=sys.stderr,
            flush=True,
        )

        raise SystemExit(1)