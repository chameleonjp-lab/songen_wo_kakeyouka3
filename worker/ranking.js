export const RANKING_PREFIX = 'ranking:';
export const RANKING_HELD_PREFIX = 'ranking-held:';
const batchWriter = 'submit_songen3_online_starts_batch_v1';
const batchRetryKey = 'ranking-batch-retry';
const legacyStartHoldKey = 'ranking-legacy-start-not-before';
const batchScanKey = 'ranking-batch-scan';
const legacyScanKey = 'ranking-legacy-scan';
const batchMaxBackoff = 900_000;
const batchPeriod = 60_000;
const heldKey = key => RANKING_HELD_PREFIX + key.slice(RANKING_PREFIX.length);
export const rankingsPublic = env => env.RANKINGS_PUBLIC === 'true';

export function queueRankingEvent(event) {
  const order = event.kind === 'start' ? 0 : 1;
  return [`${RANKING_PREFIX}${event.matchId}:${order}:${event.seat}`, event];
}

function isServerKey(key) {
  if (typeof key !== 'string') return false;
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3) return false;
  try {
    const payload = atob(parts[1].replaceAll('-', '+').replaceAll('_', '/'));
    return JSON.parse(payload).role === 'service_role';
  } catch {
    return false;
  }
}

function connection(env) {
  if (!rankingsPublic(env) || !env.RANKING_SUPABASE_URL) return null;
  let url;
  try {
    url = new URL(env.RANKING_SUPABASE_URL);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    return null;
  }
  if (typeof env.RANKING_PUBLISHABLE_KEY === 'string' && env.RANKING_PUBLISHABLE_KEY.startsWith('sb_publishable_') &&
      /^[0-9a-f]{64}$/.test(env.RANKING_INGEST_KEY ?? '')) {
    return {
      url, writer: 'submit_songen3_online_event',
      headers: { 'Content-Type': 'application/json', apikey: env.RANKING_PUBLISHABLE_KEY },
      writerHeaders: { 'X-Songen3-Ranking-Key': env.RANKING_INGEST_KEY },
    };
  }
  if (!isServerKey(env.RANKING_API_KEY)) return null;
  const headers = { 'Content-Type': 'application/json', apikey: env.RANKING_API_KEY };
  if (!env.RANKING_API_KEY.startsWith('sb_')) headers.Authorization = `Bearer ${env.RANKING_API_KEY}`;
  return { url, headers, writer: 'record_songen3_online_event' };
}

export const rankingConfigured = env => Boolean(connection(env));

async function rpc(config, functionName, body, sender) {
  const response = await sender(new URL(`/rest/v1/rpc/${functionName}`, config.url), {
    method: 'POST',
    headers: (functionName === config.writer || functionName === batchWriter) ? { ...config.headers, ...config.writerHeaders } : config.headers,
    signal: AbortSignal.timeout(3500),
    // Workers support manual redirects. Only accept success from the configured host.
    redirect: 'manual',
    body: JSON.stringify(body),
  });
  return response;
}

export async function rankingReady(env, sender = fetch) {
  const config = connection(env);
  if (!config) return false;
  try {
    if (config.writerHeaders) {
      const authorized = await rpc(config, config.writer, { p_event: null }, sender);
      if (!authorized.ok || await authorized.json() !== true) return false;
    }
    const response = await rpc(config, 'songen3_online_stats_v1', {}, sender);
    if (!response.ok) return false;
    const [row] = await response.json();
    return Number.isSafeInteger(row?.total_play_count) && row.total_play_count >= 0 &&
      Number.isSafeInteger(row.player_count) && row.player_count >= 0;
  } catch {
    return false;
  }
}

export const batchStartsEnabled = env => env.RANKING_START_BATCH === 'true' &&
  Boolean(connection(env)?.writerHeaders);

function responseRetryAfter(response, now) {
  const header = [429, 503].includes(response.status) ? response.headers?.get('retry-after')?.trim() ?? '' : '';
  const requested = /^\d+$/.test(header) ? Number(header) * 1000 : header ? Date.parse(header) - now : 0;
  return Number.isFinite(requested) ? Math.min(3_600_000, Math.max(0, requested)) : 0;
}

async function flushStartBatch(storage, config, starts, sender, now, clock, existing) {
  const retry = async ({ advanced = false, retryAfter = 0, receivedAt = now } = {}) => {
    const attempts = advanced ? 0 : (existing?.attempts ?? 0) + 1;
    const delay = Math.min(batchMaxBackoff, batchPeriod * 2 ** Math.max(0, Math.min(attempts - 1, 4)));
    const sample = Math.random();
    const local = Math.ceil(delay * (1 + 0.25 * sample));
    // Spread room alarms after the server floor; never retry below it or above the cap.
    const spread = Math.min(5000, Math.max(0, 3_600_000 - retryAfter));
    const at = receivedAt + (local > retryAfter ? local : retryAfter + Math.floor(sample * spread));
    await storage.put(batchRetryKey, { attempts, at });
    return at;
  };
  let advanced = false;
  try {
    const response = await rpc(config, batchWriter, { p_events: starts.map(([, event]) => event) }, sender);
    if (!response.ok) {
      const receivedAt = clock();
      return retry({ retryAfter: responseRetryAfter(response, receivedAt), receivedAt });
    }
    const { items } = await response.json();
    const valid = new Set(['accepted', 'retry', 'rejected']);
    if (!items || Object.keys(items).length !== starts.length ||
        starts.some((_, i) => !valid.has(items[String(i + 1)]))) return retry();

    let transient = false;
    for (const [i, [key, event]] of starts.entries()) {
      switch (items[String(i + 1)]) {
        case 'accepted': await storage.delete(key); advanced = true; break;
        case 'rejected':
          // Durable copy before removing from the automatic send path.
          await storage.put(heldKey(key), event);
          await storage.delete(key);
          break;
        case 'retry': transient = true; break;
      }
    }
    if (transient) return retry({ advanced });
    if (existing) await storage.delete(batchRetryKey);
  } catch {
    return retry({ advanced });
  }
}

