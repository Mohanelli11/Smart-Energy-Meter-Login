# Data logger integration

The Data Logger section shows what the MoTech 3-phase data logger (STM32 firmware, repository `MOTECH-DATA-LOGGER`) actually reports. Live mode shows only reported data. A separate, clearly labelled **Simulation** mode (header toggle) generates demo readings in the browser each second; it never touches the API.

```
logger (service port / modem) -> gateway -> POST /api/loggers/ingest -> API (in-memory window) -> Data Logger screen
```

## What the logger sends

One JSON object per snapshot, produced by `telemetry_format_json()` in the firmware:

```json
{"id":"MT3PL-2026-0001","fw":"0.4.0","ts":1798056717,"valid":1,
 "v":[231.2,229.8,232.5],"vll":[400.0,400.0,400.0],"i":[12.3,11.9,12.8],"p_w":[2700,2600,2800],
 "p_total_w":8100,"q_total_var":1500,"s_total_va":8240,"pf":0.983,"f_hz":50.01,
 "e_wh":12480500,"alarms":33,"health":0}
```

Units: volts RMS, amps RMS, watts, var, VA, hertz, watt-hours (cumulative counter). `alarms` and `health` are bit fields (decoded in `server/src/telemetry.ts` to the names the screen shows). `valid` is 0 when the logger itself says the measurement cannot be trusted (for example an input clipping); the screen then warns and the value is excluded from the peak.

The firmware does **not** measure THD, voltage dips or swells, so the screen does not show them.

## Set up

1. **Register the logger** in the Data Logger screen (**Add Data Logger**). The ingest key (`DL-0001.<secret>`) is shown once. The server stores only a SHA-256 digest, so a lost key is replaced with **Issue a new key**, which invalidates the old one at once. Keep it out of source control.
2. **Run a gateway** next to the logger that forwards each snapshot line. A minimal one is `tools/logger-gateway/gateway.mjs` (Node 20+). It reads lines from stdin, ignores console prompts, batches up to 20 samples, and keeps unsent samples while the API is unreachable:

   ```bash
   cat /dev/ttyUSB0 | LOGGER_API_URL=https://your-host/api LOGGER_KEY=DL-0001.xxxx node tools/logger-gateway/gateway.mjs
   ```

   A modem-based logger can post the same JSON itself (HTTPS, `Authorization: Bearer <key>`). Always use HTTPS in production.
3. Open the Data Logger screen. The logger shows **Online** while data arrives at least every 2 minutes.

## Behaviour to know

* **Time:** the logger's clock (`ts`) is used when it is within 7 days in the past and 5 minutes in the future of the server clock. Otherwise (clock unset or wrong) the sample is filed under the time the server received it and the screen says so.
* **Back-fill:** samples may arrive late and out of order; the server sorts them and ignores duplicates, so a gateway can safely re-send after an outage.
* **Hourly consumption** is derived from the logger's energy counter. An hour without readings, or where the counter goes backwards, is left empty rather than estimated. "Energy, last 24 h" sums only the hours that could be derived.
* **Retention:** readings are saved to SQLite (`telemetry.db`, next to `DATA_FILE`, so on Render on the persistent disk) and survive restarts; the live buffer (about 720 samples) and 48 h of hourly energy are reloaded at startup. Raw samples are kept `TELEMETRY_RETENTION_DAYS` (default 30), hourly energy readings longer. Set `TELEMETRY_DB_FILE` to move the file. If saving fails (disk full) live readings still work and the error is logged. Back up the disk. The Data Logger screen offers 5 min to 60 min windows at full resolution and 6 h / 24 h windows as averages of valid readings (about 240 points).
* **Not for billing:** these are monitoring readings. No accuracy class or compliance is claimed here.

## Security

Ingest requires the per-logger key (constant-time compare), accepts only a strict schema with range checks and at most 20 samples (10 kB) per request, and is rate-limited. Registration and reading are admin-only. The key authenticates the device, not the data: a stolen key can post false readings until the logger is re-registered.

## Not done yet

* Customer-facing views, history beyond 24 h on screen, and a database server for many loggers (SQLite on one disk is fine for a pilot and tens of loggers).
* The logger's modem or gateway firmware (the service-port JSON is what exists today).

## Making the live screen reachable (checklist)

The screen reads `<VITE_API_BASE_URL>/loggers`. "The data logger service is not reachable" means nothing answers at that address, usually because the API was never deployed there.

1. Deploy `server/` on Render from `render.yaml` (needs a paid plan and the persistent disk). Add the custom domain `api.motechenergyembedded.com` and its DNS CNAME. Check that `https://api.motechenergyembedded.com/api/health` answers.
2. Create the first admin in the Render shell with `npm run seed` (`ADMIN_EMAIL`, `ADMIN_PHONE`), and set `CORS_ORIGIN` to the dashboard origin.
3. In `.github/workflows/pages.yml` remove `VITE_DEMO_MODE: "true"` and redeploy the dashboard. The demo sign-in is browser-only and has no API session, so the logger endpoints refuse it.
4. Sign in as that admin, register the logger, and start `tools/logger-gateway` with the issued key.

Until then, use the **Simulation** toggle.
