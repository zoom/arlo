# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Arlo Meeting Assistant** is an open-source Zoom Apps reference implementation demonstrating how to build intelligent meeting assistants that capture real-time transcripts using RTMS (Real-Time Media Streams) — **without requiring a meeting bot**. The app runs natively inside Zoom meetings and provides AI-written live notes (summary, decisions, action items) and answers to questions about the meeting.

**IMPORTANT - Demo Mode:** This version runs in **secure demo mode** with **no database**. A meeting's transcript, timeline and notes are held **in memory only while that meeting runs** and are deleted when it ends. Nothing is written to disk and nothing carries from one meeting to the next.

## Demo Mode Features

### Available in Demo Mode:
- **Live transcription** — Real-time via WebSocket; held in memory for the meeting so late or reconnecting panels can catch up
- **Live notes** — Summary, decisions and action items, written from the stored transcript (without the sentences said to Arlo) on a timer and shown to the people who brought Arlo in, and to everyone in the meeting who has Arlo open while one of them shares the notes
- **Ask Arlo** — A typed question, answered from the stored transcript, private to the asker; a general question (a fact, a date, a conversion) is answered from what the model knows and marked "Not from this meeting. May be wrong.", or, with `WEB_SEARCH_ENABLED`, after a web search and marked "From a web search. May be wrong."
- **Meeting record** — What was said and what happened since Arlo joined, for everyone in the meeting
- **Kinds of meeting** — The person who brings Arlo in picks one of six (general, sales, clinical, interview, support, legal) with the Arlo icon on the home page or the meeting's screen, or in Settings; the live notes take that kind's sections, and the notes screen gets a second tab with that kind's example record (an invented patient, account, matter, candidate or customer that ships with the code)

### Not Available in Demo Mode:
- Meeting history
- Search across transcripts
- Upcoming meetings list
- Auto-open meeting feature
- AI chat with past meetings
- VTT/Markdown export

## Development Commands

### Docker Setup (Recommended)

```bash
docker-compose up --build              # Start all services (Backend, Frontend, RTMS)
docker-compose up --build -V           # Rebuild with fresh node_modules
docker-compose logs -f backend         # View backend logs
docker-compose restart backend         # Restart specific service
docker-compose down && docker-compose up --build  # Clean restart
```

### Manual Development

```bash
npm run dev              # Start all services concurrently (backend + frontend + rtms)
npm run dev:backend      # Backend only (nodemon for auto-restart)
npm run dev:frontend     # Frontend only (built bundle, rebuilt on change; `npm run dev -w frontend` for the Vite dev server)
npm run dev:rtms         # RTMS service only
npm run setup            # Install all workspace dependencies
```

### Frontend Build

```bash
npm run build -w frontend    # Vite production build → frontend/build
npm test -w frontend         # Vitest unit + UI state tests (jsdom, Testing Library)
npm run lint -w frontend     # ESLint
```

Files that contain JSX use the `.jsx` extension (Vite requires it).

The frontend container (`npm start`) serves a **built bundle** that is rebuilt on every source change (`frontend/scripts/serve-built.mjs`); reload the Zoom panel to see a change. It does not run Vite's dev server: unbundled modules through ngrok load slowly, and without the hot-reload WebSocket (the backend proxy does not forward it) the Zoom webview can mix cached and new modules and fail to mount. For the hot-reloading dev server in a normal browser, run `npm run dev -w frontend` (set `VITE_HMR=true`).

### ngrok (Required for Zoom App Testing)

```bash
ngrok http 3000                                        # Random domain (changes each restart)
ngrok http 3000 --domain=yourname-arlo.ngrok-free.app  # Static domain (recommended)
# Then update PUBLIC_URL in .env
```

## Architecture

### System Components

1. **In-Meeting Zoom App** (`frontend/`) — React 18 + Base UI + Zoom Apps SDK
   - Runs embedded in Zoom client during meetings
   - One screen at a time (see "Arlo screens"): bring Arlo in, live notes, participant view, meeting record, after the meeting
   - Start/stop RTMS via `zoomSdk.callZoomApi('startRTMS')`

