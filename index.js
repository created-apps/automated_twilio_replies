'use strict';

/**
 * Twilio after-hours auto-responder.
 *
 * Two modes:
 *   node index.js poll      (default) -- polls the Twilio REST API for recent
 *                           inbound messages and replies to any that arrived
 *                           outside business hours (IST).
 *   node index.js webhook   -- runs an HTTP server that answers Twilio's
 *                           incoming-message webhook with TwiML: it replies
 *                           only when the message arrives outside IST
 *                           business hours, and stays silent otherwise.
 *
 * Config via environment (see .env.example):
 *   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_NUMBER
 *   CHANNEL=sms|whatsapp -- WhatsApp addresses are "whatsapp:+91...", and
 *     Twilio's To/From filters match the full address, so a bare +91... finds
 *     nothing on a WhatsApp number. Set CHANNEL=whatsapp (or write the prefix
 *     into TWILIO_NUMBER yourself) and the prefix is added for you.
 *   LOOKBACK_MINUTES (poll mode, default 15)
 *   POLL_INTERVAL_SECONDS (poll mode, 0 = run once and exit)
 *   PORT (webhook mode, default 3000)
 *   DRY_RUN=1 to log instead of sending
 */

require('./loadEnv').loadEnv(); // read .env before anything looks at process.env

const http = require('http');
const fs = require('fs');
const path = require('path');

const {
  AWAY_MESSAGE,
  isWithinBusinessHours,
  formatIst,
} = require('./businessHours');

/** Read at call time so callers can toggle it after require(). */
const isDryRun = () => process.env.DRY_RUN === '1';
const STATE_FILE = path.join(__dirname, '.replied-state.json');

// ------------------------------------------------------------ channel handling

/** Prefixes Twilio uses for non-SMS channels. */
const CHANNEL_PREFIX_RE = /^(whatsapp|messenger|sms):/i;

/**
 * Normalize a number to a full Twilio channel address.
 * Already-prefixed values are left alone, so a single number can be given
 * either as "+919876543210" with CHANNEL=whatsapp, or as
 * "whatsapp:+919876543210" directly.
 */
function channelAddress(number, channel = process.env.CHANNEL || 'sms') {
  if (!number) return number;
  const trimmed = String(number).trim();
  if (CHANNEL_PREFIX_RE.test(trimmed)) return trimmed;
  const ch = String(channel).trim().toLowerCase();
  return ch && ch !== 'sms' ? `${ch}:${trimmed}` : trimmed;
}

/** Strip the channel prefix, for logs and comparisons. */
function bareNumber(address) {
  return String(address || '').replace(CHANNEL_PREFIX_RE, '');
}

// ---------------------------------------------------------------- Twilio client

function getClient() {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) {
    throw new Error(
      'TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN must be set. Put them in ' +
        `${path.join(__dirname, '.env')} (see .env.example) or export them.`
    );
  }
  // Required at call time so the webhook/dry-run paths work without the SDK.
  const twilio = require('twilio');
  return twilio(sid, token);
}

// ------------------------------------------- de-dupe: reply once per sender/day

function loadState(file = STATE_FILE) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function saveState(state, file = STATE_FILE) {
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
}

/** Key a reply by sender + IST calendar day, so one away message per day. */
function replyKey(from, date) {
  return `${from}|${formatIst(date).slice(0, 10)}`;
}

// ------------------------------------------------------------------- poll mode

/**
 * Fetch recent inbound messages and reply to the after-hours ones.
 * @param {object} [options]
 * @param {Date}   [options.now]          treat this instant as "now"
 * @param {number} [options.lookbackMinutes]
 * @param {string} [options.onlyFrom]     restrict to a single sender (E.164)
 * @param {object} [options.client]       injected Twilio client (for tests)
 * @param {Function} [options.send]       injected sender (for tests)
 * @param {string} [options.stateFile]    where the per-sender dedupe record
 *                   lives; tests point this at a throwaway path so they never
 *                   read or write the real .replied-state.json
 * @param {Function} [options.isOpen]     (Date) => boolean; overrides the
 *                   business-hours test. Pass the inverse to flip open/closed
 *                   -- test.js uses this so a reply can be exercised right now.
 */
