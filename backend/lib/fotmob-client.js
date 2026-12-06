// The one place that talks to fotmob.com. Every FotMob job goes through fetchFotmobPage, so they
// share one rate limit and one circuit breaker.
//
// FotMob's JSON API (/api/data/...) needs a signed header since late Oct 2026 and answers 401;
// the public HTML pages still embed their data as __NEXT_DATA__, so that is what we read.

import { wait } from "./backend-helper.js";

const FOTMOB_ORIGIN = "https://www.fotmob.com";
const FOTMOB_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml",
};
const CALL_GAP_MS = 3000;
const REQUEST_TIMEOUT_MS = 20000;
// After a block (401/403/429, or repeated timeouts) every job stops and FotMob is left alone this long.
const BLOCK_PAUSE_MS = 12 * 60 * 60 * 1000;
const MAX_TIMEOUTS_IN_A_ROW = 3;

export class FotmobBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = "FotmobBlockedError";
    this.blocked = true;
  }
}

const state = {
  lastCallAt: 0,
  blockedUntil: 0,
  blockReason: null,
  timeoutsInARow: 0,
  fetchImpl: (...args) => fetch(...args),
  gapMs: CALL_GAP_MS,
};

export function getFotmobBlockState() {
  if (state.blockedUntil > Date.now()) {
    return { blocked: true, until: new Date(state.blockedUntil).toISOString(), reason: state.blockReason };
  }
  return { blocked: false };
}

function trip(reason) {
  state.blockedUntil = Date.now() + BLOCK_PAUSE_MS;
  state.blockReason = reason;
  console.warn(`[fotmob] Blocked (${reason}); pausing FotMob requests until ${new Date(state.blockedUntil).toISOString()}.`);
  return new FotmobBlockedError(`FotMob blocked: ${reason}`);
}

function isTimeout(error) {
  return error?.name === "TimeoutError" || error?.name === "AbortError";
}

async function fetchFotmobText(path) {
  if (state.blockedUntil > Date.now()) {
    throw new FotmobBlockedError(`FotMob blocked: ${state.blockReason}`);
  }

  const gapMs = state.gapMs - (Date.now() - state.lastCallAt);
  if (state.lastCallAt > 0 && gapMs > 0) {
    await wait(gapMs);
  }
  state.lastCallAt = Date.now();

  const url = path.startsWith("http") ? path : `${FOTMOB_ORIGIN}${path}`;
  let response;
  try {
    response = await state.fetchImpl(url, {
      headers: FOTMOB_HEADERS,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (isTimeout(error)) {
      state.timeoutsInARow += 1;
      if (state.timeoutsInARow >= MAX_TIMEOUTS_IN_A_ROW) {
        throw trip(`${state.timeoutsInARow} timeouts in a row`);
      }
    }
    throw error;
  }
  state.timeoutsInARow = 0;

  if ([401, 403, 429].includes(response.status)) {
    throw trip(`HTTP ${response.status} for ${path}`);
  }
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`FotMob ${response.status} for ${path}`);
  }
  return response.text();
}

// pageProps of a Next.js page, or null when the page has no __NEXT_DATA__.
export function parseNextData(html) {
  const match = String(html || "").match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) {
    return null;
  }
  try {
    return JSON.parse(match[1])?.props?.pageProps ?? null;
  } catch {
    return null;
  }
}

// Fetches a fotmob.com page ("/leagues/47/overview", "/match/123", "/teams/8650/transfers") and
// returns its pageProps; null on 404. Throws FotmobBlockedError when FotMob refuses us.
export async function fetchFotmobPage(path) {
  const html = await fetchFotmobText(path);
  if (html === null) {
    return null;
  }
  const pageProps = parseNextData(html);
  if (!pageProps) {
    throw new Error(`FotMob page ${path} has no page data`);
  }
  return pageProps;
}

// Test hooks: swap the network call and the call gap, reset the breaker.
export function setFotmobClientForTests({ fetchImpl, gapMs } = {}) {
  if (fetchImpl) state.fetchImpl = fetchImpl;
  if (gapMs !== undefined) state.gapMs = gapMs;
  state.lastCallAt = 0;
  state.blockedUntil = 0;
  state.blockReason = null;
  state.timeoutsInARow = 0;
}
