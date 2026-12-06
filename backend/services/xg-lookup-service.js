// FotMob match data (team xG, ratings, lineups) for our fixtures.
// Our fixture -> FotMob match ID comes from fotmob_match_map (filled by fotmob-team-map-service from
// FotMob's league pages); the data itself comes from the FotMob match page.
import { parseExpectedGoalsValue } from "../lib/match-details-mapper.js";
import { fetchFotmobPage, FotmobBlockedError } from "../lib/fotmob-client.js";
import { FOTMOB_LEAGUE_IDS } from "../lib/fotmob-leagues.js";
import { nameScore } from "../lib/team-name-match.js";
import { getMatchesForXgLookup } from "../data-access.js";
import { getFotmobMatchPair, saveFotmobMatchPairs } from "../fotmob-data-access.js";
import { pairLeagueSeasonOnDemand } from "./fotmob-team-map-service.js";

function roundStat(value, digits) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(numeric * factor) / factor;
}

function playerStatValue(player, key) {
  for (const group of player?.stats || []) {
    const stats = group?.stats;
    if (!stats || typeof stats !== "object" || Array.isArray(stats)) {
      continue;
    }
    for (const entry of Object.values(stats)) {
      if (entry?.key === key) {
        return entry.stat?.value ?? null;
      }
    }
  }
  return null;
}

function compactFotmobPlayer(person, side, statsById) {
  const stats = statsById.get(Number(person?.id));
  const rating = roundStat(person?.performance?.rating ?? playerStatValue(stats, "rating_title"), 2);
  return {
    side,
    name: person?.name || stats?.name || null,
    shirt: person?.shirtNumber ?? stats?.shirtNumber ?? null,
    rating: rating != null && rating > 0 ? rating : null,
    minutes: roundStat(playerStatValue(stats, "minutes_played"), 0),
    goals: roundStat(playerStatValue(stats, "goals"), 0),
    assists: roundStat(playerStatValue(stats, "assists"), 0),
    xg: roundStat(playerStatValue(stats, "expected_goals"), 2),
    xgot: roundStat(playerStatValue(stats, "expected_goals_on_target_variant"), 2),
    xa: roundStat(playerStatValue(stats, "expected_assists"), 2),
    shots: roundStat(playerStatValue(stats, "total_shots"), 0),
  };
}

export function buildFotmobSnapshot(details, sourceId) {
  const lineup = details?.content?.lineup;
  const statsById = new Map(
    Object.values(details?.content?.playerStats || {})
      .filter((player) => player?.id != null)
      .map((player) => [Number(player.id), player]),
  );
  const xg = extractExpectedGoalsFromDetails(details);
  const players = ["home", "away"].flatMap((side) => {
    const team = side === "home" ? lineup?.homeTeam : lineup?.awayTeam;
    return [...(team?.starters || []), ...(team?.subs || [])]
      .map((person) => compactFotmobPlayer(person, side, statsById))
      .filter((person) => person.name);
  });

  if (!xg && players.length === 0) {
    return null;
  }

  return {
    sourceId: Number(sourceId) || null,
    fetchedAt: new Date().toISOString(),
    homeXg: xg?.home ?? null,
    awayXg: xg?.away ?? null,
    homeRating: roundStat(lineup?.homeTeam?.rating, 2),
    awayRating: roundStat(lineup?.awayTeam?.rating, 2),
    players,
  };
}

export function extractExpectedGoalsFromDetails(details) {
  const groups = [];
  const stats = details?.content?.stats;
  if (Array.isArray(stats)) {
    groups.push(...stats);
  }
  if (Array.isArray(stats?.stats)) {
    groups.push(...stats.stats);
  }
  if (Array.isArray(stats?.Periods?.All?.stats)) {
    groups.push(...stats.Periods.All.stats);
  }

  for (const group of groups) {
    for (const item of group?.stats || []) {
      const isXg = item?.key === "expected_goals" || /expected goals \(xg\)/i.test(item?.title || "");
      if (!isXg || !Array.isArray(item.stats) || item.stats.length < 2) {
        continue;
      }
      const home = parseExpectedGoalsValue(item.stats[0]);
      const away = parseExpectedGoalsValue(item.stats[1]);
      if (Number.isFinite(home) && Number.isFinite(away)) {
        return { home, away };
      }
    }
  }

  return null;
}

function fotmobPageTeams(page) {
  const general = page?.general;
  const headerTeams = page?.header?.teams;
  return {
    home: general?.homeTeam?.name ?? headerTeams?.[0]?.name ?? null,
    away: general?.awayTeam?.name ?? headerTeams?.[1]?.name ?? null,
    homeId: Number(general?.homeTeam?.id ?? headerTeams?.[0]?.id) || null,
    awayId: Number(general?.awayTeam?.id ?? headerTeams?.[1]?.id) || null,
  };
}