2. **Backend API** (`backend/`) — Node.js/Express (NO DATABASE)
   - Zoom OAuth 2.0 (PKCE flow), session management with httpOnly cookies
   - In-memory token storage (cleared on restart)
   - WebSocket server for live transcript broadcast
   - AI orchestration via OpenRouter (free models by default, no API key required; a deployment can bring its own paid models with `OPENROUTER_MODELS` and `OPENROUTER_API_KEY`, and let a general question be answered after one web search with `WEB_SEARCH_ENABLED`, billed per search); with `ZOOM_AI_SERVICES_KEY` set, the live notes and summaries are written by Zoom AI Services instead (see "Zoom AI Services mode")
   - Knows who brought Arlo in, writes the live notes from the stored transcript, and sends them only to those people, or to everyone in the meeting while an owner shares them

3. **RTMS Service** (`rtms/`) — @zoom/rtms v1.2 (Node 22.20+ or 24.5+)
   - Webhook handlers for `meeting.rtms_started` / `meeting.rtms_stopped`
   - WebSocket-based transcript ingestion from Zoom
   - Public meeting chat, where the SDK delivers it (Linux): `rtms/src/chatPayload.js` reads a chat payload, and each new message to everyone is handed to the backend once, to look for a request to Arlo in it (`docs/reference/streams.md`)

### Data Flow (Demo Mode)

```
Zoom RTMS WebSocket → RTMS Service → Backend (kept in memory for the meeting, then broadcast)
    → WebSocket broadcast → Frontend (live transcript display, < 1s end-to-end)
Panel opens late or reconnects → GET /api/meetings/by-zoom-id/{id}/transcript → what was said so far
Stored lines → notes engine (timer) → notes in the meeting store → `notes.updated` to the owners' sockets, and to every socket verified for the meeting while the notes are shared
```

**SECURITY:** Meeting data lives in memory only (`backend/src/storage/`) and is never written to disk. `backend/src/services/meetingLifecycle.js` deletes a meeting's data when:
- Zoom reports the stream stopped because the meeting ended (stop reason 6), or
- the stream is stopped and no Arlo panel has been connected for `MEETING_FLUSH_GRACE_MS` (default 2 minutes), or
- it is older than 12 hours (also while a panel is still connected), or
- the store holds 500 meetings and a new one arrives: the one written to longest ago is dropped.

Every one of these calls the lifecycle's `onForget` for the meeting once, so what other services hold per meeting (stream operators, approvals, the notes engine's and the agent's state) goes with the data.

The notes, the "who can ask" setting, whether the notes are shared (`notesShared`), what is known about the meeting's streams (and so who its owners are) and the notes engine's timer go in the same flush. A stop, pause, reconnect or restart inside one meeting keeps the data. A server restart clears everything. A transcript line that arrives within ten minutes after a meeting's data was flushed is dropped, not kept. In the ten minutes after Zoom said a meeting ended, a start or reconnect report for it is ignored too: a meeting UUID that ended does not start again.

### Authentication Flow (Zoom OAuth PKCE)

Implemented in `useZoomAuth` hook (`frontend/src/hooks/useZoomAuth.js`) — single source of truth for auth.

```
1. Frontend: GET /api/auth/authorize → { codeChallenge, state }
2. Frontend: Register onAuthorized listener BEFORE calling authorize()
3. Frontend: zoomSdk.authorize({ codeChallenge, state })
4. Zoom fires onAuthorized → { code }
5. Frontend: POST /api/auth/callback { code, state }
6. Backend: Exchanges code for tokens, stores in memory (encrypted), creates session cookie
7. Frontend: login(user) → navigate to /home (the session token stays in the httpOnly cookie and is never returned to JavaScript)
```

