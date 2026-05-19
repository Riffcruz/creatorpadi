import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import next from "next";
import WebSocket, { WebSocketServer } from "ws";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = new URL("..", import.meta.url);

function loadDotEnvFile(filename) {
  const path = fileURLToPath(new URL(filename, projectRoot));
  if (!existsSync(path)) return;

  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (!key || process.env[key] !== undefined) continue;

    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    process.env[key] = value;
  }
}

loadDotEnvFile(".env");
loadDotEnvFile(".env.local");

const dev = process.env.NODE_ENV !== "production";
const hostname = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 5173);

const app = next({ dev, hostname, port });
const handle = app.getRequestHandler();

function sendJson(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function usableSecret(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed) return "";
  if (/your_|paste_|example|change_me/i.test(trimmed)) return "";
  return trimmed;
}

function selectedSttProvider() {
  const configured = String(process.env.STT_PROVIDER || "").trim().toLowerCase();
  if (configured) return configured;
  return usableSecret(process.env.DEEPGRAM_API_KEY) ? "deepgram" : "realtimestt";
}

function providerLabel(provider) {
  if (provider === "deepgram") return "Deepgram";
  if (provider === "realtimestt") return "RealtimeSTT";
  return provider || "unknown";
}

function startDeepgramWorker(ws) {
  const apiKey = usableSecret(process.env.DEEPGRAM_API_KEY);
  if (!apiKey) {
    sendJson(ws, {
      type: "error",
      code: "deepgram_key_missing",
      message: "Deepgram is selected, but DEEPGRAM_API_KEY is missing in .env.local"
    });
    return null;
  }

  let deepgram = null;
  let deepgramReady = false;
  let clientClosed = false;
  let sampleRate = 48000;
  const bufferedAudio = [];
  const maxBufferedChunks = 120;

  const closeDeepgram = () => {
    if (!deepgram) return;
    if (deepgram.readyState === WebSocket.OPEN) {
      try {
        deepgram.send(JSON.stringify({ type: "Finalize" }));
        deepgram.send(JSON.stringify({ type: "CloseStream" }));
      } catch {
        // The socket is already closing; nothing useful to recover here.
      }
    }
    deepgram.close();
  };

  const forwardAudio = (chunk) => {
    if (!deepgram || deepgram.readyState === WebSocket.CLOSED) return;
    if (deepgram.readyState !== WebSocket.OPEN || !deepgramReady) {
      bufferedAudio.push(Buffer.from(chunk));
      if (bufferedAudio.length > maxBufferedChunks) bufferedAudio.shift();
      return;
    }
    deepgram.send(chunk);
  };

  const connectDeepgram = (config = {}) => {
    if (deepgram && deepgram.readyState !== WebSocket.CLOSED) return;

    sampleRate = Number(config.sampleRate || sampleRate) || 48000;
    const model = process.env.DEEPGRAM_MODEL || "nova-3";
    const language = process.env.DEEPGRAM_LANGUAGE || "en-US";
    const endpointingMs = Math.round(
      Number(process.env.DEEPGRAM_ENDPOINTING_MS)
      || Number(config.silenceSeconds || 0.55) * 1000
    );
    const params = new URLSearchParams({
      model,
      language,
      encoding: "linear16",
      sample_rate: String(sampleRate),
      channels: "1",
      interim_results: "true",
      smart_format: "true",
      punctuate: "true",
      vad_events: "true",
      endpointing: String(Math.max(100, Math.min(1800, endpointingMs))),
      utterance_end_ms: String(Math.max(600, Math.min(2500, endpointingMs + 450)))
    });

    deepgram = new WebSocket(`wss://api.deepgram.com/v1/listen?${params}`, {
      headers: {
        Authorization: `Token ${apiKey}`
      }
    });

    deepgram.on("open", () => {
      deepgramReady = true;
      sendJson(ws, {
        type: "ready",
        provider: "deepgram",
        model,
        realtimeModel: "live streaming",
        language,
        device: "cloud",
        computeType: "node-websocket"
      });
      sendJson(ws, { type: "listening", provider: "deepgram", sampleRate });
      while (bufferedAudio.length && deepgram.readyState === WebSocket.OPEN) {
        deepgram.send(bufferedAudio.shift());
      }
    });

    deepgram.on("message", (data) => {
      let event;
      try {
        event = JSON.parse(data.toString());
      } catch {
        return;
      }

      if (event.type === "SpeechStarted") {
        sendJson(ws, { type: "vad_start", provider: "deepgram" });
        return;
      }

      if (event.type === "UtteranceEnd") {
        sendJson(ws, { type: "vad_stop", provider: "deepgram" });
        return;
      }

      if (event.type !== "Results") return;

      const alternative = event.channel?.alternatives?.[0];
      const text = String(alternative?.transcript || "").trim();
      if (!text) return;

      sendJson(ws, {
        type: event.is_final || event.speech_final ? "final" : "realtime",
        provider: "deepgram",
        text,
        confidence: alternative?.confidence,
        speechFinal: Boolean(event.speech_final)
      });
    });

    deepgram.on("error", (error) => {
      sendJson(ws, {
        type: "error",
        provider: "deepgram",
        code: "deepgram_socket_error",
        message: error.message || "Deepgram connection failed"
      });
    });

    deepgram.on("close", (code, reason) => {
      deepgramReady = false;
      if (!clientClosed) {
        sendJson(ws, {
          type: "worker_exit",
          provider: "deepgram",
          code,
          signal: reason?.toString() || ""
        });
      }
    });
  };

  ws.on("message", (message, isBinary) => {
    if (isBinary) {
      forwardAudio(Buffer.from(message));
      return;
    }

    try {
      const payload = JSON.parse(message.toString());
      if (payload.sampleRate) sampleRate = Number(payload.sampleRate);
      if (payload.type === "start") {
        connectDeepgram(payload);
        return;
      }
      if (payload.type === "shutdown") {
        clientClosed = true;
        closeDeepgram();
        return;
      }
      if (payload.type === "ping") {
        sendJson(ws, { type: "pong" });
      }
    } catch {
      sendJson(ws, { type: "error", message: "Invalid client message" });
    }
  });

  ws.on("close", () => {
    clientClosed = true;
    closeDeepgram();
  });

  ws.on("error", () => {
    clientClosed = true;
    closeDeepgram();
  });

  return null;
}

