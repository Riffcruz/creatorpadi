import base64
import inspect
import json
import logging
import os
import sys
import threading
import time


write_lock = threading.Lock()
running = threading.Event()
running.set()


def emit(event_type, **payload):
    message = {"type": event_type, **payload}
    with write_lock:
        sys.stdout.write(json.dumps(message, ensure_ascii=True) + "\n")
        sys.stdout.flush()


def filtered_kwargs(callable_obj, kwargs):
    try:
        signature = inspect.signature(callable_obj)
    except (TypeError, ValueError):
        return kwargs

    params = signature.parameters
    has_kwargs = any(param.kind == inspect.Parameter.VAR_KEYWORD for param in params.values())
    if has_kwargs:
        return kwargs
    return {key: value for key, value in kwargs.items() if key in params}


def build_recorder(config=None):
    config = config or {}
    try:
        from RealtimeSTT import AudioToTextRecorder
    except Exception as exc:
        emit(
            "error",
            code="realtimestt_import_failed",
            message=(
                "RealtimeSTT is not installed. Run: .venv/bin/python -m pip install -r requirements.txt"
            ),
            detail=str(exc),
        )
        return None

    model = os.environ.get("STT_MODEL", "small.en")
    realtime_model = os.environ.get("STT_REALTIME_MODEL", "tiny.en")
    language = os.environ.get("STT_LANGUAGE", "en")
    device = os.environ.get("STT_DEVICE", "cpu")
    compute_type = os.environ.get("STT_COMPUTE_TYPE", "int8")

    kwargs = {
        "use_microphone": False,
        "model": model,
        "realtime_model_type": realtime_model,
        "language": language,
        "device": device,
        "compute_type": compute_type,
        "enable_realtime_transcription": True,
        "realtime_processing_pause": float(config.get("realtimePauseSeconds") or os.environ.get("STT_REALTIME_PAUSE", "0.18")),
        "post_speech_silence_duration": float(config.get("silenceSeconds") or os.environ.get("STT_SILENCE_SECONDS", "0.55")),
        "min_length_of_recording": float(os.environ.get("STT_MIN_RECORDING_SECONDS", "0.35")),
        "pre_recording_buffer_duration": float(os.environ.get("STT_PREROLL_SECONDS", "0.7")),
        "silero_sensitivity": float(config.get("sileroSensitivity") or os.environ.get("STT_SILERO_SENSITIVITY", "0.45")),
        "webrtc_sensitivity": int(config.get("webrtcSensitivity") if config.get("webrtcSensitivity") is not None else os.environ.get("STT_WEBRTC_SENSITIVITY", "2")),
        "spinner": False,
        "level": logging.ERROR,
        "start_callback_in_new_thread": True,
        "on_recording_start": lambda: emit("recording_start"),
        "on_recording_stop": lambda: emit("recording_stop"),
        "on_transcription_start": lambda: emit("transcription_start"),
        "on_vad_start": lambda: emit("vad_start"),
        "on_vad_stop": lambda: emit("vad_stop"),
        "on_realtime_transcription_update": lambda text: emit("realtime", text=text),
        "on_realtime_transcription_stabilized": lambda text: emit("stabilized", text=text),
    }

    try:
        recorder = AudioToTextRecorder(**filtered_kwargs(AudioToTextRecorder, kwargs))
        emit(
            "ready",
            model=model,
            realtimeModel=realtime_model,
            language=language,
            device=device,
            computeType=compute_type,
        )
        return recorder
    except Exception as exc:
        emit("error", code="recorder_start_failed", message=str(exc))
        return None


def final_text_loop(recorder):
    def process_text(text):
        if text:
            emit("final", text=text)

    while running.is_set():
        try:
            recorder.text(process_text)
        except Exception as exc:
            if running.is_set():
                emit("error", code="final_transcription_failed", message=str(exc))
                time.sleep(0.25)


def feed_audio(recorder, audio_bytes, sample_rate):
    if not audio_bytes:
        return
    try:
        recorder.feed_audio(audio_bytes, original_sample_rate=sample_rate)
    except TypeError:
        recorder.feed_audio(audio_bytes)
    except Exception as exc:
        emit("error", code="feed_audio_failed", message=str(exc))


def main():
    recorder = None
    text_thread = None
    sample_rate = 48000

    for line in sys.stdin:
        if not running.is_set():
            break
        if not line.strip():
            continue

        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            emit("error", code="bad_json", message="Worker received invalid JSON")
            continue

        message_type = payload.get("type")
        if message_type == "shutdown":
            running.clear()
            break

        if message_type == "start":
            sample_rate = int(payload.get("sampleRate") or sample_rate)
            if recorder is None:
                recorder = build_recorder(payload)
                if recorder is None:
                    return 1
                text_thread = threading.Thread(target=final_text_loop, args=(recorder,), daemon=True)
                text_thread.start()
            emit("listening", sampleRate=sample_rate)
            continue

        if message_type == "audio":
            if recorder is None:
                continue
            sample_rate = int(payload.get("sampleRate") or sample_rate)
            try:
                audio_bytes = base64.b64decode(payload.get("audio") or b"")
            except Exception as exc:
                emit("error", code="bad_audio", message=str(exc))
                continue
            feed_audio(recorder, audio_bytes, sample_rate)
            continue

        if message_type == "ping":
            emit("pong")
            continue

    running.clear()
    if recorder is not None:
        try:
            recorder.shutdown()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
