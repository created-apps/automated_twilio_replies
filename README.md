# twilio_automated_message

Replies `Our working hours are from 10 AM to 6 PM.` to Twilio messages that
arrive outside business hours. Hours are evaluated **strictly in IST
(Asia/Kolkata, UTC+05:30)** no matter what timezone the server runs in — the
conversion is done by fixed offset arithmetic in `businessHours.js`, and India
has no DST, so there is nothing to drift.

Default hours: **10:00–18:00 IST, Monday–Friday** (18:00 itself is closed).
Change `DEFAULTS` in `businessHours.js` to adjust, including `workingDays`
if weekends should count.

## Setup

```
cd /Users/sr/twilio_automated_message
npm install
cp .env.example .env   # then fill in your credentials
```

`.env` is loaded automatically by `loadEnv.js` (zero dependencies, no dotenv).
Variables already in your shell environment take precedence over the file, so
`LIVE=1 SEND=1 node test.js` and Railway's injected variables still win.

## SMS vs WhatsApp

WhatsApp message addresses are `whatsapp:+919876543210`, not `+919876543210`,
and Twilio's `To`/`From` list filters match the **full** address — so a bare
number silently returns zero results on a WhatsApp number. Set

```
CHANNEL=whatsapp
```

in `.env` and the prefix is added to `TWILIO_NUMBER` and to the test number for
you. Leave `CHANNEL=sms` (the default) for a plain SMS number. Numbers that
already carry a prefix are passed through untouched, so you can also write
`TWILIO_NUMBER=whatsapp:+91...` yourself.

## Run

**Webhook mode** (recommended — instant replies, no polling):

```
npm run webhook
```

Expose it (e.g. `ngrok http 3000`) and point your Twilio number's
"A message comes in" webhook at it with `POST`. It returns TwiML with the away
message after hours, and empty TwiML during business hours so nothing is sent.

**Poll mode** (no public URL needed — fetches recent inbound messages via the
REST API and replies to the after-hours ones):

```
npm start                              # one pass over the last 15 minutes
POLL_INTERVAL_SECONDS=300 npm start    # keep polling every 5 minutes
DRY_RUN=1 npm start                    # log what it would send, send nothing
```

Poll mode records who it has answered in `.replied-state.json`, so each sender
gets at most one away message per IST day.

## Test

```
npm test
```

`test.js` pins "now" to a fixed business-hours instant (Mon 2026-12-07 11:30
IST) and restricts the lookup to a single number (`TEST_FROM_NUMBER`, default
`+919876543210`). It also runs a second pass with **inverted** business hours —
10:00–18:00 Mon–Fri IST counts as *closed* and everything else as *open* — so
the after-hours reply can be exercised right now instead of waiting for the
evening. The fixed time, the single-number filter and the inversion all live
only in the test script: `index.js` takes an optional `isOpen` predicate and
otherwise behaves normally.

It runs against a fake Twilio client, so no credentials are needed, and it
forces `DRY_RUN=1` so nothing is sent.

Read-only pass against the real API for that one number, inverted hours, real
clock — logs what it *would* reply to, sends nothing:

```
LIVE=1 TEST_FROM_NUMBER=+919876543210 node test.js
```

Actually deliver the away reply to that number (costs money, really sends):

```
LIVE=1 SEND=1 TEST_FROM_NUMBER=+919876543210 node test.js
```

The test uses a throwaway dedupe file in the system temp dir, so it never reads
or writes the project's `.replied-state.json` — a leftover "already replied
today" entry from a previous run can't silently suppress the reply under test,
and a test run can't suppress a real one.

Production runs do use `.replied-state.json`; delete it to let a sender be
replied to again on the same IST day.

## Two ways to run it

**Webhook (default, recommended).** The process stays up and Twilio pushes each
message to it as it arrives, so the reply is immediate. This is what
`railway.toml` deploys. Needs a public URL.

**Hourly cron.** The VM boots, makes one pass over the last hour and shuts down.
Cheap and needs no URL, but nothing is listening between runs: a message at
18:05 waits until the top of the next hour for its reply, and a run that fails
loses that hour. Use it only if an always-on service isn't worth it to you.

## Hourly cron

Poll mode is reactive — one pass answers whatever arrived in the last
`LOOKBACK_MINUTES`. Run it hourly with `LOOKBACK_MINUTES=60` and each run covers
exactly the hour since the last one: no gap, no overlap.

`POLL_INTERVAL_SECONDS` must be `0` under cron. A non-zero value makes the
process poll forever, which never exits — cron would stack up a new copy every
hour.

**Locally**, via `run-cron.sh` (it `cd`s into the project and calls node by
absolute path, because cron has a bare `PATH` and does not read your shell
profile):

```
crontab -e
```

then add:

```
0 * * * * /Users/sr/twilio_automated_message/run-cron.sh
```

Output appends to `cron.log`. The wrapper retries once after 30s, since the
Twilio SDK times out at 30s and a lost run would leave that hour unanswered.
On macOS, give `/usr/sbin/cron` Full Disk Access under System Settings >
Privacy & Security or the job dies silently. Override the node path with
`NODE_BIN=/path/to/node` if Homebrew isn't at `/opt/homebrew`.

**On Railway**, `railway.toml` already declares the schedule — see below.

Replies are deduped per sender per IST day via `.replied-state.json`, so a
sender who messages at 9pm and again at 11pm gets one away message, not two.
That file is local: on Railway each cron run starts with a fresh container and
an empty state file, so the dedupe there relies on the windows not overlapping
— another reason to keep `LOOKBACK_MINUTES` equal to the interval.

## Deploy to Railway

`railway.toml` runs the **webhook server** as an always-on service, so the
process stays listening and replies land instantly.

`GET /health` returns `{status, ist, open}` and is wired up as
`healthcheckPath`, so Railway restarts the service if it stops answering
instead of leaving a dead listener in place.

```
railway up
```

Then set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_NUMBER` and
`CHANNEL` as service variables in the Railway dashboard (the credentials are
secrets — don't put them in `railway.toml`). `PORT` is injected by Railway.

Generate a public domain for the service, then set that URL as the "when a
message comes in" webhook, method `POST`, on your WhatsApp sender or Messaging
Service in the Twilio console. Messages only reach the app once that is set —
deploying alone does nothing.

To switch back to the hourly cron: `startCommand = "node index.js poll"`,
`cronSchedule = "0 * * * *"`, `restartPolicyType = "NEVER"`, and drop the
healthcheck.

## Files

- `businessHours.js` — IST conversion and the open/closed decision
- `index.js` — poller and webhook server
- `test.js` — tests (fixed business-hours time, single number)
- `loadEnv.js` — reads `.env` into `process.env`
- `run-cron.sh` — hourly single-pass wrapper for local crontab
- `railway.toml` — Railway hourly cron config
