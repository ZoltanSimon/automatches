// FotMob jobs: page parsing, fixture pairing, transfer matching and the circuit breaker.
// Fixtures in tests/fixtures/fotmob are trimmed extracts of real FotMob pages (Dec 2026). No
// network or database needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { fetchFotmobPage, FotmobBlockedError, getFotmobBlockState, parseNextData, setFotmobClientForTests } from "../backend/lib/fotmob-client.js";
import { parseLeagueFixtures, pairFixtures } from "../backend/services/fotmob-team-map-service.js";
import { resolveMajority } from "../backend/fotmob-data-access.js";
import {
  classifyFotmobMove,
  decideRowUpdate,
  fotmobTypeFor,
  parseTeamTransfers,
  scoreCandidates,
} from "../backend/services/fotmob-transfers-service.js";
import { buildFotmobSnapshot, extractExpectedGoalsFromDetails } from "../backend/services/xg-lookup-service.js";
import { clubKey, clubsMatch, fullNameMatch, isYouthOrWomenTeam } from "../backend/lib/transfer-matching.js";
import { seasonYearFromFotmob } from "../backend/lib/fotmob-leagues.js";

const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fotmob");
const load = (name) => JSON.parse(fs.readFileSync(path.join(fixturesDir, name), "utf8"));
const emptyMap = () => ({ toFotmob: new Map(), fromFotmob: new Map() });

// ---------------------------------------------------------------------------------------------
// Client

test("parseNextData reads pageProps and tolerates pages without it", () => {
  const html = '<html><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"a":1}}}</script></html>';
  assert.deepEqual(parseNextData(html), { a: 1 });
  assert.equal(parseNextData("<html></html>"), null);
});

test("a 403 trips the breaker and later calls fail without touching the network", async () => {
  let calls = 0;
  setFotmobClientForTests({ gapMs: 0, fetchImpl: async () => { calls += 1; return new Response("", { status: 403 }); } });
  await assert.rejects(fetchFotmobPage("/leagues/47/overview"), FotmobBlockedError);
  assert.equal(getFotmobBlockState().blocked, true);
  await assert.rejects(fetchFotmobPage("/leagues/47/overview"), FotmobBlockedError);
  assert.equal(calls, 1);
  setFotmobClientForTests({ fetchImpl: (...args) => fetch(...args), gapMs: 3000 });
});

test("404 returns null and 500 throws an ordinary error", async () => {
  setFotmobClientForTests({ gapMs: 0, fetchImpl: async (url) => new Response("", { status: url.includes("missing") ? 404 : 500 }) });
  assert.equal(await fetchFotmobPage("/match/missing"), null);
  await assert.rejects(fetchFotmobPage("/match/1"), (error) => !(error instanceof FotmobBlockedError));
  assert.equal(getFotmobBlockState().blocked, false);
  setFotmobClientForTests({ fetchImpl: (...args) => fetch(...args), gapMs: 3000 });
});

// ---------------------------------------------------------------------------------------------
// League fixtures and pairing

test("league page fixtures parse with ids, times and scores", () => {
  const fixtures = parseLeagueFixtures(load("league-47.json"));
  assert.equal(fixtures.length, 40);
  const first = fixtures.find((fixture) => fixture.fotmobMatchId === 5795363);
  assert.equal(first.homeName, "Arsenal");
  assert.equal(first.awayId, 8669);
  assert.deepEqual(first.score, [3, 0]);
  assert.equal(seasonYearFromFotmob("2026/2027"), 2026);
  assert.equal(seasonYearFromFotmob("2026 - Clausura"), 2026);
});

function oursFrom(theirs, rename = {}) {
  return theirs.map((fixture, index) => ({
    id: 1000 + index,
    time: fixture.time + 60 * 60 * 1000,
    homeId: 100000 + fixture.homeId,
    awayId: 100000 + fixture.awayId,
    homeName: rename[fixture.homeName] ?? fixture.homeName,
    awayName: rename[fixture.awayName] ?? fixture.awayName,
    homeScore: fixture.score?.[0] ?? null,
    awayScore: fixture.score?.[1] ?? null,
  }));
}

