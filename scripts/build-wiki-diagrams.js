// Generates the explanatory SVG diagrams used by the wiki (images/wiki/*.svg).
// Numbers come from the site's own model code, so the pictures always agree
// with what the site calculates. Run: npm run build:wiki-diagrams
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { calculateXPts, poissonProbability } from "../backend/services/poisson-model.js";
import {
  HOME_ADVANTAGE,
  IMPORTANCE_K,
  expectedHomeScore,
  goalDifferenceIndex,
} from "../backend/lib/elo.js";
import { MIN_RATED_MINUTES } from "../backend/lib/match-rating.js";
import { MIN_ROLE_SHARE, MIN_ROLE_STARTS, SEASON_DECAY } from "../backend/lib/player-position-profile.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "../images/wiki");

// Site palette (css/_tokens.scss).
const C = {
  red: "#E63946",
  blue: "#457B9D",
  darkBlue: "#1D3557",
  lightBlue: "#A8DADC",
  lightest: "#F1FAEE",
  green: "#279B65",
  darkGreen: "#1B6A45",
  text: "#101D30",
  muted: "#4A5A70",
  grid: "#D5E3EA",
  white: "#FFFFFF",
  yellow: "#FFEB3B",
  orange: "#FF9800",
  ratingRed: "#F44336",
  pitch: "#2E8B57",
  pitchStripe: "#33975F",
};
const FONT = "'Source Sans 3', 'Segoe UI', Arial, sans-serif";

const esc = (value) => String(value).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]);
const fmt = (value, digits = 1) => Number(value).toFixed(digits);
const pct = (value, digits = 1) => `${(value * 100).toFixed(digits)}%`;

