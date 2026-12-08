import { buildTeamList } from "./json-reader.js";
import { allDBLeagues, allDBTeams } from "../lib/catalog.js";
import { allTeamMatches, getTeamEloMonthSummary, summarizeTeamElo } from "./matches-service.js";
import { Team } from "../../classes/team.js";
import { memoizeRegistryStat } from "./registry-stats.js";
import { isFriendlyCompetition, isNeutralVenue } from "../lib/elo.js";
import { defineColumns, queryRows, readState } from "../../shared/table/index.js";
import { TEAM_COLUMNS, resolveLegacyTeamKey, specValue } from "../../shared/table-specs.js";

// Top Teams is sorted and filtered on the server with the same functions and
// column spec the browser tables use (shared/table, shared/table-specs.js).
const TEAM_TABLE_COLUMNS = defineColumns(TEAM_COLUMNS).byKey;

function teamTableValue(team, key) {
  return specValue(team, TEAM_TABLE_COLUMNS[key]);
}

export function readTeamTableState(query = {}) {
  return readState(query, { prefix: "t", columns: TEAM_TABLE_COLUMNS, resolveLegacyKey: resolveLegacyTeamKey });
}

export function findOrCreateTeam(teams, teamData) {
  let team = teams.find((t) => t.id === teamData.id);
  if (!team) {
    team = new Team(teamData);
    teams.push(team);
  }
  return team;
}

function toStatsMatch(matchOrFixture) {
  if (matchOrFixture?.statistics?.length >= 2) {
    return matchOrFixture;
  }

  return {
    ...matchOrFixture,
    score: {
      fulltime: {
        home: matchOrFixture?.goals?.home ?? 0,
        away: matchOrFixture?.goals?.away ?? 0,
      },
    },
    statistics: [{ statistics: [] }, { statistics: [] }],
  };
}

function copyStats(stats) {
  return stats ? Object.assign(Object.create(Object.getPrototypeOf(stats)), stats) : stats;
}

export function copyTeam(team) {
  return Object.assign(Object.create(Object.getPrototypeOf(team)), team, {
    total: copyStats(team.total),
    perGame: copyStats(team.perGame),
    last5: copyStats(team.last5),
    last5PerGame: copyStats(team.last5PerGame),
    leagues: new Map(team.leagues),
    leagueBreakdown: [...(team.leagueBreakdown || [])],
    matches: [...team.matches],
    formArray: [...(team.formArray || [])],
  });
}

function getSharedTeams(
  registry,
  date,
  leagueIDs = [],
  teamID = null,
  includeGroupStageOnly = false,
  includeAllRounds = false,
  seasonByLeague = null,
) {
  const key = `teams:${JSON.stringify([
    date ?? null,
    [...leagueIDs].sort(),
    teamID,
    Boolean(includeGroupStageOnly),
    Boolean(includeAllRounds),
    seasonByLeague instanceof Map ? [...seasonByLeague] : null,
  ])}`;

  return memoizeRegistryStat(registry, key, () => buildTeamsFromRegistry(
    registry,
    date,
    leagueIDs,
    teamID,
    includeGroupStageOnly,
    includeAllRounds,
    seasonByLeague,
  ));
}

export function extractTeams(...args) {
  return getSharedTeams(...args).map(copyTeam);
}

// Shared across requests: read through getAllCompetitionTeam, which returns a copy.
// Friendlies only count in each team's per-competition breakdown, not in its overall stats.
export function getAllCompetitionTeamsByID(registry) {
  return memoizeRegistryStat(registry, "teams:all-competitions", () => new Map(
    buildTeamsFromRegistry(registry, null, [], null, false, true, null, { excludeFriendlies: true })
      .map((team) => [Number(team.id), team]),
  ));
}

export function getAllCompetitionTeam(registry, teamID) {
  const normalizedTeamID = Number(teamID);
  if (!Number.isFinite(normalizedTeamID)) {
    return null;
  }

  const team = getAllCompetitionTeamsByID(registry).get(normalizedTeamID);
  return team ? copyTeam(team) : null;
}