**Note:** Users and tokens are stored in memory only. A server restart is survived through an encrypted httpOnly `sessionRestore` cookie (user record + Zoom refresh token, AES-GCM with `TOKEN_ENCRYPTION_KEY`) that rebuilds the in-memory session on the next request; see `backend/src/services/sessionRestore.js`. Without that cookie, the app signs in silently when Zoom still reports the user as authorized.

## Reference: read before you change an area

This file is the short core. The detailed rules live in `docs/reference/`; the code and tests are held to them. **Before changing code in an area below, read its file, and update that file in the same change.** Keep new detail out of this file: add it to the reference file and, if needed, one line here.

| When you touch | Read |
|---|---|
| `frontend/src/views/`, `components/arlo/`, `lib/arloScreen.js`, Collaborate, the shared-issue page, Zoom Docs in the panel, any wording on a screen | `docs/reference/screens.md` |
| `lib/dynamicIndicator.js`, `hooks/useDynamicIndicator.js`, `lib/indicatorTimer.js`, `lib/indicatorReport.js`, backend `services/indicatorReport.js` | `docs/reference/dynamic-indicator.md` |
| `backend/src/services/meetingStreams.js`, `arloPresence.js`, `meetingLifecycle.js`, `rtms/`, pause / stop / reconnect, who is an owner | `docs/reference/streams.md` |
| `services/notesEngine.js`, `aiProvider.js`, `zoomAi.js`, `zoomNotes.js`, `lib/zoomSummary.js`, notes sharing | `docs/reference/notes-and-ai.md` |
| `services/agent/`, `services/approvals.js`, `POST /ask`, tools, sheets, panel hands (`frontend/src/lib/arloActions.js`), `arlo.thinking` / `arlo.did` | `docs/reference/agent.md` |
| `routes/connectors.js`, `services/connectors/` (GitHub connect flow, REST calls, Zoom MCP) | `docs/reference/connectors.md` (tool behaviour: `agent.md`) |
| Any route under `backend/src/routes/`, `services/websocket.js`, a message or response shape, the frontend contexts that read them | `docs/reference/api.md` |
| `config.js`, `.env.example`, a new environment variable, Zoom Marketplace settings | `docs/reference/setup.md` |
| Collaborate, Zoom Docs or Zoom AI Services behaviour that was never run in a meeting | `docs/reference/known-issues.md` |

Rules that hold everywhere (details in the files above):