test("fixtures pair by name, and the second pass picks up odd names via the club map", () => {
  const theirs = parseLeagueFixtures(load("league-47.json"));
  const ours = oursFrom(theirs, { "Manchester United": "Manchester Utd", "Brighton & Hove Albion": "Brighton" });
  const pass1 = pairFixtures(ours, theirs, emptyMap());
  // "Manchester Utd" vs "Manchester United" scores 0.5: not enough on names alone.
  const manUtd = ours.filter((fixture) => [fixture.homeName, fixture.awayName].includes("Manchester Utd"));
  assert.equal(pass1.length, theirs.length - manUtd.length);
  for (const pair of pass1) {
    assert.equal(pair.fotmobMatchId, theirs[pair.matchId - 1000].fotmobMatchId);
  }

  // Club map from pass 1 (every opponent seen at least twice), then pass 2 on the rest.
  const sightings = [];
  for (const pair of pass1) {
    const our = ours[pair.matchId - 1000];
    sightings.push({ key: our.homeId, value: pair.homeFotmobId, seen: 1 }, { key: our.awayId, value: pair.awayFotmobId, seen: 1 });
  }
  const counted = new Map();
  for (const { key, value } of sightings) counted.set(`${key}|${value}`, (counted.get(`${key}|${value}`) || 0) + 1);
  const rows = [...counted].map(([pairKey, seen]) => { const [team, fotmob] = pairKey.split("|").map(Number); return { team, fotmob, seen }; });
  const map = {
    toFotmob: resolveMajority(rows.map(({ team, fotmob, seen }) => ({ key: team, value: fotmob, seen }))),
    fromFotmob: resolveMajority(rows.map(({ team, fotmob, seen }) => ({ key: fotmob, value: team, seen }))),
  };
  const pass2 = pairFixtures(manUtd, theirs, map);
  assert.equal(pass2.length, manUtd.length);
  for (const pair of pass2) {
    assert.equal(pair.fotmobMatchId, theirs[pair.matchId - 1000].fotmobMatchId);
  }
});

test("a name with no overlap pairs once the club map confirms the other side", () => {
  const theirs = parseLeagueFixtures(load("league-47.json")).slice(0, 1);
  const ours = oursFrom(theirs, { Arsenal: "The Gunners Co" });
  assert.equal(pairFixtures(ours, theirs, emptyMap()).length, 0);
  const map = { toFotmob: new Map([[ours[0].awayId, theirs[0].awayId]]), fromFotmob: new Map([[theirs[0].awayId, ours[0].awayId]]) };
  assert.equal(pairFixtures(ours, theirs, map).length, 1);
});

test("women's and youth teams never pair with senior men's teams", () => {
  const theirs = parseLeagueFixtures(load("league-47.json")).slice(0, 1).map((fixture) => ({
    ...fixture, homeName: `${fixture.homeName} Women`, awayName: `${fixture.awayName} Women`,
  }));
  const ours = oursFrom(theirs, { [theirs[0].homeName]: "Arsenal", [theirs[0].awayName]: "Coventry City" });
  assert.equal(pairFixtures(ours, theirs, emptyMap()).length, 0);
  assert.equal(isYouthOrWomenTeam("Ajax II"), true);
  assert.equal(isYouthOrWomenTeam("Ajax"), false);
});

test("the club map vetoes a pair it contradicts", () => {
  const theirs = parseLeagueFixtures(load("league-47.json")).slice(0, 1);
  const ours = oursFrom(theirs);
  const map = { toFotmob: new Map([[ours[0].homeId, 999999]]), fromFotmob: new Map() };
  assert.equal(pairFixtures(ours, theirs, map).length, 0);
});

test("club map entries need two sightings and a clear majority", () => {
  const resolved = resolveMajority([
    { key: 1, value: 10, seen: 5 },
    { key: 1, value: 11, seen: 1 },
    { key: 2, value: 20, seen: 1 },
    { key: 3, value: 30, seen: 4 },
    { key: 3, value: 31, seen: 3 },
  ]);
  assert.equal(resolved.get(1), 10);
  assert.equal(resolved.has(2), false);
  assert.equal(resolved.has(3), false);
});

// ---------------------------------------------------------------------------------------------
// Match page

test("match page gives team xG and player rows", () => {
  const page = load("match-5795363.json");
  assert.deepEqual(extractExpectedGoalsFromDetails(page), { home: 1.88, away: 0.2 });
  const snapshot = buildFotmobSnapshot(page, 5795363);
  assert.equal(snapshot.sourceId, 5795363);
  assert.equal(snapshot.homeXg, 1.88);
  assert.ok(snapshot.players.length > 0);
});

// ---------------------------------------------------------------------------------------------
// Transfers