function buildTeamsFromRegistry(
  registry,
  date,
  leagueIDs,
  teamID,
  includeGroupStageOnly,
  includeAllRounds,
  seasonByLeague,
  teamListOptions = {},
) {
  const filterDate = date ? new Date(date) : new Date(2000, 0, 1);

  const completedMatches = registry.matches
    .filter(({ fixture }) => ["FT", "AET", "PEN"].includes(fixture.status.short))
    .map(toStatsMatch);

  const matches = completedMatches.filter((m) => {
    const inLeague = leagueIDs.length === 0 || leagueIDs.includes(m.league.id);
    const selectedSeason = seasonByLeague instanceof Map
      ? seasonByLeague.get(Number(m.league.id))
      : null;
    const inSeason = selectedSeason === null || selectedSeason === undefined
      ? true
      : Number(m.league?.season) === Number(selectedSeason);
    const afterDate = new Date(m.fixture.date) > filterDate;
    const roundName = (m.league?.round || "").toLowerCase();
    const isIncludedRound =
      teamID !== null
        ? true
        : includeAllRounds
          ? true
        : includeGroupStageOnly
          ? roundName.includes("league stage") || roundName.includes("group stage")
          : roundName.includes("regular season");
    // only include matches involving the specified team, if provided
    const normalizedTeamID = teamID === null ? null : Number(teamID);
    const homeID = Number(m.teams.home.id);
    const awayID = Number(m.teams.away.id);
    const hasTeam =
      normalizedTeamID === null ||
      homeID === normalizedTeamID ||
      awayID === normalizedTeamID;

    return inLeague && inSeason && afterDate && isIncludedRound && hasTeam;
  });

  return buildTeamList(matches, teamListOptions);
}

function attachClubElo(teams, eloByTeamId) {
  if (!Array.isArray(teams)) {
    return teams;
  }

  for (const team of teams) {
    const ratings = eloByTeamId instanceof Map
      ? eloByTeamId.get(Number(team.id))
      : null;
    const elo = Number(ratings?.club);
    team.elo = Number.isFinite(elo) ? Math.round(elo) : null;
  }

  return teams;
}

function compareTopTeams(a, b) {
  const pointsA = Number(a.last5?.points) || 0;
  const pointsB = Number(b.last5?.points) || 0;
  if (pointsA !== pointsB) {
    return pointsB - pointsA;
  }

  const eloA = Number(a.elo);
  const eloB = Number(b.elo);
  const aHasElo = Number.isFinite(eloA);
  const bHasElo = Number.isFinite(eloB);

  if (aHasElo && bHasElo && eloA !== eloB) {
    return eloB - eloA;
  }
  if (aHasElo !== bHasElo) {
    return aHasElo ? -1 : 1;
  }

  return String(a?.name || "").localeCompare(String(b?.name || ""));
}

// Teams in ranking order (recent form, Elo, name); `tableState` applies the
// table's sorts and filters on top (stable, so ties keep the ranking order).
export function getTopTeams(registry, leagues, options = {}) {
  const { tableState = null, eloByTeamId = null } = options;
  const leagueIds = Array.isArray(leagues)
    ? leagues.map((id) => Number(id)).filter(Number.isFinite)
    : [];

  const seasonByLeague = new Map(
    (Array.isArray(allDBLeagues) ? allDBLeagues : [])
      .map((league) => [Number(league.id), Number(league.season)]),
  );

  let thisToPTeams = extractTeams(registry, null, leagueIds, null, false, true, seasonByLeague);

  // Fallback when matches have missing/legacy season metadata.
  if (!thisToPTeams.length) {
    thisToPTeams = extractTeams(registry, null, leagueIds, null, false, true);
  }

  attachClubElo(thisToPTeams, eloByTeamId);
  thisToPTeams.sort(compareTopTeams);

  return tableState
    ? queryRows(thisToPTeams, tableState, { getValue: teamTableValue, columns: TEAM_TABLE_COLUMNS })
    : thisToPTeams;
}

// The teams table renders at most this many rows.
const TOP_TEAMS_LIMIT = 150;

