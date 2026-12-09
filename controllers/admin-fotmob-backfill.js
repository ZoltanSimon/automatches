// Admin page: the FotMob backfill panel (count, start, stop, progress polling).
import { CURRENT_SEASON } from "../shared/defaults.js";
import { showToast } from "../common-functions.js";
import { SKIP_ACTIVITY_LOG, logActivity } from "./admin-actions.js";

const fotmobBackfillSeasonSelect = document.getElementById("fotmob-backfill-season");
const fotmobBackfillCountButton = document.getElementById("fotmob-backfill-count");
const fotmobBackfillStartButton = document.getElementById("fotmob-backfill-start");
const fotmobBackfillStopButton = document.getElementById("fotmob-backfill-stop");
const fotmobBackfillStatus = document.getElementById("fotmob-backfill-status");
let fotmobBackfillPollTimer = null;

function fotmobBackfillSeasonLabel(season) {
  return season === "all" ? "all seasons" : `season ${season}`;
}

// Logged by the callers instead of the fetch wrapper, so the 3s status poll doesn't flood the log
async function fotmobBackfillRequest(path, options = {}) {
  const response = await fetch(`/api/fotmob-backfill/${path}`, { ...options, [SKIP_ACTIVITY_LOG]: true });
  const result = await response.json();
  if (!response.ok || result.success === false) {
    throw new Error(result.message || "FotMob backfill request failed.");
  }
  return result;
}

function renderFotmobBackfillStatus(status) {
  const running = Boolean(status?.running);
  fotmobBackfillStartButton.disabled = running;
  fotmobBackfillCountButton.disabled = running;
  fotmobBackfillSeasonSelect.disabled = running;
  fotmobBackfillStopButton.disabled = !running || Boolean(status?.stopping);

  if (!status?.startedAt) {
    fotmobBackfillStatus.textContent = "";
    return;
  }

  const progress = `${status.processed}/${status.total} · saved ${status.saved} · missed ${status.missed}`;
  if (running) {
    const remainingMin = Math.ceil(((status.total - status.processed) * 4) / 60);
    fotmobBackfillStatus.textContent = `${status.stopping ? "Stopping" : "Running"} (${fotmobBackfillSeasonLabel(status.season)}): ${progress} · ~${remainingMin} min left${status.current ? ` · ${status.current}` : ""}`;
  } else {
    fotmobBackfillStatus.textContent = `${status.error ? `Failed: ${status.error} · ` : "Last run: "}${progress} (${fotmobBackfillSeasonLabel(status.season)})`;
  }
}

async function pollFotmobBackfill() {
  clearTimeout(fotmobBackfillPollTimer);
  try {
    const status = await fotmobBackfillRequest("status");
    renderFotmobBackfillStatus(status);
    if (status.running) {
      fotmobBackfillPollTimer = setTimeout(pollFotmobBackfill, 3000);
    } else if (status.finishedAt && fotmobBackfillPollTimer !== null) {
      logActivity({
        label: "FotMob backfill",
        ok: !status.error,
        summary: `${status.error ? `Failed: ${status.error} · ` : "Finished: "}saved ${status.saved}, missed ${status.missed} (${fotmobBackfillSeasonLabel(status.season)}).`,
        data: status,
      });
      showToast(`FotMob backfill finished: saved ${status.saved}, missed ${status.missed}.`, status.saved > 0 ? "success" : undefined);
      fotmobBackfillPollTimer = null;
    }
  } catch (error) {
    console.error("Failed to read FotMob backfill status:", error);
    logActivity({ label: "FotMob backfill status", ok: false, summary: error.message });
    fotmobBackfillStatus.textContent = error.message;
  }
}

if (fotmobBackfillSeasonSelect) {
  const seasonOptions = [CURRENT_SEASON, CURRENT_SEASON - 1, CURRENT_SEASON - 2, CURRENT_SEASON - 3, "all"];
  for (const season of seasonOptions) {
    const option = document.createElement("option");
    option.value = String(season);
    option.textContent = season === "all" ? "All seasons" : String(season);
    fotmobBackfillSeasonSelect.append(option);
  }

  fotmobBackfillCountButton.onclick = async function () {
    const season = fotmobBackfillSeasonSelect.value;
    fotmobBackfillCountButton.disabled = true;
    try {
      const result = await fotmobBackfillRequest(`count?season=${encodeURIComponent(season)}`);
      const minutes = Math.ceil((result.count * 4) / 60);
      logActivity({ label: "FotMob backfill count", summary: `${result.count} missing (${fotmobBackfillSeasonLabel(season)}), ~${minutes} min.` });
      showToast(`${result.count} finished matches missing FotMob (${fotmobBackfillSeasonLabel(season)}), ~${minutes} min to backfill.`, "success");
    } catch (error) {
      console.error("Failed to count missing FotMob:", error);
      showToast(error.message);
    } finally {
      fotmobBackfillCountButton.disabled = false;
    }
  };

  fotmobBackfillStartButton.onclick = async function () {
    const season = fotmobBackfillSeasonSelect.value;
    if (!window.confirm(`Start FotMob backfill for ${fotmobBackfillSeasonLabel(season)}? It runs in the background (~4s per match).`)) {
      return;
    }
    fotmobBackfillStartButton.disabled = true;
    try {
      const status = await fotmobBackfillRequest("start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ season }),
      });
      logActivity({ label: "FotMob backfill", summary: `Started: ${status.total} matches (${fotmobBackfillSeasonLabel(status.season)}).` });
      showToast(`FotMob backfill started: ${status.total} matches (${fotmobBackfillSeasonLabel(status.season)}).`, "success");
      fotmobBackfillPollTimer = 0;
      pollFotmobBackfill();
    } catch (error) {
      console.error("Failed to start FotMob backfill:", error);
      showToast(error.message);
      fotmobBackfillStartButton.disabled = false;
    }
  };

  fotmobBackfillStopButton.onclick = async function () {
    fotmobBackfillStopButton.disabled = true;
    try {
      const status = await fotmobBackfillRequest("stop", { method: "POST" });
      logActivity({ label: "FotMob backfill", summary: `Stop requested at ${status.processed}/${status.total}.`, data: status });
      renderFotmobBackfillStatus(status);
    } catch (error) {
      console.error("Failed to stop FotMob backfill:", error);
      logActivity({ label: "FotMob backfill stop", ok: false, summary: error.message });
      showToast(error.message);
    }
  };

  // Picks up a job that is already running, e.g. after a page reload
  pollFotmobBackfill();
}
