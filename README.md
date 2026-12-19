# Poppy — AI party planning assistant

Poppy is the pink, three-panel React/Vite app in the repository-root `src/` folder. Its chat and voice commands share the backend Gemini function-calling session. The separate `frontend/` directory is the Gatherwell demo app.

## Setup

Copy `backend/.env.example` to `backend/.env`, then fill in only the credentials for features you want. The frontend contains no API keys: browser requests use the `/api` Vite proxy to `http://localhost:3001`.

Backend, in one PowerShell terminal:

```powershell
Set-Location .\backend
npm.cmd install
npm.cmd run dev
```

Poppy, in a second PowerShell terminal at the repository root:

```powershell
npm.cmd install
npm.cmd run dev
```

Build and backend tests:

```powershell
npm.cmd run build
Set-Location .\backend
npm.cmd test
```

`GET /api/health` reports configured feature flags. On startup, the backend lists enabled and disabled integrations without printing credential values. Event status is available at `GET /api/events/:id/status`; Poppy refreshes it every 15 seconds only while the browser tab is visible.

## Backend environment variables

| Variable | Purpose | Needed for |
|---|---|---|
| `PORT` | Express listening port (default `3001`) | Backend |
| `DEMO_MODE` | Use local sample planning results; delivery is never sent | Offline demo |
| `GEMINI_API_KEY` | Server-side Gemini access | Live planning, invitation design |
| `GEMINI_MODEL` | Primary text model | Gemini |
| `GEMINI_FALLBACK_MODELS` | Comma-separated fallback model names; one fallback retry is made | Gemini fallback |
| `GEMINI_IMAGE_MODEL` | Poster image model | AI poster images |
| `GOOGLE_PLACES_API_KEY` | Venue search provider | Live venue search |
| `PEXELS_API_KEY` | Stock poster image source | Stock poster images |
| `UNSPLASH_ACCESS_KEY` | Alternative stock poster image source | Stock poster images |
| `DATA_STORE` | Select file or Supabase-backed storage | Persistence |
| `SUPABASE_URL` | Supabase project URL | Supabase storage |
| `SUPABASE_SECRET_KEY` | Supabase server-side secret | Supabase storage |
| `BREVO_API_KEY` | Email provider | Sending approved invitations/enquiries |
| `BREVO_SENDER_EMAIL` | Verified sender address | Sending email |
| `TWILIO_ACCOUNT_SID` | Twilio account | WhatsApp delivery |
| `TWILIO_API_KEY_SID` | Twilio API key identifier | WhatsApp delivery |
| `TWILIO_API_KEY_SECRET` | Twilio API key secret | WhatsApp delivery |
| `TWILIO_WHATSAPP_FROM` | WhatsApp sender | WhatsApp delivery |
| `TWILIO_WHATSAPP_CONTENT_SID` | Approved message template | WhatsApp delivery |
| `PUBLIC_BASE_URL` | Public origin used in invitations and RSVP links | Public links |
| `VOICE_LIVE` | Retained compatibility setting | Optional |

Leave unused values blank. Keep `backend/.env` private and never put provider keys in Vite variables or frontend files.

## Chat, voice, and safety

The chat quick actions and voice transcripts use the same `POST /api/voice/command` function tools and session. Required event details are event type, future date, guest count, budget, and city. Missing details are asked together, with no more than two clarification turns. Defaults are 6–9 PM, a 15 km venue search, and vegetarian-friendly food.

The dashboard uses saved event and RSVP state rather than placeholder metrics. Invitation previews render only in a sandboxed iframe. Sending invitations and approving venue outreach require an explicit on-screen confirmation code. In demo mode, venues are labelled as sample results and no email or WhatsApp messages are sent.

**Privacy:** `userContacts` are matched locally against discovered venues and are never forwarded to Gemini; phone numbers and emails are omitted from server console logs and client error messages.

## Backend API (PowerShell examples)

Sample scenario: `"Birthday party for 12, outdoor, casual, Saturday 5-9 PM, Cuttack/Bhubaneswar, budget 15000 INR, veg menu, max 30 km"`.

### 1. Create event intake (`POST /api/events`)

```powershell
$eventBody = @{
  eventType = "Birthday party"
  date = "2027-01-16"
  startTime = "17:00"
  endTime = "21:00"
  guestCount = 12
  theme = "outdoor"
  vibe = "casual"
  menu = @("Vegetarian")
  budget = @{ amount = 15000; currency = "INR" }
  location = @{ city = "Cuttack, Bhubaneswar"; maxDistanceKm = 30 }
  contactPreferences = @{ allowEmail = $true; allowWhatsApp = $true }
} | ConvertTo-Json -Depth 4

$created = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events" -ContentType "application/json" -Body $eventBody
$eventId = $created.eventId
```

### 2. Discover & budget-gate venues (`POST /api/events/:id/venues`)

```powershell
$venues = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/venues" -ContentType "application/json" -Body "{}"
$venueId = $venues.recommended[0].venueId
```

### 3. Draft venue outreach (`POST /api/events/:id/venues/:venueId/outreach`)

```powershell
$outreach = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/venues/$venueId/outreach" -ContentType "application/json" -Body "{}"
$outreachId = $outreach.outreachId
```