export function getTopTeamsPageData(registry, selectedLeague = [], query = {}, eloByTeamId = null) {
  const tableState = readTeamTableState(query);
  const isDefaultView = !tableState.sorts.length && !Object.keys(tableState.filters).length;
  const teams = getTopTeams(registry, selectedLeague, { tableState, eloByTeamId });
  const total = isDefaultView ? teams.length : getTopTeams(registry, selectedLeague, { eloByTeamId }).length;

  return {
    teams: teams.slice(0, TOP_TEAMS_LIMIT),
    tableState,
    shownCount: Math.min(teams.length, TOP_TEAMS_LIMIT),
    totalCount: total,
  };
}

const ageGroupNationalSidePattern = /(?:^|\s)U\d{2}(?:\s|$)/i;

export function isAgeGroupNationalSide(name) {
  return ageGroupNationalSidePattern.test(String(name || "").trim());
}

export function getTeamById(teamID) {
  return allDBTeams.find((team) => Number(team.ID) === Number(teamID)) || null;
}

const HOME_STADIUM_SAMPLE_SIZE = 10;

function newestMatchesFirst(matches) {
  return [...matches].sort((a, b) => new Date(b.fixture.date) - new Date(a.fixture.date));
}

// Most used venue of the latest home matches, so one-off grounds don't win and a stadium move is picked up.
export function getTeamHomeStadium(matches, teamID) {
  const venueCounts = new Map();
  const recentHomeMatches = newestMatchesFirst(matches)
    .filter((match) => (
      Number(match.teams?.home?.id) === Number(teamID)
      && match.fixture?.venue?.name
      && !isNeutralVenue(match, match.league, match.league?.round)
    ))
    .slice(0, HOME_STADIUM_SAMPLE_SIZE);

  for (const match of recentHomeMatches) {
    const venue = match.fixture.venue.name;
    venueCounts.set(venue, (venueCounts.get(venue) || 0) + 1);
  }

  let stadium = null;
  let stadiumCount = 0;
  for (const [venue, count] of venueCounts) {
    if (count > stadiumCount) {
      stadium = venue;
      stadiumCount = count;
    }
  }

  return stadium;
}

export function getTeamManager(matches, teamID) {
  for (const match of newestMatchesFirst(matches)) {
    const lineups = Array.isArray(match.lineups) ? match.lineups : [];
    const lineup = lineups.find((entry) => Number(entry?.team?.id) === Number(teamID));
    if (lineup?.coach?.name) {
      return lineup.coach.name;
    }
  }

  return null;
}

// Teams have no country of their own, so use their domestic competitions, leagues before cups.
export function getTeamNation(matches) {
  const domesticCompetitions = newestMatchesFirst(matches)
    .map((match) => allDBLeagues.find((league) => Number(league.id) === Number(match.league?.id)))
    .filter((league) => Number(league?.nation));
  const competition = domesticCompetitions.find((league) => league.type === "league") ?? domesticCompetitions[0];

  return competition ? getTeamById(competition.nation) : null;
}

export async function getTeamPageData(registry, teamID) {
  const selectedTeamID = Number(teamID);
  const allCompetitionTeam = getAllCompetitionTeam(registry, selectedTeamID);
  let teamStats = allCompetitionTeam ? [allCompetitionTeam] : [];
  const matches = (await allTeamMatches(registry, selectedTeamID, null, false))
    .sort((a, b) => new Date(a.fixture.date) - new Date(b.fixture.date));

  if (!teamStats.length && matches.length) {
    const fallbackTeamList = buildTeamList(matches, { excludeFriendlies: true });
    teamStats = fallbackTeamList.filter((team) => Number(team.id) === selectedTeamID);
    console.log(`team stats fallback used for team ${selectedTeamID}, matches: ${matches.length}`);
  }

  if (!teamStats.length) {
    return { matches, teamStats: [] };
  }

  nameTeamCompetitions(teamStats[0]);

  return { matches, teamStats };
}

function withLeagueName(league) {
  const leagueFromDb = allDBLeagues.find((dbLeague) => Number(dbLeague.id) === Number(league.id));

  return {
    ...league,
    name: league.name || leagueFromDb?.name || `Competition ${league.id}`,
  };
}

