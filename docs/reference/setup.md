# Environment variables, local testing, Zoom Marketplace setup

Part of Arlo's specification, moved out of `CLAUDE.md` to keep it short. The code and tests are held to this text: read it before changing this area, and update it in the same change.

## Environment Variables

Required in `.env` (copy from `.env.example`):

```bash
ZOOM_CLIENT_ID=...              # From Zoom Marketplace
ZOOM_CLIENT_SECRET=...
ZOOM_WEBHOOK_TOKEN=...          # For webhook verification
PUBLIC_URL=https://...          # ngrok HTTPS URL
SESSION_SECRET=...              # 64 chars: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
TOKEN_ENCRYPTION_KEY=...        # Required: 64 hex chars = 32 bytes (AES-256-GCM). 32-char keys and REDIS_ENCRYPTION_KEY are no longer accepted. node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
OPENROUTER_API_KEY=...          # Optional — free models work without it. Needed for any model in OPENROUTER_MODELS that does not end in ":free" (a paid model, billed to this key); without it those are ignored with a warning
OPENROUTER_MODELS=nvidia/nemotron-3-ultra-550b-a55b:free,nvidia/nemotron-3.5-lightning:free,google/gemma-4-31b-it:free   # Bring your own: the OpenRouter model ids this deployment allows, in fallback order (vendor/name or vendor/name:variant; anything else is ignored). Free and paid may be mixed, e.g. google/gemini-2.5-flash-lite with OPENROUTER_API_KEY. DEFAULT_MODEL, FALLBACK_MODEL, NOTES_MODEL and AGENT_MODEL must be in this list. Run backend/scripts/agent-eval.js before making a model the AGENT_MODEL (see "The tool-choice eval" below). This list is the developer's: people who use the app cannot pick a model, the panel has no model setting, and a `model` in a request is ignored
DEFAULT_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free
FALLBACK_MODEL=nvidia/nemotron-3.5-lightning:free
LOG_LEVEL=info                  # 'debug' adds request shapes (field names, sizes). No level logs transcript text, names, ids or tokens
DEMO_MODE=true                  # Always true in this version
AUTO_START_RTMS=false           # true = request transcription as soon as someone opens Arlo. Off by default: a person clicks first
GITHUB_DEFAULT_REPO=owner/name  # Optional. With it Arlo has the tool `open_issue` ("Arlo, open issue 42 and share it"): it opens https://github.com/owner/name/issues/42 in the browser. The owner: letters, digits and inner dashes, at most 39 characters; the name: letters, digits, "_", ".", "-", at most 100, not "." or "..". No URL, no trailing slash, no spaces. Anything else is ignored with one warning that does not print the value. No token is needed: nothing calls GitHub's API (a private repository opens for whoever is signed in to GitHub in their browser). Add github.com to the app's domain allowlist in the Zoom Marketplace
GITHUB_APP_CLIENT_ID=Iv23...    # Optional. The client ID of the GitHub App users connect their own GitHub account through ("Connect GitHub"). 10 to 60 letters, digits, ".", "_", "-". With GITHUB_APP_CLIENT_SECRET and GITHUB_DEFAULT_REPO all set, connecting is available, and Arlo has the tools `github_list_issues`, `github_get_issue` and `github_create_issue`, each run as the owner who typed or approved the request. (GITHUB_TOKEN and GITHUB_MCP_URL are no longer read: there is no token of the deployment's. Remove them from .env.) The app's callback URL is PUBLIC_URL/api/connectors/github/callback; permissions: Issues read and write; installed on the repository; "Expire user authorization tokens" must be on (GitHub App settings, Optional features): Arlo keeps only tokens that expire and come with a refresh token, and refuses and revokes any other
GITHUB_APP_CLIENT_SECRET=...    # Optional, a secret. A client secret generated on the GitHub App's page: 20 to 100 letters, digits, "_". Either one that is set and not accepted is ignored with one warning that does not print the value
ZOOM_MCP_ENABLED=false          # true (exactly) = Arlo has the tool `zoom_save_notes` ("Arlo, open the notes as a doc"): after an owner's approval the notes are written into a new Zoom Doc in that owner's own Zoom account, through Zoom's MCP server (https://mcp.zoom.us/mcp/zoom/streamable), with the Zoom access token Arlo holds for them. Needs the Zoom scope docs:write:import on the app and granted by the user (see Zoom Marketplace Setup). Also the tools `zoom_find_meetings` and `zoom_meeting_summary` ("Arlo, when did we last meet about pricing?"): an owner's past meetings and Zoom's summary of one, read with that owner's own Zoom sign-in; they need the scopes meeting:read:search and meeting:read:assets. Off: no tool, no `open_doc` hand, no Settings row, and the MCP SDK is never loaded
ALLOW_OWN_ARLO_STREAM=true      # On by default: "Take notes yourself" is offered to a person in a meeting where someone else already runs Arlo. false hides it. See the known gap under "Several streams in one meeting"
NOTES_MODEL=...                 # Optional. The model that writes the live notes and answers Ask Arlo. Must be one of OPENROUTER_MODELS; otherwise DEFAULT_MODEL is used
ZOOM_AI_SERVICES_KEY=...        # Optional, a secret. A Zoom AI Services API key: 20 to 4000 visible ASCII characters, no spaces. With it the live notes and "summarize so far" are written by Zoom's Summarizer and the notes' decisions graded by Zoom's Decisions API (see "Zoom AI Services mode"); answers and the tool choice stay with OpenRouter. Sent only to https://api.zoom.us, never logged. A value that is not accepted is ignored with one warning that does not print it. Tests never read it (test/helpers.js clears it unless a test sets a made-up one)
NOTES_INTERVAL_MS=45000         # Whole milliseconds, 15000 to 600000. How often the live notes are written again while new lines arrive (each run is a model call)
APPROVAL_EXPIRY_MS=60000        # Whole milliseconds, 100 to 600000. How long a request to the owner ("share the notes?") waits for an answer
MEETING_FLUSH_GRACE_MS=120000   # Whole milliseconds, 100 to 3600000. How long a meeting's in-memory data is kept after its stream stopped and the last panel disconnected
```

