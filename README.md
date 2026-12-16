# Voxelle — Voice-First AI Assistant & Workspace

Voxelle is a voice-first, multimodal AI assistant built on **Next.js 16 (App Router)** and **React 19**. It streams replies token-by-token over NDJSON, executes tool calls **on the server** (including a real, downloadable `.ics` calendar file), feeds results back to the model, and talks back through browser speech synthesis — wrapped in a flat, token-driven interface with an honest telemetry panel.

The UI uses a three-layer design-token system (primitive → semantic → component), a true-neutral dark theme with a light-mode toggle, and a single signal-blue accent reserved for data and live state. The product's own waveform is the signature element: a persistent signal spine driven by the real microphone analyser. See [`src/app/globals.css`](src/app/globals.css) for tokens and [`src/components/design/`](src/components/design) for the small design primitives.

No API key? It runs in **demo mode** with the same streaming pipeline and the same server-side tool execution.

| Empty workspace | Real tool execution |
| :---: | :---: |
| ![Empty workspace with action cards](public/screenshots/empty-state.png) | ![Calendar tool creating a downloadable .ics event](public/screenshots/tool-execution.png) |

---

## ✨ Features

### 🎙️ Voice-first interaction
- **Speech-to-text** via the browser's Web Speech API, with a live interim transcript while you speak.
- **Text-to-speech** with sentence-bounded chunking (long replies don't get truncated by Chrome), a watchdog for engines that hang, and an iOS unlock primer.
- **Real audio visualizer** — an `AnalyserNode` FFT wired to the microphone drives the session meter through an external store, so per-frame updates never re-render the app.
- Instant interruption: tap the mic or send text to silence playback immediately.

### 🌐 Streaming multi-provider engine
One server route (`/api/chat`) streams a uniform **NDJSON event protocol** (`meta` · `delta` · `tool` · `tool_result` · `error` · `done`) regardless of provider:

| Provider | Notes |
| :--- | :--- |
| **Google Gemini** (`gemini-3.6-flash`) | Multimodal — image attachments are read by the model. |
| **Groq** (`llama-3.3-70b-versatile`) | Ultra-low-latency token streaming (text-only). |
| **Demo mode** | Default. Full simulated pipeline, no keys required. |

If the configured provider fails before streaming (missing key, HTTP error), the route **degrades to demo mode** and the header chip says exactly why. Client disconnects propagate to the upstream fetch, so a departed browser stops the provider stream.

### 🔌 Real agentic tool loop
Tool calls don't just animate — they execute:
1. The model emits a function call (`add_calendar_event`, `toggle_smart_home_device`, `calculate_expression`, or `get_world_time`).
2. The **server executes it**: calendar events produce a genuine timezone-aware RFC 5545 `.ics` file (`UTC start and end times`, downloadable inline or from the Activity drawer); `calculate_expression` evaluates arithmetic via a safe recursive-descent parser (no `eval`); `get_world_time` resolves live city/IANA times via `Intl.DateTimeFormat`; smart-home toggles return an explicitly *simulated* result.
3. The outcome is sent **back to the model** (Gemini `functionResponse` / Groq `role: "tool"`), and the confirmation it streams is grounded in what actually ran.
4. Unknown tool names proposed by the model are rejected by a server-side allow-list.

### ⌨️ Keyboard shortcuts & URL state
- `⌘K` / `Ctrl+K`: Open the workspace command palette & thread switcher
- `⌘I` / `Ctrl+I`: Toggle the Activity & telemetry drawer
- `⌘,` / `Ctrl+,`: Open Voice & appearance settings
- `/`: Focus the message composer (outside inputs and open dialogs)
- `Esc`: Stop active generation, mute spoken playback, or close the topmost overlay
- URL query params (`?thread=<id>&panel=activity`) keep the active thread and Activity drawer deep-linkable.

### 🖼️ Multimodal vision
Drag & drop, click, or paste (`⌘V`) images. Oversized images are downscaled in-memory before upload; MIME type and size are re-validated server-side.

### 💾 Conversations that persist
Multi-conversation threads stored in `localStorage` (with automatic migration from the old single-history format), per-thread storage, and a thread switcher in the sidebar.

---

## 🏗️ Architecture

```
┌───────────────────────────── Browser ─────────────────────────────┐
│  useAssistant (composition)                                       │
│   ├─ useSpeechRecognition   Web Speech STT + mic analyser → store │
│   ├─ useSpeechSynthesis     chunked TTS, watchdog, voice picker   │
│   ├─ useConversations       threads index + localStorage          │
│   ├─ useSessionEvents       telemetry log                         │
│   └─ useChatPipeline        requests, NDJSON stream, tool events  │
└───────────────────────────────┬───────────────────────────────────┘
                                │ POST /api/chat  (NDJSON)
┌───────────────────────────────▼───────────────────────────────────┐
│  Route handler: validate → rate-limit → dispatch                  │
│   ├─ streamGemini / streamGroq  (reusable turn helpers)           │
│   ├─ executeToolCall            server-side tool execution        │
│   └─ streamMock                 demo / degraded fallback          │
│  Every path: announce tool → execute → report → round-trip to the │
│  model (one round-trip max) → stream confirmation → done          │
└───────────────────────────────────────────────────────────────────┘
```

Design notes worth reading in the source:
- **One staleness mechanism** — a generation token bumped by every request and reset governs all late async work (`src/hooks/useChatPipeline.ts`).
- **Single history policy** — the 10-turn window is defined once (`src/lib/chatResponse.ts`) and re-applied defensively by the server sanitizer.
- **Truncation honesty** — a stream that ends without `done`, or with `MAX_TOKENS`/`SAFETY`, is flagged in the UI and never spoken aloud as a complete answer.
- **Markdown safety** — assistant replies render through Astryx `Markdown` (`@astryxdesign/core/Markdown`) with `http(s):`-only link validation (`src/components/ChatLog.tsx`).

---

## 🛠️ Tech stack

- **Next.js 16** (App Router, Turbopack), **React 19**, **TypeScript 5** (strict)
- **Astryx v0.7.13** (`@astryxdesign/core`, custom `src/themes/voxelle/voxelleTheme.ts`) · **Tailwind CSS v4** · **lucide-react** · **Inter** (`next/font`)
- **Web Speech API** (STT/TTS) · **Web Audio API** (analyser)
- Google Generative Language API · Groq Cloud API
- Tests use the **Node.js test runner** and Playwright with Chromium

---

## 🚀 Getting started

```bash
git clone https://github.com/Sujaya-Nimneth/voxelle.git
cd voxelle
npm install
cp .env.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). With no configuration, Voxelle runs in demo mode.

### Environment

| Variable | Values | Default | Description |
| :--- | :--- | :--- | :--- |
| `AI_PROVIDER` | `gemini` · `groq` · `mock` | `mock` | Which engine serves `/api/chat`. |
| `GEMINI_API_KEY` | — | — | Required when `AI_PROVIDER=gemini`. |
| `GEMINI_MODEL` | — | `gemini-3.6-flash` | Any Gemini model id. |
| `GROQ_API_KEY` | — | — | Required when `AI_PROVIDER=groq`. |
| `GROQ_MODEL` | — | `llama-3.3-70b-versatile` | Any Groq model id. |

Keys live only in `.env.local` (gitignored) and are never sent to the client.

### Tests

```bash
npm test                     # Offline tests for stream parsing, tool executors, .ics generation,
                             # math/world-clock tools, provider helpers, speech chunks
npm run lint                 # eslint (repo-wide)
npx tsc --noEmit             # strict typecheck (src + tests)
npm run build
npx astryx doctor --built .next
npx astryx doctor --built .
npx playwright install chromium
npm run test:browser
VOXELLE_PROFILE=1 npx playwright test performance
```

---

## ⚠️ Honest limitations

- **Smart home is simulated.** There is no device hub; tool results are labeled as simulated everywhere they appear.
- **Local rate limits are per instance.** Configure the shared quota and authenticated proxy described below before exposing a paid deployment.
- **STT/TTS depend on the browser.** Browser recognition may transmit audio to a speech service. Unsupported browsers offer text input.
- **No streaming TTS** — speech begins after the reply completes.
- History lives in `localStorage`: per-device, capped, and images are stripped before storing.

## 🗺️ Roadmap ideas

- Streaming TTS (sentence-level playback as deltas arrive)
- Server-side sessions + auth for cross-device history
- Provider failover chains (Gemini → Groq → demo) and runtime provider selection
- Real integrations behind the tool allow-list (calendar API with OAuth)

---

## 📄 License

[MIT](./LICENSE)

### Gemini migration

Remove any old `GEMINI_MODEL=gemini-2.0-flash` override or set a supported model explicitly. The default is now `gemini-3.6-flash`. The server preserves signed model parts across tool calls and allows 2,048 output tokens. Test your model and quota before deploying. With a test key in the environment, run `VOXELLE_LIVE=1 node --test tests/live.test.ts` to send three synthetic requests to Google. These calls may incur provider charges.

### Public deployment

Set `SITE_URL` to the canonical HTTPS origin before building. For public paid access, put the application behind an authenticated proxy that removes incoming `X-Voxelle-User`, sets it to a stable opaque user ID and prevents direct origin access. Enable `VOXELLE_PUBLIC=1`, supply the two Upstash REST variables and set `VOXELLE_DAILY_REQUESTS` to a positive whole number. The shared quota reserves up to 30 requests per user per minute and limits total requests across instances over 24 hours. An unavailable quota service blocks requests. Set a hard spending cap with the model provider as well. Each request can include two model calls and token costs vary.

Local mode uses a per-process bucket shared by clients. Only set `TRUST_PROXY=1` when a trusted proxy overwrites X-Real-IP. A request may contain at most 8 MiB of JSON, a 4 MiB image and 4,000 characters of new text.
