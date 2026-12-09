// Admin page: the activity log, the fetch wrapper that logs every /api/ call, and
// the runAction/onClick helpers the page's buttons use.
import { showToast } from "../common-functions.js";

const ADMIN_LOG_MAX_ENTRIES = 200;
const ADMIN_LOG_MAX_JSON_CHARS = 20000;
const adminLog = document.getElementById("admin-log");

const LOG_KINDS = {
  click: { className: " is-click", badge: "BTN" },
  api: { className: " is-api", badge: "API" },
};

export function logActivity({ label, ok = true, summary = "", data, elapsedMs, kind }) {
  if (!adminLog) {
    return;
  }

  adminLog.querySelector(".admin-log-empty")?.remove();

  const kindStyle = LOG_KINDS[kind];
  const entry = document.createElement("details");
  entry.className = `admin-log-entry${ok ? kindStyle?.className ?? "" : " is-error"}`;

  const head = document.createElement("summary");
  const time = document.createElement("span");
  time.className = "admin-log-time";
  time.textContent = new Date().toLocaleTimeString();
  const badge = document.createElement("span");
  badge.className = "admin-log-badge";
  badge.textContent = ok ? kindStyle?.badge ?? "OK" : "ERR";
  const labelEl = document.createElement("span");
  labelEl.className = "admin-log-label";
  labelEl.textContent = label;
  const summaryEl = document.createElement("span");
  summaryEl.textContent = `${summary}${elapsedMs !== undefined ? ` (${(elapsedMs / 1000).toFixed(1)}s)` : ""}`;
  head.append(time, badge, labelEl, summaryEl);
  entry.append(head);

  if (data !== undefined) {
    let json;
    try {
      json = JSON.stringify(data, null, 2);
    } catch {
      json = String(data);
    }
    const pre = document.createElement("pre");
    pre.textContent = json.length > ADMIN_LOG_MAX_JSON_CHARS
      ? `${json.slice(0, ADMIN_LOG_MAX_JSON_CHARS)}\n… truncated (${json.length} chars)`
      : json;
    entry.append(pre);
  }

  adminLog.prepend(entry);
  while (adminLog.children.length > ADMIN_LOG_MAX_ENTRIES) {
    adminLog.lastElementChild.remove();
  }
}

document.getElementById("admin-log-clear")?.addEventListener("click", (event) => {
  event.preventDefault();
  adminLog.innerHTML = `<div class="admin-muted admin-log-empty">Nothing yet.</div>`;
});

// Every /api/ call on this page is logged, including ones made inside shared components.
// Callers that write their own, more specific log entry pass { [SKIP_ACTIVITY_LOG]: true }.
export const SKIP_ACTIVITY_LOG = Symbol("skipActivityLog");
const nativeFetch = window.fetch.bind(window);

function summarizeApiResponse(status, data) {
  if (Array.isArray(data)) {
    return `HTTP ${status} · ${data.length} item(s)`;
  }
  if (data && typeof data === "object") {
    if (data.message) {
      return `HTTP ${status} · ${data.message}`;
    }
    if ("savedCount" in data && "requested" in data) {
      return `HTTP ${status} · saved ${data.savedCount}/${data.requested}`;
    }
    if ("count" in data) {
      return `HTTP ${status} · count ${data.count}`;
    }
  }
  return `HTTP ${status}`;
}

window.fetch = async function (input, init = {}) {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  const path = url.replace(window.location.origin, "");
  if (!path.startsWith("/api/") || init?.[SKIP_ACTIVITY_LOG]) {
    return nativeFetch(input, init);
  }

  const method = (init?.method || "GET").toUpperCase();
  const label = `${method} ${decodeURIComponent(path).slice(0, 140)}`;
  const startedAt = performance.now();

  let response;
  try {
    response = await nativeFetch(input, init);
  } catch (error) {
    logActivity({ label, ok: false, summary: error.message, elapsedMs: performance.now() - startedAt, kind: "api" });
    throw error;
  }

  const elapsedMs = performance.now() - startedAt;
  response.clone().json()
    .then((data) => {
      logActivity({
        label,
        ok: response.ok && data?.success !== false,
        summary: summarizeApiResponse(response.status, data),
        data,
        elapsedMs,
        kind: "api",
      });
    })
    .catch(() => {
      logActivity({ label, ok: response.ok, summary: `HTTP ${response.status}`, elapsedMs, kind: "api" });
    });

  return response;
};

// Button presses are logged in the capture phase, so they appear before whatever the handler does
document.getElementById("admin-page")?.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || button.disabled || button.id === "admin-log-clear") {
    return;
  }

  const text = (button.firstChild?.textContent || button.textContent).trim() || button.title || button.id;
  const matchSuffix = button.dataset.matchId ? ` (match ${button.dataset.matchId})` : "";
  logActivity({ label: `${text}${matchSuffix}`, summary: "", kind: "click" });
}, true);

window.addEventListener("error", (event) => {
  logActivity({ label: "Script error", ok: false, summary: event.message || String(event.error) });
});

window.addEventListener("unhandledrejection", (event) => {
  logActivity({ label: "Unhandled promise rejection", ok: false, summary: event.reason?.message || String(event.reason) });
});

/**
 * Runs a JSON API call for a button: optional confirm, busy state, activity log entry and toast.
 * Returns the parsed response on success, or null on failure/cancel.
 */
export async function runAction(button, { label, url, method = "GET", body, confirmText, summarize, toastSuccess = true }) {
  if (confirmText && !window.confirm(confirmText)) {
    return null;
  }

  if (button) {
    button.disabled = true;
    button.classList.add("is-busy");
  }
  const startedAt = performance.now();

  try {
    const response = await fetch(url, body === undefined
      ? { method, [SKIP_ACTIVITY_LOG]: true }
      : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), [SKIP_ACTIVITY_LOG]: true });
    const data = await response.json().catch(() => null);
    const elapsedMs = performance.now() - startedAt;

    if (!response.ok || data?.success === false) {
      const message = data?.message || `${label} failed (HTTP ${response.status}).`;
      logActivity({ label, ok: false, summary: message, data, elapsedMs });
      showToast(message, "error");
      return null;
    }

    let summary = "Done.";
    try {
      summary = summarize ? summarize(data) : summary;
    } catch (error) {
      console.warn(`${label}: could not summarize response`, error);
    }
    logActivity({ label, ok: true, summary, data, elapsedMs });
    if (toastSuccess) {
      showToast(`${label}: ${summary}`, "success");
    }
    return data;
  } catch (error) {
    console.error(`${label} failed:`, error);
    logActivity({ label, ok: false, summary: error.message, elapsedMs: performance.now() - startedAt });
    showToast(error.message || `${label} failed.`, "error");
    return null;
  } finally {
    if (button) {
      button.disabled = false;
      button.classList.remove("is-busy");
    }
  }
}

export function requireInput(id, message) {
  const value = document.getElementById(id)?.value.trim() ?? "";
  if (!value) {
    showToast(message, "error");
  }
  return value;
}

export function onClick(id, handler) {
  const element = document.getElementById(id);
  if (element) {
    element.onclick = (event) => handler(event.currentTarget, event);
  }
}