// Turns a team's leagues into a named list (friendlies left out) and sorts its per-competition breakdown, most played first.
export function nameTeamCompetitions(team) {
  team.leagues = [...team.leagues.values()]
    .map(withLeagueName)
    .filter((league) => !isFriendlyCompetition(league));
  team.leagueBreakdown = (team.leagueBreakdown || [])
    .map(withLeagueName)
    .sort((a, b) => isFriendlyCompetition(a) - isFriendlyCompetition(b) || b.played - a.played);
  return team;
}

function parseShowAllPlayerStats(allStatsQuery) {
  const value = String(allStatsQuery || "").trim().toLowerCase();
  return value === "1" || value === "true";
}

export async function getTeamRouteData(registry, teamID, allStatsQuery) {
  const { getMatchEloRowsByIds, getSquadFromDb } = await import("../data-access.js");
  const { getTeamPlayerList } = await import("./players-service.js");
  const { eloScopeFromTeam } = await import("../lib/elo.js");

  const { matches, teamStats } = await getTeamPageData(registry, teamID);
  if (teamStats.length) {
    const newestFirst = [...teamStats[0].matches].sort((a, b) => new Date(b.date) - new Date(a.date));
    // The Elo rows of the stats table leave friendlies out, like the rest of the team's stats.
    const competitiveNewestFirst = newestFirst.filter((match) =>
      !isFriendlyCompetition({ id: match.leagueId, name: match.league }));
    const eloByMatchId = await getMatchEloRowsByIds(competitiveNewestFirst.map((match) => match.id));
    const now = new Date();
    const nextMatch = matches.find(({ fixture }) =>
      ["NS", "TBD"].includes(fixture.status?.short) && new Date(fixture.date) >= now);
    Object.assign(
      teamStats[0],
      summarizeTeamElo(competitiveNewestFirst, teamStats[0].id, eloByMatchId),
      {
        lastPlayedDate: newestFirst[0]?.date ?? null,
        nextMatchDate: nextMatch?.fixture.date ?? null,
      },
    );
  }
  const { squad: savedSquad, squadUpdatedAt, transferUpdatedAt } = await getSquadFromDb(teamID);
  const showAllPlayerStats = parseShowAllPlayerStats(allStatsQuery);

  const latestMatch = matches.length ? matches[matches.length - 1] : null;
  const latestLeagueID = Number(latestMatch?.league?.id);
  const selectedPlayerStatsLeague = Number.isFinite(latestLeagueID)
    ? latestLeagueID
    : null;
  const selectedPlayerStatsLeagueName = selectedPlayerStatsLeague !== null
    ? (allDBLeagues.find((league) => Number(league.id) === selectedPlayerStatsLeague)?.name || `Competition ${selectedPlayerStatsLeague}`)
    : "All competitions";

  const playerLeagueFilter = !showAllPlayerStats && selectedPlayerStatsLeague !== null
    ? [selectedPlayerStatsLeague]
    : [];

  const teamPlayers = getTeamPlayerList(
    registry,
    teamID,
    savedSquad,
    100,
    playerLeagueFilter,
  );

  // Everyone level on most goals for this team across all competitions, from the current squad when it is saved.
  const squadPlayers = getTeamPlayerList(registry, teamID, savedSquad, 1000, []);
  const topGoals = Math.max(0, ...squadPlayers.map((player) => Number(player.goals) || 0));
  const teamTopScorers = topGoals > 0
    ? squadPlayers.filter((player) => Number(player.goals) === topGoals)
    : [];

  const team = getTeamById(teamID);
  const eloScope = eloScopeFromTeam(team);
  const eloMonthChange = await getTeamEloMonthSummary(teamID, eloScope);

  return {
    matches,
    teamStats,
    teamPlayers,
    showAllPlayerStats,
    selectedPlayerStatsLeague,
    selectedPlayerStatsLeagueName,
    squadUpdatedAt,
    transferUpdatedAt,
    eloMonthChange,
    teamStadium: getTeamHomeStadium(matches, teamID),
    teamManager: getTeamManager(matches, teamID),
    teamNation: eloScope === "nt" ? null : getTeamNation(matches),
    teamTopScorers,
    topGoals,
    isNationalTeam: eloScope === "nt",
  };
}