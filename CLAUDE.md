# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Generation Football (generationfootball.net): an Express + Handlebars site with football stats (xG, xPts, Elo, player ratings, transfers). Data comes from API-Football and FotMob and is stored in MySQL and JSON files.

## Safety first: the local env talks to the live DB

`.env` points `DB_HOST` at the LAN mini PC (192.168.0.150), which serves the live site.

- On a normal start, the server writes: schema checks (`ensureEloTables`), player-position rebuilds, and a refresh every 30 minutes. To browse locally, start it read-only:
  `GF_READONLY_STARTUP=1 PORT=3100 node --env-file-if-exists=.env backend/index.js`
- To verify a change, prefer read-only scratch scripts that import the services directly (`node --env-file=.env script.mjs` from the repo root).
- Ask before any schema change, DB write, admin POST, or `/api/*` job call.

## Commands

```bash
npm start                                   # node --env-file-if-exists=.env backend/index.js (port 3000)
npm test                                    # node --test (all tests/*.test.js)
node --test tests/table-core.test.js        # single test file
node --test --test-name-pattern="sort" tests/table-core.test.js   # single test by name
npm run build:css                           # compile all SCSS → CSS (commit both .scss and .css)
docker compose -f docker-compose.local.yml up --build   # local app with --watch (still uses .env DB)
```

The `migrate:*` and `backfill:*` npm scripts (in `scripts/`) write to the DB. Treat them as live operations.

`webpack.config.js` is stale (its entry `automatches.js` doesn't exist). There is no bundler: browser JS is served as-is.

## Architecture

**Server (`backend/`)**: ESM, Node 22. `backend/index.js` defines most page routes inline, sets up Handlebars, and on startup loads the catalog and builds the registry.
- `backend/config.js` is gitignored. Copy it from `config.example.js`. It exports the MySQL `pool`, `networkPath` (JSON data dir) and the API keys, all read from env.
- `backend/api/private.js` (`/api`, mounted with `localhostOnly`) holds the admin, refetch, import and FotMob job endpoints. `isLocalRequest` treats any request with the `X-GF-Proxied` header (set by Caddy) as public. `backend/api/public.js` holds public JSON endpoints.
- `backend/data-access.js` only re-exports `backend/db/*.js` (one module per table group). Shared DB helpers live in `backend/db/shared.js`.
- `backend/services/` holds the page-data assembly (players, teams, leagues, matches, predictions, elo, wiki, fotmob-*). `backend/lib/` holds pure helpers and domain logic (elo, match-rating, match-xg, prediction-model, seo, site-urls, fotmob-client).

**Two in-memory caches drive most pages:**
- **Catalog** (`backend/lib/catalog.js`, `setCatalog`): all players, teams and leagues from the DB, loaded at startup.
- **Registry** (`backend/services/registry-service.js`): the current season's matches for the tracked leagues, built from the league JSON files plus the DB match details. Stats are precomputed and memoized (`registry-stats.js`). It refreshes every 30 minutes and on `/api/reload-runtime-cache`. Matches outside the registry (old seasons) go into a separate bounded LRU via `ensureMatchInRegistry`, so page views never change registry stats. `getLeagueSeasonRegistry` serves past seasons.

**JSON data** (`DATA_PATH`, default `./data`, gitignored, a Docker volume in prod): `matches/`, `leagues/`, `players/`. League fixture files are named `{leagueID}_{season}.json`. Old unsuffixed `{id}.json` files are still read, but only for the season stored inside them (see `backend/lib/league-files.js`). `CURRENT_SEASON` and `defaultLeagues` live in `shared/defaults.js`.

**Frontend:** Handlebars views (`views/`, partials in `views/partials/`) plus browser ES modules served raw from `controllers/` (one per page), `components/`, `classes/` and `shared/`. An import map built in `backend/lib/asset-version.js` gives every module a cache-busting `?v=<hash>`. Use the `{{asset}}` helper for script/CSS URLs.

**Shared table system:** `shared/table/` (pure logic, used by both browser and Node), `shared/table-specs.js` (column specs for server-sorted tables: players, teams, transfers) and `components/table/` (UI). Any `<table data-dt>` is enhanced automatically. Read `docs/tables.md` before touching tables.

**Wiki:** markdown in `content/wiki/*.md` (gray-matter front matter), rendered by `backend/services/wiki-service.js`.

**FotMob:** the JSON API has returned 401 since Oct 2026. Use `backend/lib/fotmob-client.js` `fetchFotmobPage`, which parses the HTML `__NEXT_DATA__` and holds the shared rate limit and circuit breaker. Resolve seasons from fixture dates (`findSeasonByDateSpan`), never from FotMob's season label. Scheduled jobs run nightly from a Windows task: `scripts/run-import-and-update-matches.ps1` (exists only on the server), then `scripts/run-fotmob-nightly.ps1`, which call the localhost `/api/...` endpoints. Add new scheduled work there, not as in-app timers.

**Deploy:** `docker-compose.yml` runs app, MySQL, phpMyAdmin and Caddy. Caddy (`Caddyfile`) sits behind Cloudflare, blocks junk paths and bad bots, and sets `X-GF-Proxied`.

## Conventions

- **Adblock-safe names:** browser-served files and client-fetched `/api` paths must not contain `stat`, `stats`, `statistics`, `analytics`, `track`, `ads`, `banner` or `sponsor`. One blocked ES module breaks the whole page's import graph. Use neutral names (`metric`, `numbers`, `figures`). Server-only `backend/` files are exempt.
- Only these are publicly served: `css`, `images`, `controllers`, `components`, `classes`, `shared`, plus a short file allowlist in `backend/index.js`. Add new browser-loaded root files to that allowlist.
- Styling uses the `--gf-*` design tokens in `css/_tokens.scss`.
- Refetch buttons and admin features show only for local requests (`res.locals.isLocal`). This is intentional.

## Codebase graph (graphify)

A knowledge graph of this repo lives in `graphify-out/` (gitignored). For questions about architecture, data flow or where code lives, read `graphify-out/GRAPH_REPORT.md` before searching files. It doesn't cover `.handlebars` or `.scss`. If it looks out of date (missing files, old structure), say so and suggest re-running `/graphify`.