**Note:** `DATABASE_URL` is NOT required — this version has no database.

## Testing Zoom App Locally

1. Start ngrok: `ngrok http 3000 --domain=your-domain.ngrok-free.app`
2. Update `PUBLIC_URL` in `.env`
3. Update Home URL and OAuth Redirect URL in Zoom Marketplace
4. `docker-compose restart backend`
5. In Zoom: Apps → Find your app → Open
6. Right-click app → Inspect Element (DevTools)

## Zoom Marketplace Setup (Required)

1. **Domain Allowlist** — Add `appssdk.zoom.us`. With `ZOOM_MCP_ENABLED=true`, add the host of your account's Zoom Docs links too (seen 2026-11-29: `us01docs.zoom.us`; the server takes any host under `zoom.us`), or the new document opens behind Zoom's "Accessing Untrusted Web Site" page. With `GITHUB_DEFAULT_REPO` set, add `github.com` too: `zoomSdk.openUrl` opens only allowlisted domains (seen 2026-11-27: for a domain that is not on the list Zoom opens its own page "Accessing Untrusted Web Site" in the browser, with the link on it to click, and the call does not fail; Zoom's reference also names error 10015)
2. **OAuth Redirect URL** — `https://{your-domain}/api/auth/callback`
3. **RTMS Scopes** — Enable Transcripts (requires RTMS access approval from Zoom). With `ZOOM_MCP_ENABLED=true` also add the scopes `meeting:read:search` and `meeting:read:assets` (looking up past meetings and their summaries; without them those tools are offered to nobody) and the scope `docs:write:import` (Zoom Docs): without it on a user's token, Zoom's MCP server answers the create with a bare HTTP 403. A user who installed the app before the scope was added gets it by authorizing again (Settings → "Add access in your browser", the web install `GET /api/auth/start`)
4. **SDK Capabilities** — The list is in `zoom-app-manifest.json`. Opening an issue and sharing needs `openUrl` and `promptShareScreen` (in `zoom-app-manifest.json`). The panel asks only for APIs it calls (`getEmojiConfiguration` is not requested: a client that refused it would lose the tier). `promptShareScreen` is asked for in the same capability tier as the reactions: an app configuration without it loses the reactions too until it is added. Add `stopShareScreen` (desktop 5.14.0; Arlo's `stop_screen_share` ends the owner's own screen share with it) and `onShareScreen` (desktop 5.13.5; the panel follows who shares, to tell the server whether there is a share to end) to the app's capabilities: the panel asks for both in the same tier as `shareApp` and `onShareApp` (`SHARE_APP_CAPABILITIES` in `frontend/src/contexts/ZoomSdkContext.jsx`), so an app configuration that lists `shareApp` and not these two loses that tier ("Show to the meeting" too) until they are added. `zoom-app-manifest.json` lists both; an app that was created before 2026-12-03 needs them added by hand. `endCollaborate`, which `close_notes_for_everyone` calls, is in the capabilities already (step 7)
5. **Home URL** — Your ngrok/production URL
6. **Event Subscriptions** — `meeting.rtms_started`, `meeting.rtms_stopped`, `meeting.rtms_interrupted`; optional `rtms.request_status` (shows why a stream request failed). Endpoint: `https://{your-domain}/api/rtms/webhook`
7. **Collaborate mode** — switch it on for the app under Features (Zoom asks for a resubmission for review). Without it `startCollaborate` is refused (error 10089): "Open notes for everyone" then says it could not, and Arlo's `open_notes_for_everyone` ends as failed with the notes still shared (nothing is sent in its place). The APIs (`startCollaborate`, `endCollaborate`, `joinCollaborate`, `leaveCollaborate`, `onCollaborateChange`) are in the SDK capabilities already
8. **Deauthorization Notification Endpoint URL** — the same `https://{your-domain}/api/rtms/webhook`. On `app_deauthorized` the server deletes the user's record and tokens (their GitHub connection and their MCP client for Zoom too), ends their session and closes their open sockets; a panel that reconnects is a guest.

## The tool-choice eval

`backend/scripts/agent-eval.js` asks one model (`fallback: false`) the cases of `backend/scripts/agent-eval-cases.json` (150 cases) through `chooseTool`, and scores what an owner would be shown, not the model's raw answer. Run it before making a model the `AGENT_MODEL`. From `backend/`: `node scripts/agent-eval.js [--models a,b,c] [--runs 2] [--delay-ms 3000] [--verbose]`; it calls OpenRouter, so it needs `AI_ENABLED=true` and `OPENROUTER_API_KEY`, and tests only models in `OPENROUTER_MODELS`.

- A case is `{ kind, said, expectTool, expectArgs?, expectChoice?, state?, context? }`. `state` is the made-up meeting as flags: `notesShared`, `collaborate`, `sharingScreen`, `sharingArlo`, `timerRunning` (true or false), and `lastTool` with `lastMinutes` (what Arlo did last). The model gets them as the server's fixed sentences and as nothing else (`stateOf` calls `buildState` of `services/agent/meetingState.js`; a case that sets any of the four panel flags is one panel that says all four). A case without `state` gives the model no state lines ("Nothing is known about the meeting right now.").
- The model's answer is then worked out as on the server (`outcomeOf`): every call through `validateToolCall`, one per tool, a first call that fails is `none`; with a `state`, the picks whose thing is known not to run are dropped and the "not known" ones go when another is known to run (`applies` in `services/agent/tools.js`). None left: `not_running`. One left: that tool. Two or three left: a choice, but only when every one of them can be a button (`canOffer`: a `choice` text, no arguments, no connector); otherwise the first goes on alone, as on the server.
- `expectTool` is a tool name, `none`, `not_running` (the pick was turned away by the state), or a list when more than one is right; an empty list means only a choice is right. `expectChoice` lists tool names: Arlo asking the owner to choose is right too, when it offers at least two and every one of them is in the list. `expectArgs` is checked when a tool was picked, never for a choice.
- A case that needs a tool the table does not have on this deployment is left out, and that is printed. A missed case prints its number and what was picked (`choice` for a choice), never the request.
- One thing the script does not do that the server does: the request that is word for word one of the candidates winning first, over a choice and over a candidate that is known to run (`typedRequestCovers`). Two things about the cases: for a case without `state` only the first valid call is scored, and a case that sets one of the four panel flags makes the other three known to be false.
