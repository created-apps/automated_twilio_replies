'use strict';

/**
 * Test script.
 *
 * Pins "now" to a BUSINESS-HOURS timestamp in IST and checks messages from
 * ONE particular number only. Both the fixed time and the single-number
 * filter exist only here -- index.js stays general.
 *
 * Business hours are also INVERTED here (10:00-18:00 Mon-Fri IST counts as
 * CLOSED, everything else as OPEN), so the after-hours reply can be exercised
 * during the working day instead of waiting until the evening. The inversion
 * is injected via the `isOpen` option -- index.js itself is untouched.
 *
 * Default run uses a fake Twilio client, so no credentials are needed:
 *   node test.js
 *
 * To hit the real Twilio API for the one test number, with inverted hours and
 * "now" as the real clock (read-only -- DRY_RUN is on, nothing is sent):
 *   LIVE=1 node test.js
 *
 * To actually send the away reply to that one number (costs money, really
 * delivers), add SEND=1:
 *   LIVE=1 SEND=1 node test.js
 */

require('./loadEnv').loadEnv(); // so LIVE runs pick up .env credentials

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  runOnce,
  handleIncoming,
  channelAddress,
  EMPTY_TWIML,
  AWAY_MESSAGE,
} = require('./index');
const { isWithinBusinessHours, formatIst } = require('./businessHours');

/**
 * Inverted business hours: open becomes closed and closed becomes open.
 * Passed to runOnce()/handleIncoming() as `isOpen`, so "right now" during the
 * working day is treated as after-hours and a reply gets produced.
 */
const invertedIsOpen = (date) => !isWithinBusinessHours(date);

// --- test fixtures -----------------------------------------------------------

/**
 * Throwaway dedupe file, so the test neither reads nor writes the real
 * .replied-state.json -- otherwise a leftover "already replied today" entry
 * from an earlier run would silently suppress the reply under test.
 */
const TEST_STATE_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'twilio-test-')),
  'replied-state.json'
);

/** The one number this test looks at. */
const TEST_FROM_NUMBER = process.env.TEST_FROM_NUMBER || '+919876543210';
const TEST_TWILIO_NUMBER = process.env.TWILIO_NUMBER || '+919000000001';

/** Fixed business-hours instant: Mon 2026-12-07, 11:30 IST (= 06:00 UTC). */
const BUSINESS_HOURS_NOW = new Date('2026-12-07T06:00:00.000Z');

/** Fixed after-hours instant: Mon 2026-12-07, 21:30 IST (= 16:00 UTC). */
const AFTER_HOURS_NOW = new Date('2026-12-07T16:00:00.000Z');

function fakeClient(messages) {
  return {
    messages: {
      list: async (params) => {
        // Mirror the server-side filter so the test proves the From filter
        // is actually passed through by runOnce().
        assert.strictEqual(
          params.from,
          channelAddress(TEST_FROM_NUMBER),
          'runOnce must pass the single-number filter, channel-prefixed, to Twilio'
        );
        return messages.filter((m) => m.from === params.from);
      },
      create: async () => {
        throw new Error('create() should not be called in this test');
      },
    },
  };
}

function inboundAt(date, from = channelAddress(TEST_FROM_NUMBER)) {
  return { sid: 'SM_test', direction: 'inbound', from, dateSent: date, body: 'hi' };
}

// --- tests -------------------------------------------------------------------