function svg({ width, height, title, desc, body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="t d" font-family="${FONT}">
  <title id="t">${esc(title)}</title>
  <desc id="d">${esc(desc)}</desc>
  <rect width="${width}" height="${height}" fill="${C.white}"/>
${body}
</svg>
`;
}

function text(x, y, content, { size = 16, weight = 400, fill = C.text, anchor = "start", extra = "" } = {}) {
  return `  <text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${extra ? ` ${extra}` : ""}>${esc(content)}</text>`;
}

function heading(content, sub) {
  return [text(32, 40, content, { size: 24, weight: 700, fill: C.darkBlue }), sub ? text(32, 64, sub, { size: 16, fill: C.muted }) : ""].join("\n");
}

// ---------------------------------------------------------------------------
// Expected points: Poisson scoreline grid
// ---------------------------------------------------------------------------
function expectedPointsGrid() {
  const homeXg = 1.8;
  const awayXg = 0.9;
  const max = 6;
  const result = calculateXPts(homeXg, awayXg, max);
  const away = calculateXPts(awayXg, homeXg, max);
  const cell = 42;
  const x0 = 92;
  const y0 = 128;
  const probabilities = [];
  for (let h = 0; h <= max; h += 1) {
    for (let a = 0; a <= max; a += 1) probabilities.push({ h, a, p: poissonProbability(h, homeXg) * poissonProbability(a, awayXg) });
  }
  const pMax = Math.max(...probabilities.map((item) => item.p));
  const cells = probabilities.map(({ h, a, p }) => {
    const colour = h > a ? C.green : h === a ? C.blue : C.red;
    const opacity = 0.1 + 0.9 * (p / pMax);
    const x = x0 + a * cell;
    const y = y0 + h * cell;
    const label = p >= 0.0005 ? fmt(p * 100) : "0";
    return [
      `  <rect x="${x}" y="${y}" width="${cell - 2}" height="${cell - 2}" rx="4" fill="${colour}" fill-opacity="${fmt(opacity, 2)}"/>`,
      text(x + (cell - 2) / 2, y + cell / 2 + 4, label, { size: 13, weight: 600, anchor: "middle", fill: opacity > 0.55 ? C.white : C.text }),
    ].join("\n");
  });
  const axis = [];
  for (let i = 0; i <= max; i += 1) {
    axis.push(text(x0 + i * cell + (cell - 2) / 2, y0 - 10, i, { size: 14, weight: 700, anchor: "middle", fill: C.darkBlue }));
    axis.push(text(x0 - 12, y0 + i * cell + cell / 2 + 4, i, { size: 14, weight: 700, anchor: "end", fill: C.darkBlue }));
  }
  axis.push(text(x0 + (7 * cell) / 2, y0 - 32, `Away goals (xG ${awayXg})`, { size: 15, weight: 600, anchor: "middle", fill: C.muted }));
  axis.push(text(36, y0 + (7 * cell) / 2, `Home goals (xG ${homeXg})`, { size: 15, weight: 600, anchor: "middle", fill: C.muted, extra: `transform="rotate(-90 36 ${y0 + (7 * cell) / 2})"` }));

  const px = 440;
  const barMax = 300;
  const rows = [
    ["Home win", result.winProb, C.green],
    ["Draw", result.drawProb, C.blue],
    ["Away win", result.lossProb, C.red],
  ];
  const bars = rows.map(([label, p, colour], index) => {
    const y = 128 + index * 52;
    return [
      text(px, y, label, { size: 16, weight: 600 }),
      `  <rect x="${px}" y="${y + 8}" width="${barMax}" height="18" rx="4" fill="${C.lightest}"/>`,
      `  <rect x="${px}" y="${y + 8}" width="${fmt(barMax * p, 1)}" height="18" rx="4" fill="${colour}"/>`,
      text(px + barMax + 10, y + 23, pct(p), { size: 16, weight: 700 }),
    ].join("\n");
  });
  const formula = [
    `  <rect x="${px - 12}" y="296" width="356" height="112" rx="8" fill="${C.lightest}" stroke="${C.lightBlue}"/>`,
    text(px, 324, "Home xPts", { size: 15, weight: 700, fill: C.muted }),
    text(px, 348, `3 × ${fmt(result.winProb, 3)} + 1 × ${fmt(result.drawProb, 3)} = ${fmt(result.xPts, 2)}`, { size: 18, weight: 700, fill: C.darkBlue }),
    text(px, 376, "Away xPts", { size: 15, weight: 700, fill: C.muted }),
    text(px, 398, `3 × ${fmt(away.winProb, 3)} + 1 × ${fmt(away.drawProb, 3)} = ${fmt(away.xPts, 2)}`, { size: 18, weight: 700, fill: C.darkBlue }),
  ];

  return svg({
    width: 800,
    height: 450,
    title: "Expected points from a scoreline grid",
    desc: `Probability of every scoreline from 0-0 to 6-6 when the home side has ${homeXg} xG and the away side ${awayXg} xG. Green cells are home wins (${pct(result.winProb)} in total), blue cells draws (${pct(result.drawProb)}) and red cells away wins (${pct(result.lossProb)}). Home expected points are ${fmt(result.xPts, 2)}, away expected points ${fmt(away.xPts, 2)}.`,
    body: [
      heading("Every scoreline, weighted by chance quality", `Probability of each result (%) for a match with xG ${homeXg} vs ${awayXg}`),
      ...axis,
      ...cells,
      ...bars,
      ...formula,
    ].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Elo: expected score curve
// ---------------------------------------------------------------------------
function eloExpectedCurve() {
  const left = 90;
  const right = 760;
  const top = 96;
  const bottom = 380;
  const xFor = (diff) => left + ((diff + 400) / 800) * (right - left);
  const yFor = (score) => bottom - score * (bottom - top);
  const points = [];
  for (let diff = -400; diff <= 400; diff += 10) points.push(`${fmt(xFor(diff))},${fmt(yFor(expectedHomeScore(diff, 0, 0)))}`);

  const grid = [];
  for (let diff = -400; diff <= 400; diff += 100) {
    grid.push(`  <line x1="${xFor(diff)}" y1="${top}" x2="${xFor(diff)}" y2="${bottom}" stroke="${C.grid}"/>`);
    grid.push(text(xFor(diff), bottom + 22, diff > 0 ? `+${diff}` : diff, { size: 14, anchor: "middle", fill: C.muted }));
  }
  for (const score of [0, 0.25, 0.5, 0.75, 1]) {
    grid.push(`  <line x1="${left}" y1="${yFor(score)}" x2="${right}" y2="${yFor(score)}" stroke="${C.grid}"/>`);
    grid.push(text(left - 10, yFor(score) + 5, fmt(score, 2), { size: 14, anchor: "end", fill: C.muted }));
  }

  const evenScore = expectedHomeScore(1500, 1500, HOME_ADVANTAGE);
  const markers = [
    { diff: 0, score: 0.5, label: "Equal ratings, neutral venue: 0.50", dx: 12, dy: 36, colour: C.blue },
    { diff: HOME_ADVANTAGE, score: evenScore, label: `Equal ratings, at home (+${HOME_ADVANTAGE}): ${fmt(evenScore, 2)}`, dx: 14, dy: 34, colour: C.green },
    { diff: 200, score: expectedHomeScore(1700, 1500, 0), label: `200 points stronger: ${fmt(expectedHomeScore(1700, 1500, 0), 2)}`, dx: 14, dy: 30, colour: C.darkBlue },
  ].map(({ diff, score, label, dx, dy, colour }) => [
    `  <circle cx="${fmt(xFor(diff))}" cy="${fmt(yFor(score))}" r="7" fill="${colour}" stroke="${C.white}" stroke-width="2"/>`,
    text(fmt(xFor(diff) + dx), fmt(yFor(score) + dy), label, { size: 15, weight: 700, fill: colour }),
  ].join("\n"));

  return svg({
    width: 800,
    height: 440,
    title: "Elo expected score by rating difference",
    desc: `An S-shaped curve. With equal ratings at a neutral venue a team's expected score is 0.50. The ${HOME_ADVANTAGE}-point home advantage lifts it to ${fmt(evenScore, 2)}, and a 200-point edge gives about ${fmt(expectedHomeScore(1700, 1500, 0), 2)}.`,
    body: [
      heading("Expected score before kick-off", "1 = win, 0.5 = draw, 0 = loss. The gap includes home advantage."),
      ...grid,
      `  <polyline points="${points.join(" ")}" fill="none" stroke="${C.darkBlue}" stroke-width="4" stroke-linejoin="round"/>`,
      ...markers,
      text((left + right) / 2, 430, "Rating difference (team − opponent, after home advantage)", { size: 15, weight: 600, anchor: "middle", fill: C.muted }),
    ].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Elo: K-factor and margin multiplier
// ---------------------------------------------------------------------------
function eloKFactor() {
  const rows = [
    ["Friendlies", IMPORTANCE_K.friendly],
    ["League and domestic cup matches", IMPORTANCE_K.domestic],
    ["Qualifiers, Champions League, Europa League…", IMPORTANCE_K.qualifier_or_major_club],
    ["World Cup, Euros, Copa América, AFCON, Asian Cup", IMPORTANCE_K.major_nt],
    ["World Cup final", IMPORTANCE_K.wc_final],
  ];
  const labelX = 32;
  const barX = 420;
  const barMax = 300;
  const body = rows.map(([label, k], index) => {
    const y = 104 + index * 50;
    const width = (k / 60) * barMax;
    return [
      text(labelX, y + 19, label, { size: 16, weight: 600 }),
      `  <rect x="${barX}" y="${y}" width="${barMax}" height="28" rx="5" fill="${C.lightest}"/>`,
      `  <rect x="${barX}" y="${y}" width="${fmt(width)}" height="28" rx="5" fill="${index === rows.length - 1 ? C.green : C.blue}"/>`,
      text(barX + width - 10, y + 20, `K = ${k}`, { size: 15, weight: 700, anchor: "end", fill: C.white }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 370,
    title: "Elo K-factor by match importance",
    desc: `How far one result can move a rating: K ${IMPORTANCE_K.friendly} for friendlies, ${IMPORTANCE_K.domestic} for domestic matches, ${IMPORTANCE_K.qualifier_or_major_club} for qualifiers and major club competitions, ${IMPORTANCE_K.major_nt} for major national-team tournaments and ${IMPORTANCE_K.wc_final} for the World Cup final.`,
    body: [heading("Bigger matches move ratings further", "K-factor: the most a single result can shift a rating, before the margin bonus"), ...body].join("\n"),
  });
}

function eloMargin() {
  const margins = [1, 2, 3, 4, 5, 6];
  const left = 110;
  const baseY = 300;
  const scale = 100;
  const barWidth = 70;
  const gap = 34;
  const body = margins.map((margin, index) => {
    const value = goalDifferenceIndex(margin, 0);
    const x = left + index * (barWidth + gap);
    const height = value * scale;
    return [
      `  <rect x="${x}" y="${baseY - height}" width="${barWidth}" height="${height}" rx="5" fill="${margin <= 1 ? C.lightBlue : C.blue}"/>`,
      text(x + barWidth / 2, baseY - height - 10, `×${value % 1 === 0 ? value.toFixed(0) : value.toString()}`, { size: 17, weight: 700, anchor: "middle", fill: C.darkBlue }),
      text(x + barWidth / 2, baseY + 24, margin === 1 ? "Draw or 1" : `${margin}`, { size: 15, weight: 600, anchor: "middle", fill: C.muted }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 360,
    title: "Elo margin-of-victory multiplier",
    desc: "A draw or one-goal win multiplies the rating change by 1, a two-goal win by 1.5, and wider margins by (11 + goal difference) / 8: 1.75 for three goals, 1.875 for four, 2 for five.",
    body: [
      heading("Wider wins count a little more", "Multiplier applied to the rating change, by goal difference"),
      `  <line x1="${left - 20}" y1="${baseY}" x2="${left + margins.length * (barWidth + gap)}" y2="${baseY}" stroke="${C.darkBlue}" stroke-width="2"/>`,
      ...body,
      text(400, 350, "Goal difference", { size: 15, weight: 600, anchor: "middle", fill: C.muted }),
    ].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Average team rating: who counts
// ---------------------------------------------------------------------------
function teamRatingMinutes() {
  const players = [
    { label: "Goalkeeper", minutes: 90, rating: 7.0 },
    { label: "Centre-back", minutes: 90, rating: 7.4 },
    { label: "Midfielder (subbed off)", minutes: 64, rating: 6.6 },
    { label: "Substitute on 64'", minutes: 26, rating: 6.8 },
    { label: "Substitute on 81'", minutes: 9, rating: 8.6 },
    { label: "Substitute on 88'", minutes: 2, rating: 6.0 },
  ];
  const left = 260;
  const right = 650;
  const top = 108;
  const rowHeight = 40;
  const xFor = (minutes) => left + (minutes / 90) * (right - left);
  const counted = players.filter((player) => player.minutes >= MIN_RATED_MINUTES);
  const average = counted.reduce((sum, player) => sum + player.rating, 0) / counted.length;
  const rows = players.map((player, index) => {
    const y = top + index * rowHeight;
    const counts = player.minutes >= MIN_RATED_MINUTES;
    return [
      text(32, y + 20, player.label, { size: 16, weight: 600, fill: counts ? C.text : C.muted }),
      `  <rect x="${left}" y="${y + 4}" width="${fmt(xFor(player.minutes) - left)}" height="24" rx="4" fill="${counts ? C.blue : C.grid}"/>`,
      text(fmt(xFor(player.minutes) + 8), y + 22, `${player.minutes}'`, { size: 14, weight: 600, fill: C.muted }),
      `  <rect x="720" y="${y + 2}" width="48" height="28" rx="5" fill="${counts ? C.darkBlue : C.white}" stroke="${counts ? C.darkBlue : C.grid}"/>`,
      text(744, y + 22, fmt(player.rating), { size: 16, weight: 700, anchor: "middle", fill: counts ? C.white : C.muted, extra: counts ? "" : 'text-decoration="line-through"' }),
    ].join("\n");
  });
  const cutX = xFor(MIN_RATED_MINUTES);
  const bottom = top + players.length * rowHeight;
  return svg({
    width: 800,
    height: 440,
    title: "Which player ratings count towards the team rating",
    desc: `Only players with at least ${MIN_RATED_MINUTES} minutes count. In this example four players qualify and their ratings average ${fmt(average, 2)}. Two late substitutes with 9 and 2 minutes are left out, including one rated 8.6.`,
    body: [
      heading(`Only players with ${MIN_RATED_MINUTES}+ minutes count`, "Minutes played and match rating for six of a team's players"),
      `  <line x1="${cutX}" y1="${top - 10}" x2="${cutX}" y2="${bottom + 4}" stroke="${C.red}" stroke-width="2" stroke-dasharray="6 5"/>`,
      text(cutX, top - 16, `${MIN_RATED_MINUTES} minutes`, { size: 14, weight: 700, anchor: "middle", fill: C.red }),
      ...rows,
      `  <rect x="32" y="${bottom + 22}" width="736" height="52" rx="8" fill="${C.lightest}" stroke="${C.lightBlue}"/>`,
      text(48, bottom + 54, `Team rating for this match: (${counted.map((player) => fmt(player.rating)).join(" + ")}) ÷ ${counted.length} = ${fmt(average, 2)}`, { size: 18, weight: 700, fill: C.darkBlue }),
    ].join("\n"),
  });
}

function ratingScale() {
  const bands = [
    { label: "Below 5", colour: C.ratingRed, ink: C.white },
    { label: "5.0 – 5.9", colour: C.orange, ink: C.white },
    { label: "6.0 – 6.9", colour: C.yellow, ink: C.text },
    { label: "7.0 – 7.9", colour: C.green, ink: C.white },
    { label: "8.0 and up", colour: C.darkGreen, ink: C.white },
  ];
  const width = 148;
  const body = bands.map((band, index) => {
    const x = 32 + index * width;
    return [
      `  <rect x="${x}" y="84" width="${width - 6}" height="48" rx="6" fill="${band.colour}"/>`,
      text(x + (width - 6) / 2, 114, band.label, { size: 17, weight: 700, anchor: "middle", fill: band.ink }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 160,
    title: "Rating colour scale",
    desc: "Ratings are coloured red below 5, orange from 5, yellow from 6, green from 7 and dark green from 8.",
    body: [heading("How ratings are coloured", "The same scale is used for players and teams"), ...body].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Player positions: roles on the pitch, season weighting
// ---------------------------------------------------------------------------
function pitchBase(width, height, x0, y0, pw, ph) {
  const stripes = [];
  for (let i = 0; i < 10; i += 1) {
    if (i % 2 === 0) stripes.push(`  <rect x="${x0 + (i * pw) / 10}" y="${y0}" width="${pw / 10}" height="${ph}" fill="${C.pitchStripe}"/>`);
  }
  const line = `stroke="${C.white}" stroke-opacity="0.85" stroke-width="2" fill="none"`;
  const boxDepth = pw * 0.157;
  const boxHeight = ph * 0.593;
  const sixDepth = pw * 0.052;
  const sixHeight = ph * 0.27;
  return [
    `  <rect x="${x0}" y="${y0}" width="${pw}" height="${ph}" rx="6" fill="${C.pitch}"/>`,
    ...stripes,
    `  <rect x="${x0}" y="${y0}" width="${pw}" height="${ph}" rx="6" ${line}/>`,
    `  <line x1="${x0 + pw / 2}" y1="${y0}" x2="${x0 + pw / 2}" y2="${y0 + ph}" ${line}/>`,
    `  <circle cx="${x0 + pw / 2}" cy="${y0 + ph / 2}" r="${ph * 0.135}" ${line}/>`,
    `  <rect x="${x0}" y="${y0 + (ph - boxHeight) / 2}" width="${boxDepth}" height="${boxHeight}" ${line}/>`,
    `  <rect x="${x0 + pw - boxDepth}" y="${y0 + (ph - boxHeight) / 2}" width="${boxDepth}" height="${boxHeight}" ${line}/>`,
    `  <rect x="${x0}" y="${y0 + (ph - sixHeight) / 2}" width="${sixDepth}" height="${sixHeight}" ${line}/>`,
    `  <rect x="${x0 + pw - sixDepth}" y="${y0 + (ph - sixHeight) / 2}" width="${sixDepth}" height="${sixHeight}" ${line}/>`,
  ].join("\n");
}

function positionsPitch() {
  const x0 = 32;
  const y0 = 84;
  const pw = 736;
  const ph = 340;
  // Attacking to the right, so a player's right-hand side is the bottom edge.
  const roles = [
    ["GK", "Goalkeeper", 0.05, 0.5],
    ["CB", "Centre back", 0.2, 0.5],
    ["LB", "Left back", 0.23, 0.17],
    ["RB", "Right back", 0.23, 0.82],
    ["LWB", "Left wing back", 0.36, 0.12],
    ["RWB", "Right wing back", 0.36, 0.84],
    ["DM", "Defensive mid", 0.36, 0.5],
    ["CM", "Central mid", 0.5, 0.5],
    ["LM", "Left mid", 0.53, 0.2],
    ["RM", "Right mid", 0.53, 0.8],
    ["AM", "Attacking mid", 0.65, 0.5],
    ["LW", "Left winger", 0.75, 0.17],
    ["RW", "Right winger", 0.75, 0.83],
    ["ST", "Striker", 0.86, 0.5],
  ];
  const chips = roles.map(([code, name, fx, fy]) => {
    const cx = x0 + fx * pw;
    const cy = y0 + fy * ph;
    return [
      `  <circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="21" fill="${C.darkBlue}" stroke="${C.white}" stroke-width="2"/>`,
      text(fmt(cx), fmt(cy + 5), code, { size: code.length > 2 ? 13 : 15, weight: 700, anchor: "middle", fill: C.white }),
      text(fmt(cx), fmt(cy + 38), name, { size: 12, weight: 700, anchor: "middle", fill: C.white, extra: `stroke="${C.darkBlue}" stroke-width="3" stroke-opacity="0.55" paint-order="stroke"` }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 450,
    title: "The fourteen player roles on the pitch",
    desc: "A pitch with the team attacking to the right. From the goal outwards: GK, then CB with LB and RB either side, LWB and RWB wider and further up, DM, CM with LM and RM, AM, LW and RW on the wings, and ST up front.",
    body: [
      heading("Fourteen roles, from goalkeeper to striker", "Team attacking left to right, so the right-sided roles sit at the bottom"),
      pitchBase(800, 450, x0, y0, pw, ph),
      `  <path d="M ${x0 + pw - 70} ${y0 - 14} l 50 0 m -10 -6 l 10 6 l -10 6" stroke="${C.green}" stroke-width="3" fill="none"/>`,
      text(x0 + pw - 80, y0 - 9, "Attack", { size: 14, weight: 700, anchor: "end", fill: C.green }),
      ...chips,
    ].join("\n"),
  });
}

function seasonWeights() {
  const seasons = ["This season", "Last season", "2 seasons ago", "3 seasons ago", "4 seasons ago"];
  const left = 200;
  const barMax = 360;
  const body = seasons.map((label, index) => {
    const weight = SEASON_DECAY ** index;
    const y = 100 + index * 46;
    const fraction = ["1", "½", "¼", "⅛", "1/16"][index];
    return [
      text(32, y + 20, label, { size: 16, weight: 600 }),
      `  <rect x="${left}" y="${y}" width="${barMax}" height="28" rx="5" fill="${C.lightest}"/>`,
      `  <rect x="${left}" y="${y}" width="${fmt(barMax * weight)}" height="28" rx="5" fill="${index === 0 ? C.green : C.blue}"/>`,
      text(left + barMax + 14, y + 20, `× ${fraction}`, { size: 17, weight: 700, fill: C.darkBlue }),
      text(768, y + 20, `10 starts = ${fmt(10 * weight, weight < 0.1 ? 2 : weight < 1 ? 1 : 0)}`, { size: 15, anchor: "end", fill: C.muted }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 350,
    title: "How much a start counts, by season",
    desc: "A start this season counts in full, last season half, two seasons ago a quarter, three seasons ago an eighth and four seasons ago a sixteenth. Ten starts in each season are worth 10, 5, 2.5, 1.25 and 0.63 weighted starts.",
    body: [heading("Recent seasons count more", "Each season back halves the weight of a start (seasons run July to June)"), ...body].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Card images for the icon and abbreviation articles
// ---------------------------------------------------------------------------
function statIconsHeader() {
  const ball = (fill, ink) => `<circle cx="12" cy="12" r="9.4" fill="${fill}"/><g fill="${ink}"><polygon points="12,8.4 15.424,10.888 14.116,14.912 9.884,14.912 8.576,10.888"/><polygon points="14.351,8.764 13.043,4.739 16.467,2.251 19.891,4.739 18.583,8.764" clip-path="url(#ball)"/><polygon points="15.804,13.236 19.228,10.749 22.652,13.236 21.344,17.261 17.112,17.261" clip-path="url(#ball)"/><polygon points="12,16 15.424,18.488 14.116,22.512 9.884,22.512 8.576,18.488" clip-path="url(#ball)"/><polygon points="8.196,13.236 6.888,17.261 2.656,17.261 1.348,13.236 4.772,10.749" clip-path="url(#ball)"/><polygon points="9.649,8.764 5.417,8.764 4.109,4.739 7.533,2.251 10.957,4.739" clip-path="url(#ball)"/></g>`;
  const boot = (fill) => `<path fill="${fill}" d="m15.9 19.05 2.3 2.05-3.7.8-.75-.8zM11.49 2v1.5l2.9 1.35h2.9l1.5 8.6-.01.01 2.2 6.5-1.5 1.45L5.0 6.9 8.7 2zm.75 13.5 2.2 2.05-3.6.75-.75-.75zM8.6 11.85l2.2 2.2-3.7.65-.7-.7zm7.9.32h-3.4l2.1 2.1h1.7zM5.05 8.3l2.2 2.2-3.6.6-.75-.7zm10.7 0H9.3l2.1 2.1h4.75z"/>`;
  const star = (fill) => `<path fill="${fill}" d="M12 2.5 14.7 9.3 22 9.9 16.4 14.6 18.2 21.8 12 17.9 5.8 21.8 7.6 14.6 2 9.9 9.3 9.3z"/>`;
  const shirt = (stroke) => `<g fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round" transform="translate(-6.8 -9) scale(1.6)"><rect x="5.925" y="7.748" width="12.15" height="8.505" rx="0.911"/><line x1="12" y1="7.748" x2="12" y2="16.253"/><circle cx="12" cy="12" r="1.58"/></g>`;
  const clock = (fill) => `<path fill="${fill}" d="M11.5 5.108c2.25 0 4.3.82 5.83 2.18l1.36-1.36 1.41 1.41-1.42 1.42.01.01A8.55 8.55 0 0 1 20.1 13.604C20.1 18.292 16.19 22 11.5 22S2.9 18.292 2.9 13.604c0-4.687 3.9-8.496 8.6-8.496m-.11 1.79c-3.68 0-6.7 3.018-6.7 6.696s3.02 6.697 6.7 6.697 6.7-3.019 6.7-6.697-3.02-6.696-6.7-6.696m1.1 3.298v4.598h-2.2V10.196zM14.99 2v2.199h-7V2z"/>`;
  const icons = [
    ["Apps", shirt(C.lightest)],
    ["Goals", ball(C.lightest, C.darkBlue)],
    ["Assists", boot(C.lightest)],
    ["Rating", star(C.lightest)],
    ["Minutes", clock(C.lightest)],
  ];
  const rows = [
    ["Player A", "31", "18", "7", "7.6", "2,541"],
    ["Player B", "29", "11", "12", "7.4", "2,388"],
    ["Player C", "33", "9", "4", "7.1", "2,790"],
    ["Player D", "27", "6", "9", "7.0", "2,105"],
  ];
  const colX = [300, 390, 480, 570, 670];
  const header = icons.map(([label, icon], index) => [
    `  <g transform="translate(${colX[index] - 18} 104) scale(1.5)">${icon}</g>`,
    text(colX[index], 168, label, { size: 13, weight: 600, anchor: "middle", fill: C.lightBlue }),
  ].join("\n"));
  const body = rows.map((row, rowIndex) => {
    const y = 184 + rowIndex * 56;
    return [
      `  <rect x="32" y="${y}" width="736" height="56" fill="${rowIndex % 2 ? C.lightest : C.white}"/>`,
      text(56, y + 35, row[0], { size: 18, weight: 700, fill: C.darkBlue }),
      ...row.slice(1).map((value, index) => text(colX[index], y + 35, value, { size: 18, weight: 600, anchor: "middle" })),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 450,
    title: "Player table header icons",
    desc: "A player table whose column headers are icons: a shirt for appearances, a ball for goals, a boot for assists, a star for average rating and a stopwatch for minutes.",
    body: [
      `  <defs><clipPath id="ball"><circle cx="12" cy="12" r="9.4"/></clipPath></defs>`,
      heading("Icons in place of column names", "Hover a header on the site to see its full name"),
      `  <rect x="32" y="88" width="736" height="96" rx="6" fill="${C.darkBlue}"/>`,
      text(56, 144, "Player", { size: 18, weight: 700, fill: C.lightest }),
      ...header,
      ...body,
      `  <rect x="32" y="88" width="736" height="320" rx="6" fill="none" stroke="${C.grid}"/>`,
    ].join("\n"),
  });
}

function abbreviationsCard() {
  const chips = [
    ["xG", "Expected goals"], ["xGA", "Expected goals against"], ["xPts", "Expected points"], ["GD", "Goal difference"],
    ["Rtg", "Rating"], ["NPG", "Non-penalty goals"], ["GA/90", "Goals + assists per 90"], ["SecPos", "Secondary position"],
  ];
  const body = chips.map(([code, name], index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = 32 + column * 372;
    const y = 96 + row * 84;
    return [
      `  <rect x="${x}" y="${y}" width="356" height="68" rx="8" fill="${C.lightest}" stroke="${C.lightBlue}"/>`,
      `  <rect x="${x + 12}" y="${y + 14}" width="96" height="40" rx="6" fill="${C.darkBlue}"/>`,
      text(x + 60, y + 41, code, { size: 19, weight: 700, anchor: "middle", fill: C.white }),
      text(x + 124, y + 41, name, { size: 18, weight: 600, fill: C.darkBlue }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 450,
    title: "Common table abbreviations",
    desc: "Eight abbreviations from Generation Football tables: xG, xGA, xPts, GD, Rtg, NPG, GA/90 and SecPos, each with its full name.",
    body: [heading("Short labels, full meanings", "Every abbreviation used in our tables, explained"), ...body].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Competitions: a grid of badges, one opened to show its seasons. Real logos
// can't be used: images inside an SVG shown with <img> are never loaded.
// ---------------------------------------------------------------------------
function competitionBadge(kind, cx, cy, fill) {
  switch (kind) {
    case "shield":
      return `  <path d="M${cx - 18} ${cy - 20}H${cx + 18}V${cy - 2}Q${cx + 18} ${cy + 16} ${cx} ${cy + 24}Q${cx - 18} ${cy + 16} ${cx - 18} ${cy - 2}Z" fill="${fill}"/>
  <path d="M${cx - 18} ${cy - 6}H${cx + 18}V${cy + 2}H${cx - 18}Z" fill="${C.white}" opacity="0.85"/>`;
    case "trophy":
      return `  <path d="M${cx - 15} ${cy - 20}H${cx + 15}V${cy - 6}Q${cx + 15} ${cy + 8} ${cx} ${cy + 8}Q${cx - 15} ${cy + 8} ${cx - 15} ${cy - 6}Z" fill="${fill}"/>
  <path d="M${cx - 15} ${cy - 14}H${cx - 21}V${cy - 8}Q${cx - 21} ${cy} ${cx - 13} ${cy}M${cx + 15} ${cy - 14}H${cx + 21}V${cy - 8}Q${cx + 21} ${cy} ${cx + 13} ${cy}" fill="none" stroke="${fill}" stroke-width="3"/>
  <rect x="${cx - 3}" y="${cy + 8}" width="6" height="8" fill="${fill}"/>
  <rect x="${cx - 12}" y="${cy + 16}" width="24" height="6" rx="2" fill="${fill}"/>`;
    case "star":
      return `  <circle cx="${cx}" cy="${cy}" r="22" fill="${fill}"/>
  <path transform="translate(${cx - 13} ${cy - 13}) scale(1.08)" fill="${C.white}" d="M12 2.5 14.7 9.3 22 9.9 16.4 14.6 18.2 21.8 12 17.9 5.8 21.8 7.6 14.6 2 9.9 9.3 9.3z"/>`;
    default:
      return `  <circle cx="${cx}" cy="${cy}" r="22" fill="${fill}"/>
  <circle cx="${cx}" cy="${cy}" r="14" fill="none" stroke="${C.white}" stroke-width="3"/>
  <circle cx="${cx}" cy="${cy}" r="5" fill="${C.white}"/>`;
  }
}

function competitionsCard() {
  const kinds = ["shield", "round", "trophy", "star"];
  const colors = [C.darkBlue, C.green, C.red, C.blue];
  const selected = { row: 0, col: 1 };
  const tiles = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const index = row * 3 + col;
      const x = 32 + col * 152;
      const y = 96 + row * 112;
      const isSelected = row === selected.row && col === selected.col;
      tiles.push([
        `  <rect x="${x}" y="${y}" width="140" height="100" rx="8" fill="${C.white}" stroke="${isSelected ? C.blue : C.grid}" stroke-width="${isSelected ? 2.5 : 1.5}"/>`,
        competitionBadge(kinds[index % kinds.length], x + 70, y + 38, colors[(index + row) % colors.length]),
        `  <rect x="${x + 30}" y="${y + 72}" width="80" height="8" rx="4" fill="${C.lightBlue}"/>`,
        `  <rect x="${x + 45}" y="${y + 86}" width="50" height="6" rx="3" fill="${C.grid}"/>`,
      ].join("\n"));
    }
  }

  const px = 500;
  const py = 96;
  const seasons = [2026, 2025, 2024, 2023, 2022, 2021, 2020];
  const chips = seasons.map((season, index) => {
    const x = px + 16 + (index % 3) * 80;
    const y = py + 124 + Math.floor(index / 3) * 44;
    const current = index === 0;
    return [
      `  <rect x="${x}" y="${y}" width="72" height="32" rx="5" fill="${current ? C.darkBlue : C.lightest}" stroke="${current ? C.darkBlue : C.grid}"/>`,
      text(x + 36, y + 22, String(season), { size: 16, weight: 700, anchor: "middle", fill: current ? C.white : C.darkBlue }),
    ].join("\n");
  });
  const tileRight = 32 + selected.col * 152 + 140;

  return svg({
    width: 800,
    height: 450,
    title: "Competition badges with their seasons",
    desc: "A grid of competition badges. One badge is opened, showing a list of seasons from 2026 back to 2020, with the current season highlighted.",
    body: [
      heading("Every competition we cover", "Click a badge to see its seasons"),
      // Drawn first so the tiles cover it and only the gaps show the link.
      `  <path d="M${tileRight} ${py + 50}H${px}" stroke="${C.blue}" stroke-width="2.5" stroke-dasharray="6 5"/>`,
      ...tiles,
      `  <rect x="${px}" y="${py}" width="268" height="324" rx="8" fill="${C.white}" stroke="${C.blue}" stroke-width="2.5"/>`,
      competitionBadge("round", px + 40, py + 46, C.green),
      text(px + 74, py + 42, "Domestic league", { size: 19, weight: 700, fill: C.darkBlue }),
      text(px + 74, py + 64, `${seasons.length} seasons`, { size: 15, fill: C.muted }),
      `  <line x1="${px}" y1="${py + 88}" x2="${px + 268}" y2="${py + 88}" stroke="${C.grid}"/>`,
      text(px + 16, py + 112, "SEASONS", { size: 13, weight: 700, fill: C.muted, extra: `letter-spacing="1.5"` }),
      ...chips,
      text(px + 16, py + 300, "Open competition →", { size: 16, weight: 700, fill: C.blue }),
    ].join("\n"),
  });
}

// ---------------------------------------------------------------------------
// Sorting and filtering tables. Same shapes and colours as the real table UI
// (components/table/icons.js, css/_data-table.scss).
// ---------------------------------------------------------------------------
const TABLE_ICON_PATHS = {
  down: `<path fill="currentColor" d="M8 13l5-7H3z"/>`,
  up: `<path fill="currentColor" d="M8 3l5 7H3z"/>`,
  funnel: `<path fill="currentColor" d="M1.5 2h13L9.5 8v5.5l-3-1.75V8L1.5 2z"/>`,
  funnelOutline: `<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" d="M2.25 2.75h11.5L9 8.25v4.5l-2-1.2v-3.3z"/>`,
  close: `<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M4 4l8 8M12 4l-8 8"/>`,
};

// An icon from the 16×16 set, `size` px wide, top-left corner at (x, y).
function tableIcon(name, x, y, size, colour) {
  return `  <g transform="translate(${fmt(x, 1)} ${fmt(y, 1)}) scale(${fmt(size / 16, 3)})" color="${colour}">${TABLE_ICON_PATHS[name]}</g>`;
}

// Rough text width, for laying out chips. An SVG shown with <img> can't load the
// web font, so this is sized for the fallbacks (Segoe UI, Arial), which are wider.
const textWidth = (content, size, bold = false) => String(content).length * size * (bold ? 0.6 : 0.55);

// Rectangle with its own radius per corner: { tl, tr, br, bl }.
function roundRect(x, y, w, h, { tl = 0, tr = 0, br = 0, bl = 0 } = {}, attrs = "") {
  const d = [
    `M${x + tl} ${y}`, `H${x + w - tr}`, tr ? `Q${x + w} ${y} ${x + w} ${y + tr}` : "",
    `V${y + h - br}`, br ? `Q${x + w} ${y + h} ${x + w - br} ${y + h}` : "",
    `H${x + bl}`, bl ? `Q${x} ${y + h} ${x} ${y + h - bl}` : "",
    `V${y + tl}`, tl ? `Q${x} ${y} ${x + tl} ${y}` : "", "Z",
  ].filter(Boolean).join(" ");
  return `  <path d="${d}" ${attrs}/>`;
}

// One header cell: navy, or lighter blue with an underline when sorted. A small
// arrow (sorted) or funnel (filtered) follows the label, as on the site.
function tableHeaderCell(x, y, w, h, label, { dir = null, filtered = false, rank = null, size = 16, align = "middle", corners = {} } = {}) {
  const parts = [];
  if (dir) {
    parts.push(roundRect(x, y, w, h, corners, `fill="${C.blue}"`));
    parts.push(`  <rect x="${x}" y="${y + h - 3}" width="${w}" height="3" fill="${C.lightBlue}"/>`);
  }
  const icon = dir ? (dir === "asc" ? "up" : "down") : filtered ? "funnel" : null;
  const iconSize = Math.round(size * 0.7);
  const rankSize = Math.round(size * 0.75);
  const baseline = y + h / 2 + size * 0.34;
  if (align === "start" || !icon) {
    const anchor = align === "start" ? "start" : "middle";
    parts.push(text(align === "start" ? x + 16 : x + w / 2, baseline, label, { size, weight: 700, fill: C.lightest, anchor }));
    return parts.join("\n");
  }
  // The label is anchored at its end, so the icon never overlaps it whatever
  // font the viewer has; only the centring of the group is estimated.
  const labelW = textWidth(label, size, true);
  const extraW = 4 + iconSize + (rank ? 2 + textWidth(rank, rankSize, true) : 0);
  const labelEnd = x + w / 2 + (labelW - extraW) / 2;
  parts.push(text(fmt(labelEnd, 1), baseline, label, { size, weight: 700, fill: C.lightest, anchor: "end" }));
  parts.push(tableIcon(icon, labelEnd + 4, y + h / 2 - iconSize / 2, iconSize, dir ? C.lightBlue : C.lightest));
  if (rank) parts.push(text(fmt(labelEnd + 6 + iconSize, 1), baseline - 1, rank, { size: rankSize, weight: 700, fill: C.lightBlue }));
  return parts.join("\n");
}

// The floating [sort | filter] bar that appears above a header.
function headerControls(x, y, button, { sortActive = false } = {}) {
  const pad = 4;
  const width = pad * 3 + button * 2;
  const height = pad * 2 + button;
  const iconSize = Math.round(button * 0.5);
  const inset = (button - iconSize) / 2;
  return [
    `  <rect x="${x}" y="${y + 3}" width="${width}" height="${height}" rx="7" fill="${C.text}" fill-opacity="0.18"/>`,
    `  <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="7" fill="${C.darkBlue}" stroke="${C.lightest}"/>`,
    `  <rect x="${x + pad}" y="${y + pad}" width="${button}" height="${button}" rx="4" fill="${sortActive ? C.lightBlue : C.darkBlue}" stroke="${sortActive ? C.lightBlue : C.blue}"/>`,
    tableIcon("down", x + pad + inset, y + pad + inset, iconSize, sortActive ? C.darkBlue : C.lightest),
    `  <rect x="${x + pad * 2 + button}" y="${y + pad}" width="${button}" height="${button}" rx="4" fill="${C.darkBlue}" stroke="${C.blue}"/>`,
    tableIcon("funnelOutline", x + pad * 2 + button + inset, y + pad + inset, iconSize, C.lightest),
  ].join("\n");
}

function checkbox(x, y, checked) {
  return checked
    ? `  <rect x="${x}" y="${y}" width="18" height="18" rx="3" fill="${C.blue}"/>\n  <path d="M${x + 4} ${y + 9.5}l3.5 3.5L${x + 14} ${y + 5.5}" fill="none" stroke="${C.white}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`
    : `  <rect x="${x + 0.5}" y="${y + 0.5}" width="17" height="17" rx="3" fill="${C.white}" stroke="${C.muted}"/>`;
}

// A labelled form field: small label, then the box with a value or a grey placeholder.
function inputField(x, y, w, label, value, { placeholder = false, caret = false, size = 16, boxH = 34 } = {}) {
  return [
    text(x, y, label, { size: 13, weight: 700, fill: C.muted }),
    `  <rect x="${x + 0.5}" y="${y + 8.5}" width="${w - 1}" height="${boxH}" rx="4" fill="${C.white}" stroke="${C.muted}"/>`,
    text(x + 10, y + 8 + boxH / 2 + size * 0.34, value, { size, weight: placeholder ? 400 : 600, fill: placeholder ? "#8392A6" : C.text }),
    caret ? tableIcon("down", x + w - 22, y + 8 + boxH / 2 - 6, 12, C.muted) : "",
  ].filter(Boolean).join("\n");
}

const PLAYER_ROWS = [
  // name, apps, goals, assists, rating — in the table's original order
  ["Player A", 31, 11, 4, "7.0"],
  ["Player B", 30, 18, 6, "7.5"],
  ["Player C", 25, 9, 7, "6.9"],
  ["Player D", 28, 14, 9, "7.3"],
];

function tableFiltersHeader() {
  const y0 = 160;
  const headH = 44;
  const rowH = 50;
  const cols = [
    { label: "Player", x: 32, w: 268 },
    { label: "Apps", x: 300, w: 117, filtered: true },
    { label: "Goals", x: 417, w: 117, dir: "desc" },
    { label: "Assists", x: 534, w: 117 },
    { label: "Rating", x: 651, w: 117 },
  ];
  const rows = [...PLAYER_ROWS].sort((a, b) => b[2] - a[2]);
  const goals = cols[2];
  const button = 30;
  const barW = 4 * 3 + button * 2;
  const barX = goals.x + goals.w / 2 - barW / 2;
  const barY = y0 - 10 - (button + 8);
  const header = cols.map((col, index) => tableHeaderCell(col.x, y0, col.w, headH, col.label, {
    dir: col.dir, filtered: col.filtered, align: index === 0 ? "start" : "middle",
  }));
  const body = rows.map((row, rowIndex) => {
    const y = y0 + headH + rowIndex * rowH;
    return [
      `  <rect x="32" y="${y}" width="736" height="${rowH}" fill="${rowIndex % 2 ? C.lightest : C.white}"/>`,
      text(48, y + 31, row[0], { size: 18, weight: 700, fill: C.darkBlue }),
      ...row.slice(1).map((value, index) => text(cols[index + 1].x + cols[index + 1].w / 2, y + 31, value, { size: 18, weight: 600, anchor: "middle" })),
    ].join("\n");
  });
  const tableH = headH + rows.length * rowH;
  return svg({
    width: 800,
    height: 430,
    title: "Sort and filter controls on a table header",
    desc: "A player table sorted by goals, high to low. The Goals header is a lighter blue with a small down arrow, and the Apps header has a small funnel because it is filtered. Above the Goals header floats a small bar with two buttons: sort, highlighted because the column is sorted, and filter.",
    body: [
      heading("Every column sorts and filters", "Hover a column header (or tap it on a phone) to show its two buttons"),
      roundRect(32, y0, 736, headH, { tl: 6, tr: 6 }, `fill="${C.darkBlue}"`),
      ...header,
      ...body,
      `  <rect x="32" y="${y0}" width="736" height="${tableH}" rx="6" fill="none" stroke="${C.grid}"/>`,
      headerControls(barX, barY, button, { sortActive: true }),
      text(barX - 16, barY + 16, "Sort", { size: 16, weight: 700, fill: C.darkBlue, anchor: "end" }),
      text(barX - 16, barY + 36, "High to low, low to high, off", { size: 15, fill: C.muted, anchor: "end" }),
      text(barX + barW + 16, barY + 16, "Filter", { size: 16, weight: 700, fill: C.darkBlue }),
      text(barX + barW + 16, barY + 36, "Show only the rows you want", { size: 15, fill: C.muted }),
    ].join("\n"),
  });
}

function tableFiltersSortCycle() {
  const panelW = 220;
  const xs = [32, 290, 548];
  const headY = 124;
  const headH = 36;
  const rowH = 34;
  const byGoals = (dir) => [...PLAYER_ROWS].sort((a, b) => (dir === "asc" ? a[2] - b[2] : b[2] - a[2]));
  const panels = [
    { step: "1st click", dir: "desc", rows: byGoals("desc"), title: "High to low", sub: "Most goals first" },
    { step: "2nd click", dir: "asc", rows: byGoals("asc"), title: "Low to high", sub: "Fewest goals first" },
    { step: "3rd click", dir: null, rows: PLAYER_ROWS, title: "Original order", sub: "As the table first loaded" },
  ];
  const parts = panels.map((panel, index) => {
    const x = xs[index];
    const goalsX = x + 140;
    const out = [
      `  <rect x="${x}" y="84" width="92" height="26" rx="13" fill="${C.lightest}" stroke="${C.lightBlue}"/>`,
      text(x + 46, 102, panel.step, { size: 14, weight: 700, anchor: "middle", fill: C.darkBlue }),
      roundRect(x, headY, panelW, headH, { tl: 6, tr: 6 }, `fill="${C.darkBlue}"`),
      tableHeaderCell(x, headY, 140, headH, "Player", { size: 15, align: "start" }),
      tableHeaderCell(goalsX, headY, panelW - 140, headH, "Goals", { size: 15, dir: panel.dir, corners: { tr: 6 } }),
    ];
    panel.rows.forEach((row, rowIndex) => {
      const y = headY + headH + rowIndex * rowH;
      out.push(`  <rect x="${x}" y="${y}" width="${panelW}" height="${rowH}" fill="${rowIndex % 2 ? C.lightest : C.white}"/>`);
      out.push(text(x + 16, y + 22, row[0], { size: 15, weight: 700, fill: C.darkBlue }));
      out.push(text(goalsX + 40, y + 22, row[2], { size: 15, weight: 600, anchor: "middle" }));
    });
    out.push(`  <rect x="${x}" y="${headY}" width="${panelW}" height="${headH + rowH * 4}" rx="6" fill="none" stroke="${C.grid}"/>`);
    out.push(text(x + panelW / 2, 322, panel.title, { size: 17, weight: 700, anchor: "middle", fill: C.darkBlue }));
    out.push(text(x + panelW / 2, 342, panel.sub, { size: 15, anchor: "middle", fill: C.muted }));
    if (index < panels.length - 1) {
      const ax = x + panelW + 8;
      const ay = headY + (headH + rowH * 4) / 2;
      out.push(`  <path d="M${ax} ${ay}H${ax + 18}" stroke="${C.blue}" stroke-width="2.5"/>`);
      out.push(`  <path d="M${ax + 16} ${ay - 6}l7 6-7 6z" fill="${C.blue}"/>`);
    }
    return out.join("\n");
  });

  const boxY = 368;
  return svg({
    width: 800,
    height: 440,
    title: "Clicking a header cycles the sort",
    desc: "Three clicks on the Goals header. The first sorts high to low (18, 14, 11, 9), the second low to high (9, 11, 14, 18), and the third returns the table to its original order. Shift and click a second header to sort by two columns; the headers then show the numbers 1 and 2.",
    body: [
      heading("Click a header to cycle the sort", "Numbers and dates start high to low; names start A to Z"),
      ...parts,
      `  <rect x="32" y="${boxY}" width="736" height="56" rx="8" fill="${C.lightest}" stroke="${C.lightBlue}"/>`,
      `  <text x="48" y="${boxY + 34}" font-size="17" fill="${C.darkBlue}"><tspan font-weight="700">Shift + click</tspan> another header to add a tiebreaker</text>`,
      roundRect(536, boxY + 12, 104, 32, { tl: 4, tr: 4, br: 4, bl: 4 }, `fill="${C.darkBlue}"`),
      tableHeaderCell(536, boxY + 12, 104, 32, "Goals", { size: 15, dir: "desc", rank: "1", corners: { tl: 4, tr: 4, br: 4, bl: 4 } }),
      tableHeaderCell(648, boxY + 12, 104, 32, "Assists", { size: 15, dir: "desc", rank: "2", corners: { tl: 4, tr: 4, br: 4, bl: 4 } }),
    ].join("\n"),
  });
}

function tableFiltersTypes() {
  const cards = [
    {
      kind: "TEXT", column: "Player column",
      body: (x, y) => [
        inputField(x + 16, y + 70, 136, "Match", "Contains", { caret: true }),
        inputField(x + 164, y + 70, 180, "Player", "muller"),
        text(x + 16, y + 136, "Or pick “Doesn't contain” to hide rows", { size: 13, fill: C.muted }),
      ],
      result: "“muller” finds Thomas Müller",
    },
    {
      kind: "NUMBERS", column: "Goals column",
      body: (x, y) => [
        inputField(x + 16, y + 70, 158, "Min goals", "10"),
        inputField(x + 186, y + 70, 158, "Max goals", "31", { placeholder: true }),
        text(x + 16, y + 136, "Values in this table: 0 to 31", { size: 13, fill: C.muted }),
      ],
      result: "Players with 10 or more goals",
    },
    {
      kind: "DATES", column: "Date column (transfers)",
      body: (x, y) => [
        inputField(x + 16, y + 70, 158, "From", "01/07/2026"),
        inputField(x + 186, y + 70, 158, "To", "dd/mm/yyyy", { placeholder: true }),
        text(x + 16, y + 136, "Both end dates are included", { size: 13, fill: C.muted }),
      ],
      result: "Transfers from 1 July 2026 onwards",
    },
    {
      kind: "CHECKLIST", column: "Position column",
      body: (x, y) => [
        checkbox(x + 16, y + 62, true),
        text(x + 44, y + 77, "All attackers", { size: 16, weight: 700, fill: C.darkBlue }),
        ...["ST", "LW", "RW"].flatMap((label, index) => [
          checkbox(x + 36 + index * 84, y + 94, true),
          text(x + 64 + index * 84, y + 109, label, { size: 16, weight: 600 }),
        ]),
        text(x + 16, y + 136, "Long lists, like nations, get a search box", { size: 13, fill: C.muted }),
      ],
      result: "Strikers and wingers only",
    },
  ];
  const parts = cards.map((card, index) => {
    const x = 32 + (index % 2) * 376;
    const y = 92 + Math.floor(index / 2) * 204;
    const tagW = textWidth(card.kind, 13, true) + card.kind.length + 22; // + letter spacing
    return [
      `  <rect x="${x}" y="${y}" width="360" height="188" rx="8" fill="${C.white}" stroke="${C.grid}" stroke-width="1.5"/>`,
      `  <rect x="${x + 16}" y="${y + 16}" width="${fmt(tagW, 0)}" height="26" rx="4" fill="${C.darkBlue}"/>`,
      text(x + 27, y + 34, card.kind, { size: 13, weight: 700, fill: C.white, extra: `letter-spacing="1"` }),
      text(x + 16 + tagW + 12, y + 35, card.column, { size: 15, weight: 600, fill: C.muted }),
      ...card.body(x, y),
      `  <rect x="${x + 16}" y="${y + 146}" width="328" height="28" rx="4" fill="${C.lightest}"/>`,
      tableIcon("funnel", x + 26, y + 152, 16, C.blue),
      text(x + 50, y + 165, card.result, { size: 15, weight: 700, fill: C.darkBlue }),
    ].join("\n");
  });
  return svg({
    width: 800,
    height: 500,
    title: "The four kinds of column filter",
    desc: "Four filter panels. Text: Contains “muller” on the Player column, which finds Thomas Müller because case and accents are ignored. Numbers: a minimum of 10 on the Goals column. Dates: from 1 July 2026 on the transfer Date column. Checklist: All attackers ticked on the Position column, which ticks ST, LW and RW.",
    body: [heading("Each column gets the filter that fits it", "Text, numbers, dates or a checklist, picked from what the column holds"), ...parts].join("\n"),
  });
}

function tableFiltersBar() {
  const barX = 32;
  const barY = 122;
  const barH = 56;
  const mid = barY + barH / 2;
  const chipH = 30;
  const chipY = mid - chipH / 2;
  const size = 13;
  const parts = [];
  const labels = [];
  const label = (cx, content) => {
    labels.push(text(fmt(cx, 1), barY - 18, content, { size: 12, weight: 700, anchor: "middle", fill: C.muted, extra: `letter-spacing="1.2"` }));
    labels.push(`  <path d="M${fmt(cx, 1)} ${barY - 12}V${barY - 3}" stroke="${C.lightBlue}" stroke-width="2"/>`);
  };

  // League logo tile (a generic badge: an <img> SVG can't load real logos).
  let x = barX + 14;
  const tileY = mid - 15;
  parts.push(`  <rect x="${x}" y="${tileY}" width="30" height="30" rx="4" fill="${C.white}"/>`);
  parts.push(`  <path d="M${x + 6} ${tileY + 6}h18v9c0 6-4 9-9 11c-5-2-9-5-9-11z" fill="${C.green}"/>`);
  label(x + 15, "LEAGUE");
  x += 30 + 10;
  parts.push(`  <path d="M${x} ${mid - 13}V${mid + 13}" stroke="${C.lightBlue}" stroke-opacity="0.45"/>`);
  x += 10;

  // Count.
  const countText = " of 486 players";
  parts.push(`  <text x="${x}" y="${mid + 5}" font-size="15" fill="${C.lightBlue}"><tspan font-weight="700" fill="${C.lightest}">38</tspan>${esc(countText)}</text>`);
  const countW = textWidth(`38${countText}`, 15);
  label(x + countW / 2, "COUNT");
  x += countW + 8;

  // Sort chip (outlined), then filter chips (filled).
  const chip = (content, { sort = false, key = "" } = {}) => {
    const inner = textWidth(`${key ? `${key} ` : ""}${content}`, size, true) + (sort ? 16 : 0);
    const w = 11 + inner + 6 + 10 + 9;
    const fg = sort ? C.lightest : C.darkBlue;
    const out = [`  <rect x="${fmt(x, 1)}" y="${chipY}" width="${fmt(w, 1)}" height="${chipH}" rx="15" fill="${sort ? "none" : C.lightBlue}" stroke="${C.lightBlue}"/>`];
    let cx = x + 11;
    if (sort) {
      out.push(tableIcon("down", cx, mid - 6, 12, C.lightBlue));
      cx += 16;
    }
    out.push(`  <text x="${fmt(cx, 1)}" y="${mid + 5}" font-size="${size}" font-weight="600" fill="${fg}">${key ? `<tspan font-weight="700">${esc(key)}</tspan> ` : ""}${esc(content)}</text>`);
    out.push(tableIcon("close", x + w - 19, mid - 5, 10, fg));
    parts.push(out.join("\n"));
    const start = x;
    x += w + 6;
    return { start, end: start + w };
  };
  const sortChip = chip("Assists", { sort: true });
  label((sortChip.start + sortChip.end) / 2, "SORT");
  const first = chip("≥ 10", { key: "Goals" });
  const last = chip("Striker", { key: "Position" });
  label((first.start + last.end) / 2, "FILTERS");
  const resetEnd = barX + 736 - 14;
  parts.push(text(resetEnd, mid + 4, "RESET ALL", { size: 12, weight: 700, anchor: "end", fill: C.lightBlue, extra: `letter-spacing="1" text-decoration="underline"` }));
  label(resetEnd - (textWidth("RESET ALL", 12, true) + 9) / 2, "RESET");
  if (x > resetEnd - textWidth("RESET ALL", 12, true) - 9) throw new Error("table-filters-bar: chips overlap Reset all");

  // The top of the table, attached to the bar, fading out.
  const headY = barY + barH;
  const cols = [
    { label: "Player", x: 32, w: 336 },
    { label: "Goals", x: 368, w: 132, filtered: true },
    { label: "Assists", x: 500, w: 132, dir: "desc" },
    { label: "Rating", x: 632, w: 136 },
  ];
  const rows = [["Player E", 14, 12, "7.4"], ["Player F", 10, 9, "7.1"]];
  const table = [
    `  <rect x="32" y="${headY}" width="736" height="40" fill="${C.darkBlue}"/>`,
    ...cols.map((col, index) => tableHeaderCell(col.x, headY, col.w, 40, col.label, { size: 15, dir: col.dir, filtered: col.filtered, align: index ? "middle" : "start" })),
    ...rows.map((row, rowIndex) => {
      const y = headY + 40 + rowIndex * 44;
      return [
        `  <rect x="32" y="${y}" width="736" height="44" fill="${rowIndex % 2 ? C.lightest : C.white}" stroke="${C.grid}"/>`,
        text(48, y + 28, row[0], { size: 16, weight: 700, fill: C.darkBlue }),
        ...row.slice(1).map((value, index) => text(cols[index + 1].x + cols[index + 1].w / 2, y + 28, value, { size: 16, weight: 600, anchor: "middle" })),
      ].join("\n");
    }),
    `  <rect x="0" y="${headY + 56}" width="800" height="${88 - 16 + 20}" fill="url(#fade)"/>`,
  ];

  return svg({
    width: 800,
    height: 280 + 20,
    title: "The bar above a filtered table",
    desc: "A navy bar on top of a player table. From left to right: the selected league's logo, the count “38 of 486 players”, an outlined chip for the sort (Assists, high to low), two filled chips for the filters (Goals at least 10, Position Striker), each with a cross to remove it, and a Reset all link.",
    body: [
      `  <defs><linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.white}" stop-opacity="0"/><stop offset="1" stop-color="${C.white}"/></linearGradient></defs>`,
      heading("What's applied, at a glance", "Click a chip to remove it, or Reset all to start over"),
      roundRect(barX, barY, 736, barH, { tl: 6, tr: 6 }, `fill="${C.darkBlue}"`),
      ...labels,
      ...parts,
      ...table,
    ].join("\n"),
  });
}

function tableFiltersMobile() {
  const phoneW = 240;
  const phoneH = 380;
  const phoneY = 84;
  const phones = [110, 450];
  const screen = (px) => ({ x: px + 10, y: phoneY + 10, w: phoneW - 20, h: phoneH - 20 });

  const miniTable = (s, { tapped = false } = {}) => {
    const tableY = s.y + 106;
    const nameW = 84;
    const colW = 60;
    const cols = ["Goals", "Assists", "Rating"];
    const rows = [["Player B", 18, 6, "7.5"], ["Player D", 14, 9, "7.3"], ["Player A", 11, 4, "7.0"], ["Player C", 9, 7, "6.9"], ["Player G", 8, 3, "6.8"], ["Player H", 7, 5, "7.1"], ["Player J", 6, 8, "7.2"]];
    const out = [
      text(s.x + 14, s.y + 40, "Top Players", { size: 16, weight: 700, fill: C.darkBlue }),
      `  <rect x="${s.x}" y="${tableY}" width="${s.w}" height="32" fill="${C.darkBlue}"/>`,
    ];
    // Scrolled sideways: columns run off the right edge, the name column stays.
    cols.forEach((label, index) => out.push(tableHeaderCell(s.x + nameW + index * colW, tableY, colW, 32, label, { size: 13 })));
    rows.forEach((row, rowIndex) => {
      const y = tableY + 32 + rowIndex * 32;
      out.push(`  <rect x="${s.x}" y="${y}" width="${s.w}" height="32" fill="${rowIndex % 2 ? C.lightest : C.white}"/>`);
      row.slice(1).forEach((value, index) => out.push(text(s.x + nameW + index * colW + colW / 2, y + 21, value, { size: 13, weight: 600, anchor: "middle" })));
    });
    // The frozen name column, drawn last so it covers anything scrolled under it.
    out.push(`  <rect x="${s.x}" y="${tableY}" width="${nameW}" height="32" fill="${C.darkBlue}"/>`);
    out.push(tableHeaderCell(s.x, tableY, nameW, 32, "Player", { size: 13, align: "start" }));
    rows.forEach((row, rowIndex) => {
      const y = tableY + 32 + rowIndex * 32;
      out.push(`  <rect x="${s.x}" y="${y}" width="${nameW}" height="32" fill="${rowIndex % 2 ? C.lightest : C.white}"/>`);
      out.push(text(s.x + 12, y + 21, row[0], { size: 13, weight: 700, fill: C.darkBlue }));
    });
    out.push(`  <rect x="${s.x + nameW}" y="${tableY}" width="8" height="${32 * (rows.length + 1)}" fill="url(#edge)"/>`);
    if (tapped) {
      const cx = s.x + nameW + colW / 2;
      out.push(`  <rect x="${cx - 27}" y="${tableY + 3}" width="54" height="26" rx="13" fill="${C.lightBlue}" fill-opacity="0.18" stroke="${C.lightBlue}" stroke-width="2"/>`);
      const button = 36;
      const barW = 4 * 3 + button * 2;
      out.push(headerControls(cx - barW / 2, tableY - 8 - (button + 8), button));
    }
    return out.join("\n");
  };

  const parts = phones.map((px, index) => {
    const s = screen(px);
    const out = [
      `  <rect x="${px}" y="${phoneY}" width="${phoneW}" height="${phoneH}" rx="30" fill="${C.text}"/>`,
      `  <g clip-path="url(#screen${index})">`,
      `  <rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="${C.white}"/>`,
      miniTable(s, { tapped: index === 0 }),
    ];
    if (index === 1) {
      const sheetY = s.y + 178;
      const fx = s.x + 16;
      out.push(`  <rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" fill="${C.text}" fill-opacity="0.5"/>`);
      out.push(roundRect(s.x, sheetY, s.w, s.y + s.h - sheetY, { tl: 16, tr: 16 }, `fill="${C.white}"`));
      out.push(`  <rect x="${s.x + s.w / 2 - 20}" y="${sheetY + 8}" width="40" height="5" rx="2.5" fill="${C.grid}"/>`);
      out.push(text(fx, sheetY + 40, "Goals", { size: 18, weight: 700, fill: C.darkBlue }));
      out.push(tableIcon("close", s.x + s.w - 34, sheetY + 26, 16, C.darkBlue));
      out.push(inputField(fx, sheetY + 68, 88, "Min goals", "10", { size: 15, boxH: 32 }));
      out.push(inputField(fx + 100, sheetY + 68, 88, "Max goals", "31", { size: 15, boxH: 32, placeholder: true }));
      const btnY = sheetY + 126;
      out.push(`  <rect x="${fx + 0.5}" y="${btnY + 0.5}" width="87" height="35" rx="4" fill="${C.white}" stroke="${C.darkBlue}"/>`);
      out.push(text(fx + 44, btnY + 23, "Clear filter", { size: 14, weight: 700, anchor: "middle", fill: C.darkBlue }));
      out.push(`  <rect x="${fx + 100}" y="${btnY}" width="88" height="36" rx="4" fill="${C.darkBlue}"/>`);
      out.push(text(fx + 144, btnY + 23, "Done", { size: 14, weight: 700, anchor: "middle", fill: C.lightest }));
    }
    out.push("  </g>");
    out.push(`  <rect x="${px + phoneW / 2 - 30}" y="${phoneY + 18}" width="60" height="6" rx="3" fill="${C.grid}"/>`);
    return out.join("\n");
  });

  const clips = phones.map((px, index) => {
    const s = screen(px);
    return `<clipPath id="screen${index}"><rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="22"/></clipPath>`;
  }).join("");

  return svg({
    width: 800,
    height: 520,
    title: "Sorting and filtering on a phone",
    desc: "Two phones. On the first, a tap on the Goals header shows its sort and filter buttons, larger than on a computer, while the Player column stays in place as the table scrolls sideways. On the second, the Goals filter has opened from the bottom of the screen, with Min goals 10, a Max goals box, and Clear filter and Done buttons.",
    body: [
      `  <defs>${clips}<linearGradient id="edge" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${C.text}" stop-opacity="0.22"/><stop offset="1" stop-color="${C.text}" stop-opacity="0"/></linearGradient></defs>`,
      heading("On a phone", "Tap a header for its buttons; filters open from the bottom of the screen"),
      ...parts,
      text(phones[0] + phoneW / 2, 494, "Tap a header: bigger buttons,", { size: 15, weight: 600, anchor: "middle", fill: C.darkBlue }),
      text(phones[0] + phoneW / 2, 513, "and names stay in view as you scroll", { size: 15, anchor: "middle", fill: C.muted }),
      text(phones[1] + phoneW / 2, 494, "The filter slides up from below", { size: 15, weight: 600, anchor: "middle", fill: C.darkBlue }),
      text(phones[1] + phoneW / 2, 513, "with large boxes and buttons", { size: 15, anchor: "middle", fill: C.muted }),
    ].join("\n"),
  });
}

const diagrams = {
  "table-filters-header.svg": tableFiltersHeader,
  "table-filters-sort-cycle.svg": tableFiltersSortCycle,
  "table-filters-types.svg": tableFiltersTypes,
  "table-filters-bar.svg": tableFiltersBar,
  "table-filters-mobile.svg": tableFiltersMobile,
  "expected-points-grid.svg": expectedPointsGrid,
  "elo-expected-score.svg": eloExpectedCurve,
  "elo-k-factor.svg": eloKFactor,
  "elo-margin.svg": eloMargin,
  "team-rating-minutes.svg": teamRatingMinutes,
  "rating-scale.svg": ratingScale,
  "positions-pitch.svg": positionsPitch,
  "season-weights.svg": seasonWeights,
  "stat-icons-header.svg": statIconsHeader,
  "abbreviations.svg": abbreviationsCard,
  "competitions.svg": competitionsCard,
};

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const [file, build] of Object.entries(diagrams)) {
  fs.writeFileSync(path.join(OUT_DIR, file), build());
  console.log(`wrote images/wiki/${file}`);
}
console.log(`Rules used: ${MIN_RATED_MINUTES}-minute rating cutoff, ${MIN_ROLE_SHARE * 100}% / ${MIN_ROLE_STARTS} starts for secondary roles.`);