test("club transfer page parses in and out moves with fees", () => {
  const moves = parseTeamTransfers(load("team-8650-transfers.json"), 8650);
  const jones = moves.find((move) => move.name === "Curtis Jones");
  assert.equal(jones.kind, "fee");
  assert.equal(jones.euros, 30000000);
  assert.equal(jones.fromId, 8650);
  assert.equal(fotmobTypeFor(jones), "€ 30M");
  assert.ok(moves.some((move) => move.toId === 8650));
  assert.ok(moves.every((move) => /^\d{4}-\d{2}-\d{2}$/.test(move.date)));
});

test("move classification", () => {
  assert.deepEqual(classifyFotmobMove({ fee: { feeText: "fee", value: 5e6 }, onLoan: false }), { kind: "fee", loan: false, euros: 5e6 });
  assert.equal(classifyFotmobMove({ fee: { feeText: "on loan", value: 2e6 }, onLoan: true }).loan, true);
  assert.equal(classifyFotmobMove({ fee: { feeText: "free transfer" } }).kind, "free");
  assert.equal(classifyFotmobMove({ fee: { feeText: "on loan" }, onLoan: true }).kind, "loan");
  assert.equal(classifyFotmobMove({ fee: null }).kind, "unknown");
});

test("row updates: fill gaps, never overwrite amounts or free/return labels", () => {
  const fee = { kind: "fee", loan: false, euros: 12.5e6 };
  const loanFee = { kind: "fee", loan: true, euros: 2e6 };
  assert.deepEqual(decideRowUpdate({ type: "N/A" }, fee), { action: "fee", newType: "€ 12.5M" });
  assert.deepEqual(decideRowUpdate({ type: "Transfer" }, fee), { action: "fee", newType: "€ 12.5M" });
  assert.deepEqual(decideRowUpdate({ type: "Loan" }, loanFee), { action: "fee", newType: "Loan € 2M" });
  assert.equal(decideRowUpdate({ type: "Loan" }, fee).action, "conflict");
  assert.equal(decideRowUpdate({ type: "€ 12.5M" }, fee).action, "keep");
  assert.equal(decideRowUpdate({ type: "€ 20M" }, fee).action, "conflict");
  assert.equal(decideRowUpdate({ type: "Free" }, fee).action, "conflict");
  assert.deepEqual(decideRowUpdate({ type: "-" }, { kind: "free" }), { action: "label", newType: "Free" });
  assert.deepEqual(decideRowUpdate({ type: null }, { kind: "loan", loan: true }), { action: "label", newType: "Loan" });
  assert.equal(decideRowUpdate({ type: "Loan" }, { kind: "free" }).action, "keep");
  assert.equal(decideRowUpdate({ type: "N/A" }, { kind: "unknown" }).action, "keep");
});

test("candidate matching uses the club map, initials and the date window", () => {
  const map = { toFotmob: new Map(), fromFotmob: new Map([[8650, 40], [8636, 505]]) };
  const move = { name: "Curtis Jones", date: "2026-08-21", fromId: 8650, fromName: "Liverpool", toId: 8636, toName: "Inter" };
  const rows = [
    { id: 1, player_id: 7, player_name: "C. Jones", transfer_date: "2026-08-20", team_in_id: 505, team_out_id: 40 },
    { id: 2, player_id: 8, player_name: "D. Jones", transfer_date: "2026-08-20", team_in_id: 505, team_out_id: 40 },
    { id: 3, player_id: 7, player_name: "C. Jones", transfer_date: "2026-01-01", team_in_id: 505, team_out_id: 40 },
    { id: 4, player_id: 9, player_name: "C. Jones", transfer_date: "2026-08-20", team_in_id: 506, team_out_id: 40 },
  ];
  const scored = scoreCandidates(move, rows, { teamMap: map });
  assert.deepEqual(scored.map((entry) => entry.row.id), [1]);
});

test("insert-grade name matching refuses initials", () => {
  assert.equal(fullNameMatch("Curtis Jones", "Curtis Jones"), true);
  assert.equal(fullNameMatch("Curtis Jones", "C. Jones"), false);
  assert.equal(fullNameMatch("Djylian N'Guessan", "Djylian N'Guessan"), true);
  assert.equal(fullNameMatch("Lazar Petrović", "Lazar Petrovic"), true);
});

test("club names: aliases and the 'stade' false match", () => {
  assert.equal(clubsMatch(clubKey("LAFC"), clubKey("Los Angeles FC")), true);
  assert.equal(clubsMatch(clubKey("Stade Brestois 29"), clubKey("Stade Rennais")), false);
  assert.equal(clubsMatch(clubKey("Man Utd"), clubKey("Manchester United")), true);
});
