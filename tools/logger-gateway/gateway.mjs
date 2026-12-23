#!/usr/bin/env node
// Forwards the data logger's JSON snapshots (one per line on stdin) to the MoTech platform.
//
//   cat /dev/ttyUSB0 | LOGGER_API_URL=https://example.com/api LOGGER_KEY=DL-0001.xxxx node gateway.mjs
//
// - Lines that are not a JSON object are ignored (the logger's console also prints prompts and acknowledgements).
// - Samples are sent in batches of up to 20 every few seconds. If the API is unreachable or answers 5xx/429,
//   samples are kept (up to MAX_QUEUE, oldest dropped first) and re-sent in order: the server files them by the
//   logger's own timestamp and ignores duplicates, so back-filling after an outage is safe.
// - A 401 or 422 means the key or the data is wrong; retrying cannot fix it, so the batch is dropped and logged.
// - The key is read from the environment only. Never put it on the command line or in source control.
import { createInterface } from 'node:readline';

const API = (process.env.LOGGER_API_URL ?? '').replace(/\/+$/, '');
const KEY = process.env.LOGGER_KEY ?? '';
const MAX_BATCH = 20;
const MAX_QUEUE = Number(process.env.MAX_QUEUE ?? 5000);
const FLUSH_MS = Number(process.env.FLUSH_MS ?? 5000);

/** Parses one console line into a snapshot, or null. */
export function parseLine(line) {
  const start = line.indexOf('{');
  if (start < 0) return null;
  try {
    const v = JSON.parse(line.slice(start));
    return v && typeof v === 'object' && !Array.isArray(v) && 'ts' in v && 'v' in v ? v : null;
  } catch {
    return null;
  }
}

const queue = [];
let sending = false;

async function flush() {
  if (sending || queue.length === 0) return;
  sending = true;
  try {
    while (queue.length > 0) {
      const batch = queue.slice(0, MAX_BATCH);
      let res;
      try {
        res = await fetch(`${API}/loggers/ingest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
          body: JSON.stringify(batch),
          signal: AbortSignal.timeout(15000)
        });
      } catch (err) {
        console.error(`[gateway] offline (${err.message}); holding ${queue.length} sample(s)`);
        return;
      }
      if (res.ok) {
        queue.splice(0, batch.length);
      } else if (res.status === 429 || res.status >= 500) {
        console.error(`[gateway] server said ${res.status}; holding ${queue.length} sample(s)`);
        return;
      } else {
        console.error(`[gateway] dropped ${batch.length} sample(s): ${res.status} ${(await res.text()).slice(0, 200)}`);
        queue.splice(0, batch.length);
      }
    }
  } finally {
    sending = false;
  }
}

function enqueue(sample) {
  queue.push(sample);
  if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!API || !/^DL-\d{4,}\.[A-Za-z0-9_-]{20,}$/.test(KEY)) {
    console.error('Set LOGGER_API_URL (e.g. https://host/api) and LOGGER_KEY (DL-0001.<secret>).');
    process.exit(2);
  }
  const timer = setInterval(flush, FLUSH_MS);
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const s = parseLine(line);
    if (s) enqueue(s);
  });
  rl.on('close', async () => {
    clearInterval(timer);
    await flush();
    if (queue.length) console.error(`[gateway] exiting with ${queue.length} unsent sample(s)`);
  });
}
