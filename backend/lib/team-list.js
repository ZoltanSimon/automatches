import { Team } from "../../classes/team.js";

// Builds per-team stat lines from a list of fixtures. Pure: no I/O and no service
// imports, so the services and helpers that need it don't import each other.

export function findOrCreateTeam(teams, teamData) {
  let team = teams.find((t) => t.id === teamData.id);
  if (!team) {
    team = new Team(teamData);
    teams.push(team);
  }
  return team;
}

export function buildTeamList(data, { excludeFriendlies = false } = {}) {
  let teams = [];
  try {
    data.forEach((rawMatch) => {
      if (rawMatch != null) {
        if (!rawMatch.teams?.home || !rawMatch.teams?.away) {
          return;
        }

        const team1Data = rawMatch.teams.home;
        const team2Data = rawMatch.teams.away;

        const team1 = findOrCreateTeam(teams, team1Data);
        const team2 = findOrCreateTeam(teams, team2Data);

        const hasStatistics =
          Array.isArray(rawMatch.statistics) && rawMatch.statistics.length >= 2;

        const normalizedMatch = hasStatistics
          ? rawMatch
          : {
              ...rawMatch,
              score: {
                fulltime: {
                  home: rawMatch?.score?.fulltime?.home ?? rawMatch?.goals?.home ?? 0,
                  away: rawMatch?.score?.fulltime?.away ?? rawMatch?.goals?.away ?? 0,
                },
              },
              statistics: [{ statistics: [] }, { statistics: [] }],
            };

        if (normalizedMatch.statistics[0]) {
          team1.extractStats(normalizedMatch, 0, 1);
          team2.extractStats(normalizedMatch, 1, 0);
        }
      }
    });

    teams.forEach((team) => team.calculateStats({ excludeFriendlies }));
    return teams;
  } catch (error) {
    console.error("Failed to fetch and build team list:", error);
    return [];
  }
}