async function runOnce(options = {}) {
  const now = options.now || new Date();
  const lookbackMinutes =
    options.lookbackMinutes || Number(process.env.LOOKBACK_MINUTES || 15);
  const onlyFrom = options.onlyFrom || process.env.ONLY_FROM || null;
  const client = options.client || getClient();
  const channel = options.channel || process.env.CHANNEL || 'sms';
  const twilioNumber = channelAddress(
    options.twilioNumber || process.env.TWILIO_NUMBER,
    channel
  );
  const isOpen = options.isOpen || isWithinBusinessHours;

  const since = new Date(now.getTime() - lookbackMinutes * 60 * 1000);

  const listParams = {
    dateSentAfter: since,
    limit: 200,
  };
  if (twilioNumber) listParams.to = twilioNumber;
  if (onlyFrom) listParams.from = channelAddress(onlyFrom, channel);

  const messages = await client.messages.list(listParams);

  const inbound = messages.filter((m) => m.direction === 'inbound');
  const stateFile = options.stateFile || STATE_FILE;
  const state = loadState(stateFile);
  const replies = [];

  for (const msg of inbound) {
    const received = new Date(msg.dateSent || msg.dateCreated || now);

    if (isOpen(received)) {
      console.log(
        `[skip] ${msg.from} at ${formatIst(received)} -- within business hours`
      );
      continue;
    }

    const key = replyKey(msg.from, received);
    if (state[key]) {
      console.log(`[skip] ${msg.from} -- already replied today (${state[key]})`);
      continue;
    }

    console.log(
      `[reply] ${msg.from} at ${formatIst(received)} -- outside business hours`
    );

    if (isDryRun()) {
      replies.push({ to: msg.from, body: AWAY_MESSAGE, dryRun: true });
    } else {
      const send =
        options.send ||
        ((payload) => client.messages.create(payload));
      const sent = await send({
        from: twilioNumber,
        to: msg.from,
        body: AWAY_MESSAGE,
      });
      replies.push({ to: msg.from, sid: sent && sent.sid });
    }

    state[key] = new Date().toISOString();
  }

  if (!isDryRun() && replies.length) saveState(state, stateFile);

  console.log(
    `Checked ${inbound.length} inbound message(s); sent ${replies.length} away reply(ies).`
  );
  return replies;
}

async function pollForever() {
  const intervalSeconds = Number(process.env.POLL_INTERVAL_SECONDS || 0);
  await runOnce();
  if (!intervalSeconds) return;
  console.log(`Polling again every ${intervalSeconds}s. Ctrl-C to stop.`);
  setInterval(() => {
    runOnce().catch((err) => console.error('[poll error]', err.message));
  }, intervalSeconds * 1000);
}

// ---------------------------------------------------------------- webhook mode

function twimlReply(body) {
  const escaped = String(body).replace(/[<>&'"]/g, (c) => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    "'": '&apos;',
    '"': '&quot;',
  }[c]));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response><Message>${escaped}</Message></Response>`;
}

const EMPTY_TWIML =
  '<?xml version="1.0" encoding="UTF-8"?>\n<Response></Response>';

/**
 * Decide what TwiML to return for an incoming message.
 * Pure function -- easy to unit test.
 */
function handleIncoming({ from, now = new Date(), isOpen = isWithinBusinessHours }) {
  if (!isOpen(now)) {
    console.log(`[webhook] after-hours message from ${from} at ${formatIst(now)}`);
    return twimlReply(AWAY_MESSAGE);
  }
  console.log(`[webhook] in-hours message from ${from} at ${formatIst(now)} -- no reply`);
  return EMPTY_TWIML;
}

function startWebhook(port = Number(process.env.PORT || 3000)) {
  const server = http.createServer((req, res) => {
    // GET /health so Railway's healthcheck (and any uptime ping) can tell the
    // process is alive and restart it if it isn't.
    if (req.method === 'GET') {
      const body = JSON.stringify({
        status: 'ok',
        ist: formatIst(new Date()),
        open: isWithinBusinessHours(new Date()),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(body);
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end('Method Not Allowed');
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      const params = new URLSearchParams(raw);
      const xml = handleIncoming({ from: params.get('From') || 'unknown' });
      res.writeHead(200, { 'Content-Type': 'text/xml' }).end(xml);
    });
  });
  server.listen(port, () =>
    console.log(`Twilio webhook listening on http://localhost:${port}/`)
  );
  return server;
}

// -------------------------------------------------------------------- CLI entry

if (require.main === module) {
  const mode = process.argv[2] || 'poll';
  if (mode === 'webhook') {
    startWebhook();
  } else {
    pollForever().catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
  }
}

module.exports = {
  STATE_FILE,
  channelAddress,
  bareNumber,
  runOnce,
  handleIncoming,
  startWebhook,
  twimlReply,
  EMPTY_TWIML,
  AWAY_MESSAGE,
};
