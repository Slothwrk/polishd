#!/usr/bin/env node
/**
 * Staging load test for Polishd Hub `/v1/ingest`.
 * Generates 200-event batches and measures p50/p95 latency and status counts.
 *
 * Usage:
 *   HUB_URL=https://ingest-staging.polishd.example.com HUB_KEY=plh_... node hub/scripts/load-test.mjs
 */
const hubUrl = process.env.HUB_URL?.replace(/\/+$/, "");
const hubKey = process.env.HUB_KEY;
const totalBatches = Number(process.env.BATCHES ?? 40);
const eventsPerBatch = Number(process.env.EVENTS_PER_BATCH ?? 200);
const concurrency = Number(process.env.CONCURRENCY ?? 5);

if (!hubUrl || !hubKey) {
  console.error("Set HUB_URL and HUB_KEY before running load-test.mjs");
  process.exit(1);
}

const latencies = [];
const statuses = {};

function makeBatch(idx) {
  const now = Date.now();
  const events = [];
  for (let i = 0; i < eventsPerBatch; i++) {
    events.push({
      type: i % 5 === 0 ? "page_view" : "click",
      ts: now - i,
      path: `/page-${i % 10}`,
    });
  }
  return {
    v: 1,
    batch_id: `load_${now}_${idx}_${Math.random().toString(36).slice(2, 8)}`,
    session_id: `load_sess_${idx % 20}`,
    sent_at: now,
    events,
  };
}

let nextIdx = 0;
async function worker() {
  while (true) {
    const idx = nextIdx++;
    if (idx >= totalBatches) return;
    const start = performance.now();
    const res = await fetch(`${hubUrl}/v1/ingest`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${hubKey}`,
        "x-polishd-protocol": "1",
        "content-type": "application/json",
      },
      body: JSON.stringify(makeBatch(idx)),
    });
    latencies.push(performance.now() - start);
    statuses[res.status] = (statuses[res.status] ?? 0) + 1;
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
latencies.sort((a, b) => a - b);
const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
console.log(
  JSON.stringify(
    {
      totalBatches,
      eventsPerBatch,
      statuses,
      p50Ms: Number(p50.toFixed(1)),
      p95Ms: Number(p95.toFixed(1)),
    },
    null,
    2,
  ),
);