function startRealtimeSttWorker(ws) {
  const localPython = fileURLToPath(new URL("../.venv/bin/python", import.meta.url));
  const brewPythonIntel = "/usr/local/opt/python@3.11/bin/python3.11";
  const brewPythonAppleSilicon = "/opt/homebrew/opt/python@3.11/bin/python3.11";
  const python = process.env.PYTHON
    || (existsSync(localPython) ? localPython : null)
    || (existsSync(brewPythonIntel) ? brewPythonIntel : null)
    || (existsSync(brewPythonAppleSilicon) ? brewPythonAppleSilicon : null)
    || "python3";
  const workerPath = new URL("../stt/realtimestt_worker.py", import.meta.url);
  const worker = spawn(python, [fileURLToPath(workerPath)], {
    cwd: fileURLToPath(projectRoot),
    env: {
      ...process.env,
      PYTHONUNBUFFERED: "1"
    },
    stdio: ["pipe", "pipe", "pipe"]
  });

  let stdoutBuffer = "";
  let stderrBuffer = "";
  let sampleRate = 48000;

  const writeCommand = (payload) => {
    if (worker.stdin.writable) {
      worker.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  };

  worker.stdout.setEncoding("utf8");
  worker.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    const lines = stdoutBuffer.split("\n");
    stdoutBuffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        sendJson(ws, JSON.parse(line));
      } catch {
        sendJson(ws, { type: "worker_log", message: line });
      }
    }
  });

  worker.stderr.setEncoding("utf8");
  worker.stderr.on("data", (chunk) => {
    stderrBuffer += chunk;
    const lines = stderrBuffer.split("\n");
    stderrBuffer = lines.pop() || "";

    for (const line of lines) {
      if (line.trim()) {
        sendJson(ws, { type: "worker_log", level: "stderr", message: line });
      }
    }
  });

  worker.on("exit", (code, signal) => {
    sendJson(ws, { type: "worker_exit", code, signal });
  });

  ws.on("message", (message, isBinary) => {
    if (isBinary) {
      writeCommand({
        type: "audio",
        sampleRate,
        audio: Buffer.from(message).toString("base64")
      });
      return;
    }

    try {
      const payload = JSON.parse(message.toString());
      if (payload.sampleRate) sampleRate = Number(payload.sampleRate);
      writeCommand(payload);
    } catch {
      sendJson(ws, { type: "error", message: "Invalid client message" });
    }
  });

  ws.on("close", () => {
    writeCommand({ type: "shutdown" });
    setTimeout(() => {
      if (!worker.killed) worker.kill("SIGTERM");
    }, 1200).unref();
  });

  ws.on("error", () => {
    writeCommand({ type: "shutdown" });
  });

  return worker;
}

await app.prepare();

const server = createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  handle(req, res);
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 1024 * 1024
});

wss.on("connection", (ws) => {
  const provider = selectedSttProvider();
  sendJson(ws, {
    type: "hello",
    message: "Connected to Creator Prompter STT",
    provider,
    providerLabel: providerLabel(provider)
  });

  if (provider === "deepgram") {
    startDeepgramWorker(ws);
    return;
  }

  startRealtimeSttWorker(ws);
});

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  if (url.pathname !== "/ws/stt") {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

server.listen(port, hostname, () => {
  console.log(`Creator Prompter Studio ready at http://${hostname}:${port}`);
});