async function main() {
  process.env.DRY_RUN = '1'; // never send anything from the test script
  let passed = 0;
  const check = (name, fn) => {
    fn();
    console.log(`  ok  ${name}`);
    passed += 1;
  };

  console.log(`\nBusiness-hours instant: ${formatIst(BUSINESS_HOURS_NOW)}`);
  console.log(`After-hours instant:    ${formatIst(AFTER_HOURS_NOW)}`);
  console.log(`Number under test:      ${TEST_FROM_NUMBER}`);
  console.log(`Channel:                ${process.env.CHANNEL || 'sms'}\n`);

  console.log('businessHours (IST):');
  check('11:30 IST Monday is inside business hours', () =>
    assert.strictEqual(isWithinBusinessHours(BUSINESS_HOURS_NOW), true)
  );
  check('21:30 IST Monday is outside business hours', () =>
    assert.strictEqual(isWithinBusinessHours(AFTER_HOURS_NOW), false)
  );
  check('10:00 IST sharp is open', () =>
    assert.strictEqual(
      isWithinBusinessHours(new Date('2026-12-07T04:30:00.000Z')),
      true
    )
  );
  check('18:00 IST sharp is closed', () =>
    assert.strictEqual(
      isWithinBusinessHours(new Date('2026-12-07T12:30:00.000Z')),
      false
    )
  );
  check('09:59 IST is closed', () =>
    assert.strictEqual(
      isWithinBusinessHours(new Date('2026-12-07T04:29:00.000Z')),
      false
    )
  );
  check('Sunday 11:30 IST is closed', () =>
    assert.strictEqual(
      isWithinBusinessHours(new Date('2026-12-06T06:00:00.000Z')),
      false
    )
  );

  console.log('\nwebhook replies:');
  check('after-hours webhook returns the away message', () => {
    const xml = handleIncoming({ from: TEST_FROM_NUMBER, now: AFTER_HOURS_NOW });
    assert.ok(xml.includes(AWAY_MESSAGE), xml);
  });
  check('business-hours webhook returns empty TwiML', () => {
    const xml = handleIncoming({ from: TEST_FROM_NUMBER, now: BUSINESS_HOURS_NOW });
    assert.strictEqual(xml, EMPTY_TWIML);
  });

  console.log(`\npoll at a business-hours time, ${TEST_FROM_NUMBER} only:`);
  const replies = await runOnce({
    now: BUSINESS_HOURS_NOW,
    lookbackMinutes: 60,
    onlyFrom: TEST_FROM_NUMBER,
    twilioNumber: TEST_TWILIO_NUMBER,
    stateFile: TEST_STATE_FILE,
    client: fakeClient([
      inboundAt(new Date('2026-12-07T05:30:00.000Z')), // 11:00 IST, in hours
      inboundAt(new Date('2026-12-07T05:55:00.000Z')), // 11:25 IST, in hours
      inboundAt(new Date('2026-12-07T05:40:00.000Z'), '+919111111111'), // other number
    ]),
  });
  check('no away reply during business hours', () =>
    assert.deepStrictEqual(replies, [])
  );

  console.log(`\npoll at an after-hours time, ${TEST_FROM_NUMBER} only:`);
  const afterHoursReplies = await runOnce({
    now: AFTER_HOURS_NOW,
    lookbackMinutes: 60,
    onlyFrom: TEST_FROM_NUMBER,
    twilioNumber: TEST_TWILIO_NUMBER,
    stateFile: TEST_STATE_FILE,
    client: fakeClient([
      inboundAt(new Date('2026-12-07T15:40:00.000Z')), // 21:10 IST, after hours
    ]),
  });
  check('one dry-run away reply after hours', () => {
    assert.strictEqual(afterHoursReplies.length, 1);
    assert.strictEqual(afterHoursReplies[0].to, channelAddress(TEST_FROM_NUMBER));
    assert.strictEqual(afterHoursReplies[0].body, AWAY_MESSAGE);
    assert.strictEqual(afterHoursReplies[0].dryRun, true);
  });

  const REAL_NOW = new Date();
  const reallyOpen = isWithinBusinessHours(REAL_NOW);
  console.log(
    `\ninverted hours, real clock (${formatIst(REAL_NOW)}, ` +
      `really ${reallyOpen ? 'OPEN' : 'CLOSED'}):`
  );
  check('inverted predicate flips the real-clock verdict', () =>
    assert.strictEqual(invertedIsOpen(REAL_NOW), !reallyOpen)
  );
  check('webhook replies now iff business hours are inverted', () => {
    const inverted = handleIncoming({
      from: TEST_FROM_NUMBER,
      now: REAL_NOW,
      isOpen: invertedIsOpen,
    });
    const normal = handleIncoming({ from: TEST_FROM_NUMBER, now: REAL_NOW });
    assert.notStrictEqual(inverted, normal);
    const afterHoursXml = reallyOpen ? inverted : normal;
    assert.ok(afterHoursXml.includes(AWAY_MESSAGE), afterHoursXml);
  });
  const invertedNowReplies = await runOnce({
    now: REAL_NOW,
    lookbackMinutes: 60,
    onlyFrom: TEST_FROM_NUMBER,
    twilioNumber: TEST_TWILIO_NUMBER,
    stateFile: TEST_STATE_FILE,
    isOpen: invertedIsOpen,
    client: fakeClient([inboundAt(new Date(REAL_NOW.getTime() - 60 * 1000))]),
  });
  check('inverted poll produced one reply for a just-now message', () => {
    assert.strictEqual(invertedNowReplies.length, 1);
    assert.strictEqual(invertedNowReplies[0].to, channelAddress(TEST_FROM_NUMBER));
    assert.strictEqual(invertedNowReplies[0].body, AWAY_MESSAGE);
  });

  if (process.env.LIVE === '1') {
    const send = process.env.SEND === '1';
    if (send) process.env.DRY_RUN = '0'; // opt-in: really deliver the reply
    console.log(
      `\nLIVE poll against Twilio for ${TEST_FROM_NUMBER} ` +
        `(inverted hours, ${send ? 'SENDING FOR REAL' : 'dry run'}):`
    );
    const live = await runOnce({
      now: REAL_NOW,
      lookbackMinutes: Number(process.env.LOOKBACK_MINUTES || 1440),
      onlyFrom: TEST_FROM_NUMBER,
      twilioNumber: TEST_TWILIO_NUMBER,
    stateFile: TEST_STATE_FILE,
      isOpen: invertedIsOpen,
    });
    console.log(
      `  ${send ? 'sent' : 'would have sent'} ${live.length} away reply(ies)`
    );
    process.env.DRY_RUN = '1';
  }

  console.log(`\n${passed} check(s) passed.\n`);
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err.message);
  process.exit(1);
});
