# Creator Prompter Studio

A Next.js teleprompter with a Node.js WebSocket bridge and smart voice following.

## Architecture

- `app/` contains the Next.js interface.
- `server/index.mjs` runs Next.js and the `/ws/stt` WebSocket endpoint.
- Browser mic audio streams to Node as 16-bit PCM chunks.
- Node can stream directly to Deepgram for Node-only/cloud STT, or forward audio to the Python RealtimeSTT fallback.
- The UI matches realtime/final transcripts back to the script and scrolls to the detected line.

## Install

Install Node dependencies:

```bash
npm install
```

Python is only needed if you use `STT_PROVIDER=realtimestt`.

Install Python dependencies with Python 3.11 recommended:

Do not use Python 3.14 for RealtimeSTT right now: PyTorch does not publish compatible wheels for it yet, so installation fails with `No matching distribution found for torch`.

```bash
brew install python@3.11 portaudio
/usr/local/opt/python@3.11/bin/python3.11 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
```

RealtimeSTT may also need PortAudio on your machine. On macOS:

```bash
brew install portaudio
```

The macOS system Python 3.9 is too old for the current RealtimeSTT dependency set. Python 3.14 is too new because `torch` is not available for it yet. Python 3.11 is the safest target for the `.venv`.

## Run

```bash
npm run build
npm run start
```

Open:

```text
http://127.0.0.1:5173
```

## STT Settings

### Option A: Node-only voice tracking

For the least setup friction, use Deepgram from the Node server. This does not need Python, PortAudio, RealtimeSTT, Torch, or Hugging Face.

Create `.env.local`:

```bash
cp .env.example .env.local
```

Then edit `.env.local`:

```text
STT_PROVIDER=deepgram
DEEPGRAM_API_KEY=dg_your_real_key_here
DEEPGRAM_MODEL=nova-3
DEEPGRAM_LANGUAGE=en-US
```

Run:

```bash
npm run build
npm run start
```

### Option B: Local Python voice tracking

For local RealtimeSTT, keep:

```text
STT_PROVIDER=realtimestt
```

Optional but recommended: add a Hugging Face token so model downloads are authenticated and less likely to be rate-limited.

Create `.env.local`:

```bash
cp .env.example .env.local
```

Then edit `.env.local`:

```text
HF_TOKEN=hf_your_token_here
```

The custom Node server loads `.env` and `.env.local`, then passes those values to the selected STT provider.

The Node server passes these environment settings to the Python worker:

```bash
STT_MODEL=small.en \
STT_REALTIME_MODEL=tiny.en \
STT_DEVICE=cpu \
STT_COMPUTE_TYPE=int8 \
npm run dev
```

For a stronger machine, use a larger model:

```bash
STT_MODEL=medium.en STT_REALTIME_MODEL=base.en npm run dev
```

## Script Markup

- Lines starting with `#` become highlighted lines.
- `**bold text**` becomes highlighted text.
- `[[cue text]]` becomes a secondary cue.