- **Nothing is posted to the meeting chat, and nothing else changes the meeting, unless an owner has seen exactly what will be posted or done and pressed the button on their own panel, or typed the request themselves in their own panel.** One exception, the owner's decision of 2026-12-02: an owner the server knows to be speaking (their panel's participant id on the transcript line, never a name) may, with "Act on my voice without asking first" on, have their own spoken request run at once for the tools marked `spoken` in the tool table (the same holds, under the same word checks, for that owner's own "Arlo, …" in the meeting chat, known by the sender's participant id from Zoom's SDK): answers and lookups only they see, and fixed actions with an undo (share the notes, open them for everyone, a timer and more time on it, pausing Arlo), and their own reaction, which fades by itself. Nothing a model wrote is posted that way. The transcript, the meeting chat and every model's output are untrusted.
- The model that picks a tool is shown the meeting's state as fixed sentences of the server (`services/agent/meetingState.js`), never its content: no transcript, notes, name or title. The model that answers a general question (`answer_general`) gets the question, today's date and the asker's time zone, and nothing of the meeting. A pick it inferred from that state always gets the sheet; only an owner's own whole-sentence request runs without one.
- Who is an owner is decided on the server. Notes go to owners only, and to everyone verified for the meeting only while `notesShared` is true.
- What a model, GitHub or Zoom answers is rebuilt from known fields as capped plain text; a URL is built or checked by the server and again by the panel.
- Logs, the meeting record, steps and the Dynamic Indicator never carry transcript text, names, user ids, tokens, titles or links.
- In Zoom AI Services mode a job that is Zoom's is never given to OpenRouter when Zoom fails. Only an owner's own choice for their meeting (the Settings switch, `notesBy`) gives the notes and summaries to OpenRouter.

## Key Files & Architecture Details

### Backend (`backend/src/`)
- `server.js` — Express app setup, middleware, route mounting, rate limiting
- `config.js` — Environment variable validation
- `lib/memoryStore.js` — In-memory user and token storage (NO DATABASE)
- `lib/timeZone.js` — Whether a string a panel sent is a time zone name (for a general question; never logged or stored)
- `lib/shape.js` — `isPlainObject`, the one object check for everything that comes from outside. `lib/boundedBody.js` — reading another service's answer up to a byte limit (`readBounded`) and dropping one that is not wanted (`discard`), for Zoom AI Services and GitHub
- `lib/webSource.js` — The host name of a page a web search found, the only part of its address Arlo keeps or shows (never a link)
- `storage/` — The meeting store (transcript segments and timeline per meeting). One in-memory implementation; a database implementation plugs in behind the same interface
- `services/meetingLifecycle.js` — When a meeting's in-memory data is flushed
- `services/meetingStreams.js` — The streams of each meeting, which one the transcript is taken from, and who ran one
- `services/arloPresence.js` — Who brought Arlo in (the owners), the "who can ask" setting, and what each panel is told
- `services/notesEngine.js` — When the live notes are written again, and validation of the model's answer
- `services/modes/` — The six kinds of meeting as profiles (demo mode only): the sections of their notes. See `docs/reference/notes-and-ai.md`
- `services/aiProvider.js` — Which AI provider does which job (notes, summary, answer, tool choice): the one place that decides it. `services/zoomAi.js` — Zoom AI Services' Summarizer and Decisions API with the deployment's key. `services/zoomNotes.js` — the notes and a recap written by Zoom, and the grading of decisions. `lib/zoomSummary.js` — what is taken from the summarizer's Markdown
- `services/agent/` — Arlo's agent: what happens to a request typed in a panel (`POST /ask`), heard in the transcript ("Arlo, …", `commandDetector.js`) or written in the public meeting chat ("Arlo, …"; `chatDetector.js` says whether a message is a request, `chatIntake.js` hands each one on once); `agent.js`, `policy.js`, `tools.js`, `texts.js`, `hands.js`, `meetingState.js` (the meeting's state as fixed sentences for the model that picks a tool). Every tool, sheet, label and limit: `docs/reference/agent.md`
- `services/approvals.js` — Requests that an owner answers in their panel (`share_notes`, `agent_action`, `agent_choice`), in memory per meeting. See `docs/reference/agent.md`
- `routes/arlo.js` — Arlo's routes for one meeting (state, settings, notes, ask, notes-request, approvals)
- `routes/connectors.js`, `middleware/authLimiter.js`, `services/connectors/` — "Connect GitHub" (the flow, each user's encrypted tokens, the REST calls) and saving notes as a Zoom Doc through Zoom's MCP server, one client per user (`zoom.js`), and reading an owner's past meetings and Zoom's summary of one the same way (`zoomMeetings.js`). `lib/notesText.js` — the stored notes as plain text and as escaped Markdown. `lib/accessLog.js` — the access log's format. See `docs/reference/connectors.md`
- `routes/` — auth, meetings (one running meeting's transcript and timeline), arlo, rtms, zoom-meetings (a demo-mode stub), preferences, tokens, connectors
- `services/` — auth (token/PKCE/encryption), openrouter (LLM), websocket (broadcast).
- `middleware/auth.js` — `requireAuth` and `optionalAuth` session middleware

### Frontend (`frontend/src/`)
- `App.jsx` — HashRouter, route definitions, provider hierarchy: Theme → ZoomSdk → Auth → Meeting → Arlo → Toast
- `index.css` — Design tokens, typography (Source Serif 4 + Inter), light/dark theme variables
- `views/` — ArloMeetingView (the in-meeting screens), MeetingRecordView, Auth, Home (in demo mode a few lines outside a meeting, and inside one it leads straight to the meeting's screen; otherwise the chosen vertical's dashboard with example data), Settings, Onboarding (`/welcome`). The old in-meeting dashboard and the views for stored meetings (list, detail, search, upcoming) were removed on 2026-12-10
- `components/arlo/` — The Arlo screens' parts: BringArloIn, AskHost, LiveNotes, NotesDocument, NotesBy (the line "Notes by Zoom AI Services"), StatusLine, LastDid (the last thing Arlo did, under the status line), AskArlo, TryAsking (three example requests while there are no notes), PostNotesToChat, ShareNotes, ApprovalSheet, ParticipantView, AfterMeeting, OpenNotesForEveryone, CollaborateNotes (the notes as a document in Zoom's Collaborate mode), UnsureNotice (the notice "Arlo isn't sure what was asked."), GithubResult, ZoomDocResult and ZoomMeetingsResult (what Arlo found on GitHub, the Zoom Doc it saved the notes to, or what Zoom answered about past meetings, for one owner). `components/ZoomDocsConnector.jsx` — the Zoom Docs row in Settings. `components/SettingsToggle.jsx` — the switch every Settings row uses. `modes/records/` — the example record of each kind of meeting (demo mode), drawn by `components/arlo/ModeRecord.jsx`
- `lib/arloScreen.js` — Which screen to show, and who may control Arlo (owners only). `lib/notesText.js` — notes as plain text. `lib/postNotes.js` — the one place the notes are posted to the meeting chat ("Post notes to chat" only). `lib/approvalNotice.js` — Zoom's notification "Arlo needs your OK" when a sheet arrives while the panel is not visible: fixed words, once per approval id and at most one per 30 seconds per panel whatever the approval (one held back is not shown later). `lib/approvalKinds.js` — per kind of approval, the sheet's texts (`agent_choice`: a button per option and "None of these"); agreeing only reports the answer, the server does the work (a kind that is not listed is not shown and is left to expire). `lib/screenShare.js` — whether this person shares their screen and the call that ends it, with every guess about that API in `SCREEN_SHARE_GUESSES`. `lib/copyText.js` — copy with a fallback for webviews without the clipboard API. `lib/collaborate.js` — Zoom's Collaborate mode: starting it with the screen-share fallback, where the app must be while it runs (`collaborateRedirect`), and every guess about that API in one commented place (`COLLABORATE_GUESSES`). `lib/meetingControls.js` — the Zoom calls for the meeting controls (unmute, mute everyone, more time on a timer, breakout rooms), with every guess about them in `MEETING_CONTROL_GUESSES`. `lib/arloStatus.js` — where Arlo is for this person, read by the status line and by what the panel tells the server it can pause, resume or remove
- `contexts/` — AuthContext (session), ZoomSdkContext (SDK init; `collaborateSupported`, and `inCollaborate` while the app runs in Collaborate: `runningContext` then still reads `inMeeting`, and the context is read again on `onRunningContextChange` and `onCollaborateChange`), MeetingContext (active meeting + WS, `meetingEnded`), ArloContext (Arlo's state incl. `notesShared`, notes (an owner's, or shared ones for anyone while shared), `setShareNotes`, ask, settings, the owner's `approvals` queue and a participant's `notesRequest`), ServerSettingsContext (demo mode flags)
- `hooks/useZoomAuth.js` — In-client OAuth PKCE flow hook
- `lib/sdkCapabilities.js` — Which Zoom Apps SDK APIs the panel asks for, in groups, and how it finds out which of them a client or a Marketplace app gives it: everything in one `config` call, and group by group when Zoom refuses (an app whose new version is still in review). The panel runs with what it is given; see `docs/reference/setup.md`, step 4
- `lib/dynamicIndicator.js` + `hooks/useDynamicIndicator.js` + `lib/indicatorTimer.js` — Zoom's Dynamic Indicator (a status in Zoom's meeting window, seen by everyone), set only for confirmed state and only from the fixed sentences in `INDICATOR_STRINGS`. `lib/indicatorReport.js` — what an owner's panel tells the server about its calls to the indicator, in fixed words, for the log (backend `services/indicatorReport.js`). See `docs/reference/dynamic-indicator.md`
- `components/AppShell.jsx` — Persistent header + `<Outlet />`