// Fetches one FotMob match page and turns it into our result shape. notFound marks answers that
// count towards the retry limit (FotMob has no such match, or no xG yet).
async function fetchFotmobMatchData(base, fotmobId) {
  const page = await fetchFotmobPage(`/match/${fotmobId}`);
  if (!page) {
    return { ...base, ok: false, notFound: true, error: "FotMob match page was not found" };
  }
  const teams = fotmobPageTeams(page);
  const fotmob = buildFotmobSnapshot(page, fotmobId);
  const xg = extractExpectedGoalsFromDetails(page);
  const result = {
    ...base,
    sourceId: fotmobId,
    sourceMatch: teams.home && teams.away ? `${teams.home} – ${teams.away}` : null,
    teams,
    fotmob,
  };
  if (!fotmob) {
    return { ...result, ok: false, notFound: true, error: "FotMob match has no stats yet" };
  }
  if (!xg) {
    return { ...result, ok: false, notFound: true, error: "FotMob match has no team xG yet" };
  }
  return { ...result, ok: true, home: xg.home, away: xg.away };
}

async function lookupMatchXg(localMatch) {
  const base = { source: "fotmob" };
  let pair = await getFotmobMatchPair(localMatch.fixtureId);
  if (!pair) {
    await pairLeagueSeasonOnDemand(localMatch.leagueId, localMatch.leagueSeason);
    pair = await getFotmobMatchPair(localMatch.fixtureId);
  }
  if (!pair) {
    return {
      ...base,
      ok: false,
      notFound: true,
      error: FOTMOB_LEAGUE_IDS.has(Number(localMatch.leagueId))
        ? "No FotMob match paired with this fixture"
        : "This league is not linked to FotMob; paste the FotMob match link instead",
    };
  }
  return fetchFotmobMatchData(base, Number(pair.fotmob_match_id));
}

export function parseFotmobMatchId(input) {
  const raw = String(input ?? "").trim();
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }
  const match = raw.match(/#(\d+)/) || raw.match(/\/match\/(\d+)/) || raw.match(/matchId=(\d+)/i);
  return match ? Number(match[1]) : null;
}

// Admin: fetch a fixture's data from a FotMob match the user picked. The pick is saved as a manual
// pair, which the automatic pairing never overrides.
export async function fetchFotmobMatchById(localMatchId, fotmobInput) {
  const fotmobId = parseFotmobMatchId(fotmobInput);
  if (!fotmobId) {
    return { matchId: Number(localMatchId), ok: false, error: "Could not read a FotMob match ID from that input" };
  }

  const [localMatch] = await getMatchesForXgLookup([localMatchId]);
  if (!localMatch) {
    return { matchId: Number(localMatchId), ok: false, error: "Match was not found" };
  }

  const base = {
    matchId: localMatch.fixtureId,
    homeTeamName: localMatch.homeTeamName,
    awayTeamName: localMatch.awayTeamName,
    source: "fotmob",
  };
  const result = await fetchFotmobMatchData(base, fotmobId);
  if (!result.teams) {
    return result;
  }

  const namesLookRight = nameScore(localMatch.homeTeamName, result.teams.home) > 0
    || nameScore(localMatch.awayTeamName, result.teams.away) > 0;
  await saveFotmobMatchPairs([{
    matchId: localMatch.fixtureId,
    fotmobMatchId: fotmobId,
    fotmobLeagueId: FOTMOB_LEAGUE_IDS.get(Number(localMatch.leagueId)) ?? null,
    homeFotmobId: result.teams.homeId,
    awayFotmobId: result.teams.awayId,
    confidence: namesLookRight ? 1 : 0.5,
    source: "manual",
  }]);
  return {
    ...result,
    warning: namesLookRight ? null : "FotMob team names look different, check this is the right match",
  };
}

export async function fetchExternalMatchXg(rawIds) {
  const requested = [...new Set(
    (rawIds === undefined || rawIds === null ? [] : Array.isArray(rawIds) ? rawIds : [rawIds])
      .map((id) => Number(id))
      .filter((id) => Number.isFinite(id) && id > 0),
  )];
  const matches = await getMatchesForXgLookup(requested);
  const foundIds = new Set(matches.map((match) => match.fixtureId));
  const results = requested
    .filter((id) => !foundIds.has(id))
    .map((id) => ({ matchId: id, ok: false, error: "Match was not found" }));

  for (const match of matches) {
    const names = { matchId: match.fixtureId, homeTeamName: match.homeTeamName, awayTeamName: match.awayTeamName };
    try {
      results.push({ ...names, ...(await lookupMatchXg(match)) });
    } catch (error) {
      results.push({
        ...names,
        ok: false,
        blocked: error instanceof FotmobBlockedError,
        error: error.message || "FotMob lookup failed",
      });
    }
  }

  return results;
}
