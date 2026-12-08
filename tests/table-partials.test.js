// The table templates follow the conventions the shared table system reads
// (docs/tables.md): every column header has a key, and cells whose text isn't
// the value to sort by carry it in data-v. Renders the real partials with a
// small fixture, so no database is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { fileURLToPath } from "url";
import { create as createHandlebars } from "express-handlebars";
import * as helpers from "../backend/services/handlebars-helpers.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hbs = createHandlebars({ partialsDir: [path.join(__dirname, "../views/partials")], helpers });

async function renderPartial(name, context) {
  const partials = await hbs.getPartials();
  assert.ok(partials[name], `partial "${name}" not found`);
  return partials[name](context, { partials, helpers: hbs.helpers });
}

// Header cells of the last header row plus rowspan cells, i.e. the columns.
function columnHeaders(html) {
  const thead = html.match(/<thead>([\s\S]*?)<\/thead>/)[1];
  return [...thead.matchAll(/<th\b([^>]*)>/g)].map((match) => match[1]).filter((attrs) => !attrs.includes("data-dt-ignore"));
}

function assertEveryColumnHasKey(html, name) {
  assert.match(html, /<table[^>]*\bdata-dt\b/, `${name}: table needs data-dt`);
  for (const attrs of columnHeaders(html)) {
    if (/colspan=\D?[2-9]/.test(attrs) && !/data-key/.test(attrs) && /top-row/.test(attrs)) continue; // For/Ag group title
    assert.match(attrs, /data-(key|stat)=/, `${name}: header without data-key: <th${attrs}>`);
  }
}

test("helpers: raw values for sorting", () => {
  assert.equal(helpers.transferFeeValue("€ 1.5M"), "1.5");
  assert.equal(helpers.transferFeeValue("€ 50.7M"), "50.7");
  assert.equal(helpers.transferFeeValue("500K €"), "0.5");
  assert.equal(helpers.transferFeeValue("Loan"), "");
  assert.equal(helpers.transferFeeValue(null), "");
  assert.equal(helpers.isoDateOnly(new Date(2025, 6, 1)), "2025-07-01");
  assert.equal(helpers.isoDateOnly("not a date"), "");
  assert.equal(helpers.formPoints(["W", "D", "L", "W"]), 7);
  assert.equal(helpers.formPoints("WWDLW"), 10);
});

test("transfer list: keys and raw values", async () => {
  const html = await renderPartial("player-transfer", {
    latestTransfers: [{
      player_id: 1, player_name: "Thomas Müller", player_position: "Attacking Midfielder",
      team_out_id: 157, team_out_name: "Bayern", team_in_id: 2, team_in_name: "Vancouver",
      transfer_date: new Date(2025, 7, 1), type: "€ 1.5M",
    }],
  });
  assertEveryColumnHasKey(html, "player-transfer");
  assert.match(html, /data-v="Thomas Müller"/);
  assert.match(html, /data-v="2025-08-01"/);
  assert.match(html, /data-v="1.5"/);
  // Server mode only when the page asks for it.
  assert.doesNotMatch(html, /data-dt-mode="server"/);
  const serverHtml = await renderPartial("player-transfer", { latestTransfers: [], sortable: true, counts: { shown: 3, total: 9 } });
  assert.match(serverHtml, /data-dt-mode="server"/);
  assert.match(serverHtml, /data-dt-total="3" data-dt-all="9"/);
  assert.match(serverHtml, /<tr data-dt-skip>/, "the empty-state row must not count as data");
});

test("standings: keys, form points and goals", async () => {
  const html = await renderPartial("standings", {
    standings: [{
      id: 42, name: "Arsenal", played: 13, wins: 9, draws: 3, losses: 1,
      total: { goals: 20, goalsAgainst: 10, xG: 23.1, xGA: 12, avgRating: 6.91, points: 30, xPoints: 24.2 },
      formArray: ["W", "W", "D", "D", "D"],
    }],
  });
  assertEveryColumnHasKey(html, "standings");
  assert.match(html, /data-key="rank"[^>]*data-first-dir="asc"/);
  assert.match(html, /data-v="9"/, "form points (3+3+1+1+1)");
  assert.match(html, /data-v="20">20&nbsp;:&nbsp;10/, "goals column sorts by goals for");
});

test("team and player competition tables have keys", async () => {
  const breakdown = [{ id: 39, name: "Premier League", played: 13, wins: 9, goals: 20, assists: 3, avgRating: 6.9 }];
  assertEveryColumnHasKey(await renderPartial("team-competition-table", { leagueBreakdown: breakdown }), "team-competition-table");
  assertEveryColumnHasKey(await renderPartial("player-competition-table", { leagueBreakdown: breakdown }), "player-competition-table");
});

test("world cup groups: keys and form points from the form string", async () => {
  const html = await renderPartial("world-cup-groups", {
    groups: [[{ group: "Group A", rank: 1, team: { id: 1, name: "Brazil" }, all: { played: 3 }, goalsDiff: 5, points: 9, form: "WWW" }]],
  });
  assertEveryColumnHasKey(html, "world-cup-groups");
  assert.match(html, /data-v="9">WWW/);
});
