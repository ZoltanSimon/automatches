// Pairs our fixtures with FotMob's, league by league, from FotMob's league pages (one request per
// league season). The pairs give the FotMob match ID for the match data job, and the club map
// (our team ID <-> FotMob team ID) that the transfers job needs.
import { fetchFotmobPage, FotmobBlockedError } from "../lib/fotmob-client.js";
import { FOTMOB_LEAGUE_IDS, seasonYearFromFotmob } from "../lib/fotmob-leagues.js";
import { nameScore } from "../lib/team-name-match.js";
import { isYouthOrWomenTeam } from "../lib/transfer-matching.js";
import {
  ensureFotmobSchema,
  findSeasonByDateSpan,
  getFinalSyncedLeagueSeasons,
  getLeagueSeasonFixtures,
  loadFotmobTeamMap,
  markLeagueSeasonSynced,
  saveFotmobMatchPairs,
} from "../fotmob-data-access.js";

// Seasons before this are not paired; the club map only needs recent ones.
const MIN_SEASON = 2025;
const PAIR_WINDOW_MS = 36 * 60 * 60 * 1000;
const NAME_THRESHOLD = 0.55;
const MIN_MARGIN = 0.08;
const ON_DEMAND_TTL_MS = 6 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------
// Parsing

function parseScore(scoreStr) {
  const match = String(scoreStr || "").match(/^\s*(\d+)\s*-\s*(\d+)/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

export function parseLeagueFixtures(pageProps) {
  return (pageProps?.fixtures?.allMatches || [])
    .map((match) => ({
      fotmobMatchId: Number(match?.id),
      homeId: Number(match?.home?.id),
      homeName: match?.home?.name ?? "",
      awayId: Number(match?.away?.id),
      awayName: match?.away?.name ?? "",
      time: Date.parse(match?.status?.utcTime),
      finished: Boolean(match?.status?.finished),
      cancelled: Boolean(match?.status?.cancelled),
      score: parseScore(match?.status?.scoreStr),
    }))
    .filter((fixture) => fixture.fotmobMatchId > 0 && fixture.homeId > 0 && fixture.awayId > 0
      && Number.isFinite(fixture.time) && !fixture.cancelled);
}

// ---------------------------------------------------------------------------------------------
// Pairing

// How well one of our teams fits a FotMob team: { score, byId }, score -1 when the club map says
// they are different clubs.
function sideScore(ourId, ourName, fotmobId, fotmobName, teamMap) {
  const mapped = teamMap.toFotmob.get(ourId);
  if (mapped !== undefined) {
    return mapped === fotmobId ? { score: 1, byId: true } : { score: -1, byId: false };
  }
  const reverse = teamMap.fromFotmob.get(fotmobId);
  if (reverse !== undefined && reverse !== ourId) {
    return { score: -1, byId: false };
  }
  // "Arsenal" must not pair with "Arsenal Women" or "Ajax II".
  if (isYouthOrWomenTeam(ourName) !== isYouthOrWomenTeam(fotmobName)) {
    return { score: -1, byId: false };
  }
  return { score: nameScore(ourName, fotmobName), byId: false };
}

function sameFinalScore(ours, theirs) {
  return theirs.finished && theirs.score && ours.homeScore != null && ours.awayScore != null
    && theirs.score[0] === Number(ours.homeScore) && theirs.score[1] === Number(ours.awayScore);
}

// Pairs our fixtures with FotMob's for one league season. A pair needs both team names to fit, or
// one team confirmed by the club map and the other not contradicted. Each FotMob fixture is used once.
export function pairFixtures(ours, theirs, teamMap) {
  const proposals = [];
  for (const our of ours) {
    const scored = [];
    for (const their of theirs) {
      if (Math.abs(their.time - our.time) > PAIR_WINDOW_MS) continue;
      const home = sideScore(our.homeId, our.homeName, their.homeId, their.homeName, teamMap);
      const away = sideScore(our.awayId, our.awayName, their.awayId, their.awayName, teamMap);
      if (home.score < 0 || away.score < 0) continue;

      let score = null;
      if (home.score >= NAME_THRESHOLD && away.score >= NAME_THRESHOLD) {
        score = (home.score + away.score) / 2;
      } else if (home.byId || away.byId) {
        score = 0.7;
      }
      if (score === null) continue;
      if (sameFinalScore(our, their)) score += 0.08;
      scored.push({ our, their, score });
    }
    scored.sort((a, b) => b.score - a.score);
    if (!scored.length) continue;
    if (scored.length > 1 && scored[0].score - scored[1].score < MIN_MARGIN) continue;
    proposals.push(scored[0]);
  }

  // Two of ours wanting the same FotMob fixture: only a clear winner keeps it.
  proposals.sort((a, b) => b.score - a.score);
  const taken = new Map();
  const pairs = [];
  for (const proposal of proposals) {
    const id = proposal.their.fotmobMatchId;
    if (taken.has(id)) {
      const winner = taken.get(id);
      if (winner.score - proposal.score < MIN_MARGIN) winner.rejected = true;
      continue;
    }
    taken.set(id, proposal);
    pairs.push(proposal);
  }
  return pairs
    .filter((proposal) => !proposal.rejected)
    .map(({ our, their, score }) => ({
      matchId: our.id,
      fotmobMatchId: their.fotmobMatchId,
      homeFotmobId: their.homeId,
      awayFotmobId: their.awayId,
      confidence: Math.min(Number(score.toFixed(3)), 9.999),
    }));
}

// ---------------------------------------------------------------------------------------------
// Sync

async function fetchLeaguePage(fotmobLeagueId, fotmobSeason) {
  const query = fotmobSeason ? `?season=${encodeURIComponent(fotmobSeason)}` : "";
  return fetchFotmobPage(`/leagues/${fotmobLeagueId}/overview${query}`);
}

async function pairPage({ ourLeagueId, fotmobLeagueId, page, final, teamMap }) {
  const fotmobSeason = page?.details?.selectedSeason;
  const theirs = parseLeagueFixtures(page);
  const times = theirs.map((fixture) => fixture.time).filter(Number.isFinite);
  const season = (times.length && await findSeasonByDateSpan(ourLeagueId, Math.min(...times), Math.max(...times)))
    || seasonYearFromFotmob(fotmobSeason);
  if (!season || !theirs.length) {
    return { fotmobSeason, season, fixtures: theirs.length, ours: [], theirs, paired: 0 };
  }
  const ours = (await getLeagueSeasonFixtures(ourLeagueId, season)).filter((fixture) => !fixture.manual);
  const pairs = pairFixtures(ours, theirs, teamMap)
    .map((pair) => ({ ...pair, fotmobLeagueId, source: "league" }));
  await saveFotmobMatchPairs(pairs);
  await markLeagueSeasonSynced({
    leagueId: ourLeagueId, fotmobSeason, season, final, fixtures: theirs.length, paired: pairs.length,
  });
  return { fotmobSeason, season, fixtures: theirs.length, ours, theirs, paired: pairs.length, pairedIds: new Set(pairs.map((pair) => pair.matchId)) };
}

// Nightly: every mapped league's current season, plus up to `backlogPages` past seasons (2025+)
// that have never been paired. A second pass re-pairs what the first missed with the updated club map.
export async function syncFotmobLeagues({ backlogPages = 25, leagueIds = null, log = console.log } = {}) {
  await ensureFotmobSchema();
  let teamMap = await loadFotmobTeamMap();
  const finalSeasons = await getFinalSyncedLeagueSeasons();
  const stats = { leagues: 0, pages: 0, fixtures: 0, paired: 0, secondPass: 0, errors: 0, blocked: false };
  const fetched = [];
  const backlog = [];

  const leagues = [...FOTMOB_LEAGUE_IDS].filter(([ourId]) => !leagueIds || leagueIds.includes(ourId));
  try {
    for (const [ourLeagueId, fotmobLeagueId] of leagues) {
      let page;
      try {
        page = await fetchLeaguePage(fotmobLeagueId);
      } catch (error) {
        if (error instanceof FotmobBlockedError) throw error;
        stats.errors += 1;
        log(`[fotmob-sync] League ${ourLeagueId} (FotMob ${fotmobLeagueId}) failed: ${error.message}`);
        continue;
      }
      stats.pages += 1;
      if (!page) continue;
      stats.leagues += 1;
      const result = await pairPage({ ourLeagueId, fotmobLeagueId, page, final: false, teamMap });
      stats.fixtures += result.fixtures;
      stats.paired += result.paired;
      fetched.push({ ourLeagueId, fotmobLeagueId, ...result });

      for (const label of page.allAvailableSeasons || []) {
        const year = seasonYearFromFotmob(label);
        if (label !== result.fotmobSeason && year >= MIN_SEASON && !finalSeasons.has(`${ourLeagueId}|${label}`)) {
          backlog.push({ ourLeagueId, fotmobLeagueId, label });
        }
      }
    }

    for (const { ourLeagueId, fotmobLeagueId, label } of backlog.slice(0, backlogPages)) {
      let page;
      try {
        page = await fetchLeaguePage(fotmobLeagueId, label);
      } catch (error) {
        if (error instanceof FotmobBlockedError) throw error;
        stats.errors += 1;
        log(`[fotmob-sync] League ${ourLeagueId} season ${label} failed: ${error.message}`);
        continue;
      }
      stats.pages += 1;
      if (!page) continue;
      const result = await pairPage({ ourLeagueId, fotmobLeagueId, page, final: true, teamMap });
      stats.fixtures += result.fixtures;
      stats.paired += result.paired;
      fetched.push({ ourLeagueId, fotmobLeagueId, ...result });
    }
  } catch (error) {
    if (!(error instanceof FotmobBlockedError)) throw error;
    stats.blocked = true;
    log(`[fotmob-sync] ${error.message}`);
  }

  // Second pass: clubs confirmed by the first pass let fixtures with odd names pair too
  // ("Wolves" vs "Wolverhampton Wanderers"). No extra requests.
  teamMap = await loadFotmobTeamMap();
  for (const entry of fetched) {
    const unpaired = entry.ours.filter((fixture) => !entry.pairedIds?.has(fixture.id));
    if (!unpaired.length) continue;
    const pairs = pairFixtures(unpaired, entry.theirs, teamMap)
      .map((pair) => ({ ...pair, fotmobLeagueId: entry.fotmobLeagueId, source: "league" }));
    await saveFotmobMatchPairs(pairs);
    stats.secondPass += pairs.length;
  }

  stats.backlogRemaining = Math.max(0, backlog.length - backlogPages);
  stats.mappedClubs = teamMap.toFotmob.size;
  log(`[fotmob-sync] Done.`, stats);
  return stats;
}

// For one-off lookups (admin xG fetch): pairs one league season if it hasn't been tried recently.
const onDemandTried = new Map();
export async function pairLeagueSeasonOnDemand(ourLeagueId, season) {
  const fotmobLeagueId = FOTMOB_LEAGUE_IDS.get(Number(ourLeagueId));
  if (!fotmobLeagueId) return false;
  const key = `${ourLeagueId}|${season}`;
  if (Date.now() - (onDemandTried.get(key) || 0) < ON_DEMAND_TTL_MS) return false;
  onDemandTried.set(key, Date.now());

  await ensureFotmobSchema();
  const teamMap = await loadFotmobTeamMap();
  const currentPage = await fetchLeaguePage(fotmobLeagueId);
  if (!currentPage) return false;
  const currentLabel = currentPage.details?.selectedSeason;
  const current = await pairPage({ ourLeagueId: Number(ourLeagueId), fotmobLeagueId, page: currentPage, final: false, teamMap });
  if (current.season === Number(season)) return true;

  // Our season may be labelled by its start or its end year on FotMob ("2026/2027" can be our 2027).
  const labels = (currentPage.allAvailableSeasons || []).filter((label) => label !== currentLabel
    && [Number(season), Number(season) - 1].includes(seasonYearFromFotmob(label)));
  for (const label of labels) {
    const page = await fetchLeaguePage(fotmobLeagueId, label);
    if (!page) continue;
    const result = await pairPage({ ourLeagueId: Number(ourLeagueId), fotmobLeagueId, page, final: true, teamMap });
    if (result.season === Number(season)) return true;
  }
  return false;
}