### Monorepo (npm workspaces)

The root `package.json` defines 3 workspaces: `backend`, `frontend`, `rtms`. Install dependencies into a specific workspace:

```bash
npm install <package> -w backend      # Add to backend
npm install <package> -w frontend     # Add to frontend
npm install <package> -w rtms         # Add to rtms
```

## Frontend UI (Base UI)

The frontend uses `@base-ui/react` for accessible, unstyled components, styled with plain CSS and CSS custom properties.

### Import Pattern

Import Base UI from the main entry (project convention, kept from the CRA days when subpath imports failed):

```javascript
// CORRECT
import { Tabs, Collapsible, Tooltip } from '@base-ui/react';

// AVOID — subpath imports
import { Tabs } from '@base-ui/react/tabs';
```

### Styling Conventions

- CSS data attributes for state: `[data-active]`, `[data-pressed]`, `[data-panel-open]`
- Design tokens in `frontend/src/index.css` under `:root`
- Dark mode: `.dark` class on `<html>`, toggled via ThemeContext
- Fonts: Source Serif 4 (serif) + Inter (UI chrome)
- Icons: `lucide-react` throughout the app

## REST API and WebSocket

Every route and message, with its fields, who may call it and who receives it: `docs/reference/api.md` (connectors: `docs/reference/connectors.md`). In short: `/api/auth/*` (PKCE sign-in, settings and feature flags, logout), `/api/connectors/*`, `/api/tokens` and `/api/rtms/*` (RTMS REST testing), `/api/meetings/by-zoom-id/:id/arlo/*` (state, settings, notes, ask, actions, approvals; each needs the `meetingAccess` cookie for exactly that meeting) There are no routes for stored meetings, search or `/api/ai`; `/api/zoom-meetings` answers with demo-mode stubs. The WebSocket (`/ws?meeting_id=`) is authenticated by httpOnly cookies on the handshake; no token goes in the URL.