### 4. Approve & send enquiry (`POST /api/outreach/:id/approve`)

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/outreach/$outreachId/approve" -ContentType "application/json" -Body '{"approved":true}'
```

### 5. Run full plan flow with chosen venue (`POST /api/plan-party`)

```powershell
$planBody = @{
  eventId = $eventId
  venueId = $venueId
  goal = "Birthday party for 12, outdoor, casual, Saturday 5-9 PM, Cuttack/Bhubaneswar, budget 15000 INR, veg menu, max 30 km"
} | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/plan-party" -ContentType "application/json" -Body $planBody
```

### 6. Manage guest list (`POST/GET/PATCH/DELETE /api/events/:id/guests`)

Sample: 12 guests, Saturday 5-9 PM, garden party theme, veg menu.

```powershell
$guests = @(
  @{ name = "Asha"; email = "asha@example.com"; phone = "9876543210"; group = "Friends"; dietary = "Vegetarian"; plusOnes = 1 },
  @{ name = "Rohan"; phone = "+919811122233"; group = "Family"; dietary = "Vegetarian"; plusOnes = 0 }
) | ConvertTo-Json

$added = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/guests" -ContentType "application/json" -Body $guests
$guestId = $added.added[0].id
Invoke-RestMethod -Method Get -Uri "http://localhost:3001/api/events/$eventId/guests"
Invoke-RestMethod -Method Patch -Uri "http://localhost:3001/api/events/$eventId/guests/$guestId" -ContentType "application/json" -Body '{"dietary":"Vegan"}'
```

### 7. Design, regenerate, approve, preview & send invitations

```powershell
# Select venue and design invitation JSON tokens
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/venues/$venueId/select"
$design = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/invitation" -ContentType "application/json" -Body (@{
  venueId = $venueId; hostName = "Priya"; dressNote = "Garden casual, 5-9 PM Saturday"
} | ConvertTo-Json)

# Regenerate with feedback if desired
$regen = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/invitation/regenerate" -ContentType "application/json" -Body '{"feedback":"more elegant, garden greens"}'
$designId = $regen.designId

# Explicit approval + preview (issues 10-minute confirmationCode)
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/invitations/approve" -ContentType "application/json" -Body (@{ designId = $designId; approved = $true } | ConvertTo-Json)
$preview = Invoke-RestMethod -Method Get -Uri "http://localhost:3001/api/events/$eventId/invitations/preview"

# Send (runs as dryRun drafts when BREVO_API_KEY is missing)
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/events/$eventId/invitations/send" -ContentType "application/json" -Body (@{
  designId = $designId; confirm = $true; confirmationCode = $preview.confirmationCode; channels = @("email", "whatsapp")
} | ConvertTo-Json)
```

### 8. RSVPs (`GET/POST /api/rsvp/:token`, `GET /api/events/:id/rsvps`)

```powershell
Invoke-RestMethod -Method Get -Uri "http://localhost:3001/api/events/$eventId/rsvps"
# Guest submits via their personal token from the invite link:
# Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/rsvp/<token>" -ContentType "application/json" -Body '{"response":"yes","plusOnes":1,"dietary":"Vegetarian"}'
```

### 9. Real-time voice commands (`POST /api/voice/session`, `POST /api/voice/command`)

```powershell
$voice = Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/voice/session" -ContentType "application/json" -Body "{}"
Invoke-RestMethod -Method Post -Uri "http://localhost:3001/api/voice/command" -ContentType "application/json" -Body (@{
  sessionId = $voice.sessionId
  transcript = "Birthday for 12 guests, garden party theme, Saturday 5-9 PM in Bhubaneswar, budget 15000 INR, veg menu"
} | ConvertTo-Json)
```

## Frontend Voice & SSE Fetch Contract

Browser voice runs with Web Speech API (`SpeechRecognition` -> `POST /api/voice/command` SSE stream -> `window.speechSynthesis.speak(spokenText)`). No audio bytes are stored or sent to the backend.

```js
// Fetch-compatible SSE POST reader (EventSource only supports GET)
export async function streamVoiceCommand(payload, onProgress) {
  const res = await fetch('/api/voice/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.headers.get('content-type')?.includes('text/event-stream')) return res.json();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let finalResult = null;
  while (true) {
    const { value, done } = await reader.read();
    buf += decoder.decode(value || new Uint8Array(), { stream: !done });
    const chunks = buf.split(/\r?\n\r?\n/);
    buf = chunks.pop() || '';
    for (const chunk of chunks) {
      const ev = chunk.match(/^event:\s*(.+)$/m)?.[1];
      const data = chunk.match(/^data:\s*(.+)$/m)?.[1];
      if (!ev || !data) continue;
      const parsed = JSON.parse(data);
      if (ev === 'progress') onProgress?.(parsed);
      if (ev === 'complete') finalResult = parsed.result;
      if (ev === 'error') throw new Error(parsed.error || 'Voice command failed');
    }
    if (done) break;
  }
  return finalResult;
}

// useVoice hook outline with permission/unsupported browser fallback to typed input
export function useVoice(runCommand) {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supported = Boolean(SpeechRec); // if false, focus/use typed input composer
  // On mic error ('not-allowed' / 'service-not-allowed'), surface friendly notice and keep typed composer active.
  // After runCommand() returns { spokenText, needsConfirmation, confirmationCode }:
  // 1) Render confirmationCode banner when needsConfirmation === true (require second command with code).
  // 2) Cancel any active window.speechSynthesis utterance before speaking result.spokenText (< 25-40 words, no markdown).
  return { supported, runCommand };
}
```
