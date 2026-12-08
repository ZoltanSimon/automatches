import { renderLeagueChips } from "../components/league-chips.js";
import { addLeagues, addTablePagination, setupLeagueListToggleButtons } from "../common-functions.js";

addLeagues("pleague");
renderLeagueChips();
setupLeagueListToggleButtons();
document.getElementById("match-list").style.visibility = "visible";

addTablePagination();

const refetchButton = document.getElementById("refetch-player-btn");
if (refetchButton) {
  refetchButton.addEventListener("click", () => {
    const playerId = refetchButton.dataset.playerId;
    if (!playerId) {
      return;
    }

    window.runRefetch({
      button: refetchButton,
      url: `/api/refetch-player?playerID=${encodeURIComponent(playerId)}`,
    });
  });
}