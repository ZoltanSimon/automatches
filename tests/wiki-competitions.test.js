// Every competition in the header's league dropdown must also be listed on the
// wiki's competitions page (/wiki/competitions).
//
// The first test renders both real templates (views/partials/league-search and
// views/partials/wiki-competitions) from the same catalog, so it needs no
// database. Its fixture includes the awkward cases: unknown and missing types,
// "World" and unknown nations, a league with no seasons.
//
// The second test checks a running site against its real data. It is skipped
// unless WIKI_TEST_BASE_URL is set, e.g.
//   WIKI_TEST_BASE_URL=http://localhost:3000 npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { fileURLToPath } from "url";
import { create as createHandlebars } from "express-handlebars";
import * as helpers from "../backend/services/handlebars-helpers.js";
import { setCatalog, allDBLeagues } from "../backend/lib/catalog.js";
import { getCompetitionGroups } from "../backend/services/leagues-service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const partialsDir = path.join(__dirname, "../views/partials");

const TEAMS = [
  { ID: 0, name: "World" },
  { ID: 10, name: "England" },
  { ID: 9, name: "Spain" },
  { ID: 2384, name: "USA" },
];

const LEAGUES = [
  { id: 2, name: "UEFA Champions League", type: "cup", nation: 0, sort_order: 1, seasons: [2026, 2025] },
  { id: 39, name: "Premier League", type: "league", nation: 10, sort_order: 2, seasons: [2026, 2025, 2024] },
  { id: 40, name: "English Championship", type: "league", nation: 10, sort_order: 3, seasons: [2026] },
  { id: 45, name: "FA Cup", type: "cup", nation: 10, sort_order: 4, seasons: [2026] },
  { id: 48, name: "EFL Cup", type: "cup", nation: 10, sort_order: 5, seasons: [2026] },
  { id: 140, name: "La Liga", type: "league", nation: 9, sort_order: 6, seasons: [2026, 2025] },
  { id: 253, name: "Major League Soccer", type: "league", nation: 2384, sort_order: 7, seasons: [2026] },
  { id: 528, name: "Community Shield", type: "cup", nation: 0, sort_order: 8, seasons: [2026] },
  { id: 1, name: "World Cup", type: "nt", nation: 0, sort_order: 9, seasons: [2026, 2022] },
  { id: 10, name: "Friendlies", type: "nt", nation: 0, sort_order: 10, seasons: [] },
  // Types the page doesn't know about must still be listed.
  { id: 667, name: "Club Friendlies", type: "friendly", nation: 0, sort_order: 11, seasons: [2026] },
  { id: 900, name: "Untyped League", type: null, nation: 9, sort_order: 12, seasons: [2025] },
  // A nation id that isn't in the team catalog.
  { id: 901, name: "Orphan League", type: "league", nation: 99999, sort_order: 13, seasons: [2026] },
];

const hbs = createHandlebars({ partialsDir: [partialsDir], helpers });

async function renderPartial(name, context) {
  const partials = await hbs.getPartials();
  assert.ok(partials[name], `partial "${name}" not found in ${partialsDir}`);
  return partials[name](context, { partials, helpers: hbs.helpers });
}

// League page links (/league/<id>/<slug>[/<season>]) -> competition id.
function leagueIds(html, linkClass) {
  const pattern = new RegExp(`class="${linkClass}"[^>]*href="/league/(\\d+)/`, "g");
  return [...html.matchAll(pattern)].map((match) => Number(match[1]));
}

function missingFromWiki(dropdownIds, wikiIds) {
  const onWiki = new Set(wikiIds);
  return [...new Set(dropdownIds)].filter((id) => !onWiki.has(id));
}

function describeIds(ids) {
  return ids.map((id) => `${id} (${allDBLeagues.find((league) => Number(league.id) === id)?.name ?? "unknown"})`).join(", ");
}

test("every league in the header dropdown is on the wiki competitions page", async () => {
  setCatalog({ teams: TEAMS, leagues: LEAGUES });

  // The layout passes the whole catalog to the dropdown: {{> league-search leagues=headerLeagues}}.
  const dropdownHtml = await renderPartial("league-search", { leagues: allDBLeagues });
  const wikiHtml = await renderPartial("wiki-competitions", { groups: getCompetitionGroups() });

  const dropdownIds = leagueIds(dropdownHtml, "league-search-link");
  const wikiIds = leagueIds(wikiHtml, "wiki-comp__open");

  assert.equal(dropdownIds.length, LEAGUES.length, "the dropdown should list every catalog league");
  const missing = missingFromWiki(dropdownIds, wikiIds);
  assert.deepEqual(missing, [], `in the league dropdown but not on the wiki page: ${describeIds(missing)}`);

  const duplicates = wikiIds.filter((id, index) => wikiIds.indexOf(id) !== index);
  assert.deepEqual(duplicates, [], `listed more than once on the wiki page: ${describeIds(duplicates)}`);
});

const baseUrl = process.env.WIKI_TEST_BASE_URL?.replace(/\/+$/, "");

test("live site: every league in the header dropdown is on /wiki/competitions", { skip: !baseUrl && "set WIKI_TEST_BASE_URL to run against a site" }, async () => {
  const fetchPage = async (pagePath) => {
    const response = await fetch(`${baseUrl}${pagePath}`);
    assert.equal(response.status, 200, `GET ${pagePath} returned ${response.status}`);
    return response.text();
  };
  // Any page carries the header dropdown; /wiki is light to render.
  const [dropdownHtml, wikiHtml] = await Promise.all([fetchPage("/wiki"), fetchPage("/wiki/competitions")]);

  const dropdownIds = leagueIds(dropdownHtml, "league-search-link");
  const wikiIds = leagueIds(wikiHtml, "wiki-comp__open");

  assert.ok(dropdownIds.length > 0, "no leagues found in the header dropdown; has the catalog loaded?");
  const missing = missingFromWiki(dropdownIds, wikiIds);
  assert.deepEqual(missing, [], `in the league dropdown but not on /wiki/competitions: league ids ${missing.join(", ")}`);
});
