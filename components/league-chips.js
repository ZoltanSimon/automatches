// "Leagues: Premier League and La Liga" chip above player tables, showing which
// competitions the stats cover. Sort and filter chips come from the shared
// table toolbar (components/table/toolbar.js); this only covers the leagues.
import { getPageQueryParams, navigateWithUpdatedQuery } from "../common-functions.js";

const LEAGUE_PARAM = "pleague";

export function renderLeagueChips(barId = "active-view-bar") {
  const bar = document.getElementById(barId);
  if (!bar) {
    return;
  }

  const leagues = selectedLeagues();
  bar.replaceChildren();
  if (!leagues.length) {
    bar.hidden = true;
    return;
  }

  bar.appendChild(createLeagueChip(leagues, getPageQueryParams().has(LEAGUE_PARAM)));
  bar.hidden = false;
}

function createLeagueChip(leagues, removable) {
  const names = leagues.map((league) => league.name).filter(Boolean);
  const text = names.length === 1 ? `League: ${names[0]}` : `Leagues: ${joinNames(names)}`;

  const chip = document.createElement("div");
  chip.className = "active-view-chip active-view-chip--logos";
  chip.setAttribute("role", "group");
  chip.setAttribute("aria-label", text);
  const row = document.createElement("span");
  row.className = "active-view-chip__logos";
  leagues.forEach((league) => {
    // Each logo sits on a light tile (styled in css/_data-table.scss).
    const tile = document.createElement("span");
    tile.className = "active-view-chip__logo";
    const image = document.createElement("img");
    image.src = league.src;
    image.alt = league.name || "League";
    if (league.name) {
      image.title = league.name;
    }
    tile.appendChild(image);
    row.appendChild(tile);
  });
  chip.appendChild(row);

  if (removable) {
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "active-view-chip__remove";
    removeButton.setAttribute("aria-label", `Remove ${text}`);
    removeButton.textContent = "×";
    removeButton.addEventListener("click", () => {
      navigateWithUpdatedQuery((urlParams) => urlParams.delete(LEAGUE_PARAM));
    });
    chip.appendChild(removeButton);
  }

  return chip;
}

function selectedLeagues() {
  return [...document.querySelectorAll(`.${LEAGUE_PARAM}-league-to-select.selected-league`)].map((element) => {
    const id = element.id.replace(/^img-/, "");
    return {
      id,
      name: (element.getAttribute("title") || element.querySelector("span")?.textContent || "").trim(),
      src: element.querySelector("img")?.getAttribute("src") || `/images/competitions/${id}.png`,
    };
  });
}

function joinNames(names) {
  if (names.length <= 2) {
    return names.join(" and ");
  }

  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}
