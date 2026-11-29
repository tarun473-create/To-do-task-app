# Ba Ba Black Sheep Clinic: appointment desk + AI voice receptionist

A small, dependency-free web app for a clinic reception desk, ready to plug into an **ElevenLabs Conversational AI** voice agent.

- **Receptionist dashboard:** the day's schedule, a quick booking form with a free-slot picker, check in / done / no-show / cancel / reschedule, search by name, phone or booking number, and a call log.
- **Voice agent tools:** HTTP endpoints the ElevenLabs agent calls to check free times, book, find, cancel and reschedule appointments, and leave notes for staff. Bookings made by the AI show up on the dashboard within 5 seconds, tagged **AI call**.
- **Post-call webhook:** ElevenLabs sends each call's summary and transcript, which appear in the call log.

Needs only Node.js 18 or newer. Data is saved in `data/db.json`.

## Run it

```bash
cd clinic
cp .env.example .env   # then edit .env
npm start              # http://localhost:3000
```

`npm test` runs a quick end-to-end check of the API.

### Settings (`.env`)

| Setting | What it does |
|---|---|
| `PORT` | Port to listen on (default 3000) |
| `CLINIC_TZ` | Clinic time zone, default `Asia/Kolkata` |
| `ADMIN_PASSWORD` | Password for the dashboard (user name `reception`). Leave empty for no login. |
| `AGENT_API_KEY` | Secret the voice agent must send in the `X-Api-Key` header. **Set this before going live.** |
| `ELEVENLABS_AGENT_ID` | Shows a "talk to the receptionist" test widget on the **Voice agent** tab |
| `ELEVENLABS_WEBHOOK_SECRET` | Verifies the post-call webhook signature |

Clinic name, address, opening hours (Mon–Fri 9–1 and 2–6, Sat 9–1), slot length (30 min) and the doctors are at the top of `server.js` in `CLINIC` and `DEFAULT_DOCTORS`. Doctors are copied into `data/db.json` on first run, so edit them there afterwards.

## Put it online

ElevenLabs calls your tools over the internet, so the app needs a public **https** address.

- **For testing:** run the app, then expose it with a tunnel, e.g. `ngrok http 3000` or `cloudflared tunnel --url http://localhost:3000`, and use the https URL it prints.
- **To keep it running:** deploy the `clinic` folder to any Node host (Render, Railway, Fly.io, a VPS). Start command `npm start`. Use a persistent disk for `data/`, otherwise bookings are lost on redeploy.

### Deploy on Render (recommended)

The repository includes a Render Blueprint (`render.yaml` at the repository root).

1. Sign in at [render.com](https://render.com) and connect your GitHub account.
2. Click **New → Blueprint**, pick this repository, and click **Apply**. Or open https://render.com/deploy?repo=https://github.com/tarun473-create/To-do-task-app
3. When asked, enter `ADMIN_PASSWORD` (the dashboard login). You can leave `ELEVENLABS_AGENT_ID` and `ELEVENLABS_WEBHOOK_SECRET` empty for now.
4. Wait for the deploy to finish. Your address will look like `https://babablacksheep-clinic.onrender.com`. Open it and log in with user `reception` and your password.
5. In Render, open the service → **Environment** and copy the generated `AGENT_API_KEY`. That's the `X-Api-Key` value for every ElevenLabs tool.
6. The dashboard's **Voice agent** tab now shows the exact tool URLs to paste into ElevenLabs.

The Blueprint uses Render's **Starter** plan (about US$7/month) with a 1 GB disk. That keeps the app always on and the bookings safe. On the free plan the app sleeps after 15 minutes idle (the first call then waits up to a minute for it to wake, and the voice agent may time out), and bookings are wiped on every restart. To try it on the free plan anyway, change `plan: starter` to `plan: free` in `render.yaml` and delete the `disk:` block and the `DB_FILE` line.

Pushing to `main` redeploys automatically.

## Connect the ElevenLabs voice agent

1. In ElevenLabs, go to **Conversational AI → Agents → Create agent** (blank template).
2. **First message and system prompt:** copy them from [`elevenlabs/agent-prompt.md`](elevenlabs/agent-prompt.md). Choose a voice and set the language.
3. **Tools:** under **Tools → Add tool → Webhook**, add the 7 tools in [`elevenlabs/tools.json`](elevenlabs/tools.json). For each one, copy the name, description, method and URL (replace `https://YOUR-PUBLIC-URL` with your address), add header `X-Api-Key` = your `AGENT_API_KEY`, and add the body parameters as listed. The dashboard's **Voice agent** tab shows the exact URLs for your server.
4. **Call summaries in the call log (optional):** add a **post-call webhook** pointing to `https://YOUR-PUBLIC-URL/api/elevenlabs/post-call`, and put its secret in `ELEVENLABS_WEBHOOK_SECRET`. To get the caller's name in the log, add a **data collection** item named `patient_name` under the agent's **Analysis** settings.
5. **Phone number:** under **Phone numbers**, import a Twilio (or SIP) number and assign it to the agent. Calls to that number are now answered by the AI receptionist.
6. Test it with the widget on the **Voice agent** tab (set `ELEVENLABS_AGENT_ID`), or by calling the number, and watch the booking appear on the schedule.

## Tool API reference

All tools accept a JSON body (POST) or query string (GET), and return `{ ok, message, ... }` with HTTP 200, so the agent can always read `message` aloud. Dates are `YYYY-MM-DD` (also accepts `today`, `tomorrow`, weekday names, `31/12/2026`); times like `10:30 AM`, `3 pm` or `15:00`. Doctors can be named by name or specialty ("Mehta", "dentist", "child specialist"); leave empty for the first available doctor.

| Endpoint | Body | Returns |
|---|---|---|
| `GET /api/agent/clinic-info` | – | today's date, hours, doctors |
| `POST /api/agent/check-availability` | `date`, `doctor?` | free times per doctor |
| `POST /api/agent/book` | `patient_name`, `phone`, `date`, `time`, `doctor?`, `age?`, `reason?` | the booking (or alternatives if taken) |
| `POST /api/agent/find` | `phone` | upcoming bookings |
| `POST /api/agent/cancel` | `phone`, `appointment_id?`, `reason?` | cancelled booking |
| `POST /api/agent/reschedule` | `phone`, `new_date`, `new_time`, `appointment_id?`, `doctor?` | moved booking |
| `POST /api/agent/log-call` | `summary`, `caller_name?`, `phone?`, `outcome?` | note id |

Double bookings, past times, lunch breaks and closed days are all refused with a spoken explanation and alternative times.
