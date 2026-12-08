// /transfers page. Sorting and filtering are handled by the shared table system
// (components/table, server mode: the table writes ?sort / ?filters and the
// server queries the database).
import { addLeagues, setupLeagueListToggleButtons } from "../common-functions.js";

document.getElementById("player-transfers").style.visibility = "visible";

// Every change of league starts again from page 1. This capture listener runs
// before the league chip's own click handler, which builds the next URL from the current one.
document.addEventListener("click", (event) => {
  if (!event.target.closest(".league-league-to-select")) {
    return;
  }
  const url = new URL(window.location.href);
  if (url.searchParams.has("page")) {
    url.searchParams.delete("page");
    history.replaceState(null, "", url);
  }
}, true);

addLeagues("league");
setupLeagueListToggleButtons();