## Environment and Zoom Marketplace

Copy `.env.example` to `.env`. Required: `ZOOM_CLIENT_ID`, `ZOOM_CLIENT_SECRET`, `ZOOM_WEBHOOK_TOKEN`, `PUBLIC_URL`, `SESSION_SECRET`, `TOKEN_ENCRYPTION_KEY` (64 hex chars). `DATABASE_URL` is not used. Every variable with its accepted form, the steps to test in Zoom, and the Marketplace settings (allowlist, scopes, SDK capabilities, event subscriptions, Collaborate, deauthorization): `docs/reference/setup.md`.

## Security (Demo Mode)

This demo mode version prioritizes security by never storing customer data:

- **No database** — All data exists in memory only
- **Tokens in memory** — OAuth tokens stored encrypted in memory, cleared on restart
- **No persistent storage** — A meeting's transcript, notes and owners are held in memory while the meeting runs and deleted when it ends; nothing is saved to disk
- **Notes are the owners' to share** — sent only to the sockets of the people who brought Arlo in, until one of them shares them ("Share notes with everyone", or by approving a request): then everyone verified for that meeting who has Arlo open gets them, guests included, until an owner stops sharing or the meeting ends
- **Zoom Docs as the person who agreed** — a document is created only after an owner's approval, in that owner's own Zoom account, with their own Zoom access token, which is sent to Zoom's one MCP URL and nowhere else and never logged. The notes text is escaped so it stays text in the document. Zoom's answer is untrusted: only a link under `zoom.us` is taken, it goes to that one owner's panels, and it is posted to the chat only when the sheet they approved said so. The document's title and link are never in the record, a step or a log line; a new document is private to its creator
- **Past Zoom meetings as the person who asked or agreed** — looked up through Zoom's MCP server with that owner's own Zoom sign-in, only for their own request (typed, or spoken when the server knows it is them speaking) or after their approval. Only each meeting's topic, time and length and the summary's text are kept from Zoom's answer. They go to the model that answers (OpenRouter), which writes a short answer; that answer goes to that one owner's panels and nowhere else: no record, no log, nothing kept after the call, and the chat only by that owner's own "Post to chat"
- **GitHub as the person, not the deployment** — there is no GitHub token of the deployment's. A user connects their own account; their tokens are encrypted in memory, used for the calls that one owner typed or approved, and revoked at GitHub on Disconnect, logout and `app_deauthorized` (best effort), as is every token GitHub issued that Arlo did not keep. What GitHub answers is untrusted: rebuilt as capped plain text, shown to that one owner, never posted, stored, logged or given to a model by the server
- **Zoom AI Services key** — from the environment only, sent in `x-api-key` to `https://api.zoom.us` and nowhere else, no redirect followed, never in a log line, an error or a response. What Zoom answers is untrusted: rebuilt as capped plain text from known sections, never HTML. When Zoom fails nothing is sent to another provider in its place
- **Session cookies** — httpOnly, secure, SameSite=lax. Three kinds that cannot stand in for each other: `sessionToken` (who you are), `meetingAccess` (which meeting you are in), `sessionRestore` (encrypted, rebuilds a session after a restart)
- **HMAC verification** — All Zoom webhooks verified with timing-safe comparisons
- **Rate limiting** — Global, auth, and AI endpoint limits via `express-rate-limit`
- **WebSocket auth** — verified meeting-access cookie required for all connections; it grants the meeting only. A socket is a signed-in user only through a valid session, re-checked whenever its user is read

