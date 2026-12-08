'use strict';

/**
 * Minimal .env loader -- no dependency, no dotenv needed.
 *
 * Reads KEY=value lines from .env next to this file and puts them in
 * process.env. Variables already present in the environment WIN, so
 * `LIVE=1 SEND=1 node test.js` and Railway's injected variables are never
 * clobbered by the file.
 *
 * Supports: # comments, blank lines, optional `export ` prefix, and values
 * wrapped in single or double quotes.
 */

const fs = require('fs');
const path = require('path');

function loadEnv(file = path.join(__dirname, '.env')) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return {}; // no .env is fine -- real env vars may already be set
  }

  const loaded = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!match) continue;

    const key = match[1];
    let value = match[2].trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      value = value.split(' #')[0].trim(); // strip trailing comment
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
      loaded[key] = value;
    }
  }
  return loaded;
}

module.exports = { loadEnv };