// Scan bounded pages in key order instead of allowing unconfirmed result
// events at the start of the queue to indefinitely hide a later play start.
async function listRankingPage(storage, scanKey) {
  const limit = 12;
  const marker = await storage.get(scanKey);
  const startAfter = typeof marker === 'string' && marker.startsWith(RANKING_PREFIX) ? marker : undefined;
  const query = { prefix: RANKING_PREFIX, limit: limit + 1 };
  let rows = await storage.list(startAfter ? { ...query, startAfter } : query);
  if (!rows.size && startAfter) rows = await storage.list(query);
  const page = [...rows].slice(0, limit);
  if (rows.size > limit) await storage.put(scanKey, page.at(-1)[0]);
  else if (marker !== undefined) await storage.delete(scanKey);
  return new Map(page);
}

export async function flushRankingEvents(storage, env, sender = fetch, now, clock = now === undefined ? Date.now : () => now) {
  now ??= clock();
  const config = connection(env);
  if (!config) return { configured: false };
  const batched = batchStartsEnabled(env);
  const items = await listRankingPage(storage, batched ? batchScanKey : legacyScanKey);
  // The same durable starts survive a transport switch. Neither mode may
  // bypass the other mode's backoff; confirmed results are independent.
  const [retry, hold] = await Promise.all([storage.get(batchRetryKey), storage.get(legacyStartHoldKey)]);
  const active = at => Number.isSafeInteger(at) && at > now;
  const deadlines = [retry?.at, hold].filter(active);
  let startRetryAt = deadlines.length ? Math.max(...deadlines) : undefined;
  if (hold !== undefined && !active(hold)) await storage.delete(legacyStartHoldKey);
  if (retry !== undefined && !batched && !active(retry?.at)) await storage.delete(batchRetryKey);
  if (batched) {
    const starts = [...items].filter(([, event]) => event.kind === 'start');
    if (starts.length && startRetryAt === undefined) {
      startRetryAt = await flushStartBatch(storage, config, starts, sender, now, clock, retry);
    }
    // Re-read once so scores are sent only for a proven start.
    for (const [key, event] of items) {
      if (event.kind === 'start') continue;
      const [start] = queueRankingEvent({ ...event, kind: 'start' });
      if (await storage.get(heldKey(start))) {
        await storage.put(heldKey(key), event);
        await storage.delete(key);
      } else if (!(await storage.get(start))) {
        try {
          const response = await rpc(config, config.writer, { p_event: event }, sender);
          if (response.ok && await response.json() === true) await storage.delete(key);
          else if (response.status >= 500 || response.status === 429) break;
        } catch { break; }
      }
    }
    return { configured: true, startRetryAt };
  }
  // Stay within the same page budget, but an unrelated older result failing
  // its write must not prevent this page's starts from being attempted.
  const entries = [...items];
  const ordered = [...entries.filter(([, event]) => event.kind === 'start'),
    ...entries.filter(([, event]) => event.kind !== 'start')];
  for (const [key, event] of ordered) {
    // An explicit overload wait applies to starts; results whose start was
    // already accepted remain independent, even if another room round is held.
    if (event.kind === 'start' && startRetryAt !== undefined) continue;
    if (event.kind === 'result') {
      const [startKey] = queueRankingEvent({ ...event, kind: 'start' });
      if (items.has(startKey) || await storage.get(startKey)) continue;
      if ((await storage.list({ prefix: heldKey(startKey), limit: 1 })).has(heldKey(startKey))) {
        await storage.put(heldKey(key), event);
        await storage.delete(key);
        continue;
      }
    }
    try {
      const response = await rpc(config, config.writer, { p_event: event }, sender);
      if (!response.ok) {
        const receivedAt = clock();
        const retryAfter = event.kind === 'start' ? responseRetryAfter(response, receivedAt) : 0;
        if (retryAfter > 0) {
          startRetryAt = Math.ceil(receivedAt + retryAfter);
          await storage.put(legacyStartHoldKey, startRetryAt);
          continue;
        }
        if (response.status >= 500 || response.status === 429) break;
        continue;
      }
      // The scoped writer returns a boolean receipt; a successful HTTP response
      // alone does not transfer ownership of the saved start or result.
      if (config.writerHeaders) {
        let accepted = false;
        try { accepted = await response.json() === true; } catch { /* No reliable receipt. */ }
        if (!accepted) continue;
      }
      await storage.delete(key);
      items.delete(key);
    } catch {
      break;
    }
  }
  return startRetryAt === undefined ? { configured: true } : { configured: true, startRetryAt };
}