**Privacy Notice:** Arlo keeps a meeting's transcript and notes in memory while the meeting is running, and they are deleted when the meeting ends. Nothing is written to disk or kept between meetings. Transcript text is sent to the configured AI provider to produce notes and answers; that provider's retention terms apply to what it receives. With the Linux RTMS SDK, public meeting chat reaches the server: a message that is not a request to Arlo ("Arlo, …") is dropped at once, one that is goes to the AI provider like a spoken request, and chat is not stored. In Zoom AI Services mode the notes and summaries are written by Zoom AI Services from the transcript, and questions to Arlo still send transcript text to OpenRouter. A general question sends the question, today's date and the asker's time zone to OpenRouter, and nothing of the meeting. With `WEB_SEARCH_ENABLED`, a general question may also be sent, as a search the model writes from it, to the search engine OpenRouter uses; nothing of the meeting goes with it. With `ZOOM_MCP_ENABLED`, a question about earlier meetings sends what Zoom returns about them (topics, times, Zoom's summaries) to OpenRouter to write the answer.

## Branch Information

- **`main`** — Secure demo mode (this version, no database)
- **`feature/database-enabled`** — Full version with MySQL database (for production use)

## Documentation Reference

- `docs/reference/` — The detailed specification by area (see the table above); current
- `/SPEC.md`, `/docs/ARCHITECTURE.md`, `/docs/TROUBLESHOOTING.md` — Older documents; parts describe the database version, so check them against the code before relying on them

## Known Issues

- Frontend uses Vite + Vitest (migrated from CRA in Nov 2026), NOT Next.js
- Sessions survive a server restart via the `sessionRestore` cookie; a session older than 24 hours signs in again (silently, inside Zoom)
- Features requiring stored data show "not available in demo mode" messaging
- Features built from Zoom's reference and not yet run in a real meeting (Collaborate mode, Zoom Docs, Zoom AI Services mode), and later work: `docs/reference/known-issues.md`
