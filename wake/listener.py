from __future__ import annotations

import argparse
import json
import sys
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


def emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload), flush=True)


def list_input_devices() -> int:
    audio = pyaudio.PyAudio()

    try:
        devices: list[dict[str, Any]] = []

        for index in range(audio.get_device_count()):
            info = audio.get_device_info_by_index(index)
            max_input_channels = int(
                info.get("maxInputChannels", 0)
            )

            if max_input_channels <= 0:
                continue

            devices.append(
                {
                    "index": index,
                    "name": str(
                        info.get("name", "Unknown device")
                    ),
                    "maxInputChannels": max_input_channels,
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
        if "hey_jarvis" in model_path.lower():
            if not Path(model_path).exists():
                raise FileNotFoundError(
                    "The Hey Jarvis model is not downloaded. "
                    "Run openwakeword.utils.download_models()."
                )

            return model_path

    raise RuntimeError(
        "The pretrained Hey Jarvis model could not be located."
    )


def get_score(
    prediction: dict[str, Any],
) -> float:
    jarvis_scores: list[float] = []

    for model_name, value in prediction.items():
        if "hey_jarvis" not in model_name.lower():
            continue

        jarvis_scores.append(
            float(np.max(np.asarray(value)))
        )

    return max(jarvis_scores, default=0.0)


def listen(
    *,
    threshold: float,
    device_index: int,
) -> int:
    model_path = find_jarvis_model()

    model = Model(
        wakeword_models=[model_path],
        inference_framework="onnx",
    )

    audio = pyaudio.PyAudio()
    stream = None

    stream_options: dict[str, Any] = {
        "format": pyaudio.paInt16,
        "channels": CHANNELS,
        "rate": SAMPLE_RATE,
        "input": True,
        "frames_per_buffer": CHUNK_SIZE,
    }

    if device_index >= 0:
        stream_options["input_device_index"] = (
            device_index
        )

    try:
        stream = audio.open(**stream_options)

        emit(
            {
                "type": "ready",
                "phrase": "hey_jarvis",
                "threshold": threshold,
                "deviceIndex": device_index,
            }
        )

        while True:
            raw_audio = stream.read(
                CHUNK_SIZE,
                exception_on_overflow=False,
            )

            audio_frame = np.frombuffer(
                raw_audio,
                dtype=np.int16,
            )

            prediction = model.predict(audio_frame)
            score = get_score(prediction)

            if score < threshold:
                continue

            emit(
                {
                    "type": "wake_detected",
                    "phrase": "hey_jarvis",
                    "score": score,
                    "detectedAt": datetime.now(
                        timezone.utc
                    ).isoformat(),
                }
            )

            return 0

    finally:
        if stream is not None:
            try:
                stream.stop_stream()
            except Exception:
                pass

            stream.close()

        audio.terminate()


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
            "Threshold must be between 0 and 1."
        )

    return listen(
        threshold=arguments.threshold,
        device_index=arguments.device_index,
    )


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        emit(
            {
                "type": "stopped",
                "reason": "keyboard_interrupt",
            }
        )
        raise SystemExit(0)
    except Exception as error:
        emit(
            {
                "type": "error",
                "message": str(error),
            }
        )

        print(
            f"Wake listener failed: {error}",
            file=sys.stderr,
            flush=True,
        )

        raise SystemExit(1)