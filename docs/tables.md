# Data tables: sorting and filtering

Every data table on the site uses one shared system. It gives each column the
same sort button, filter button, active-filter chips, result count and
keyboard and screen-reader behaviour, styled with the site's design tokens.

## Where things live

| Path | What it does |
|---|---|
| `shared/table/` | Pure logic shared by the browser and Node: value parsing (`values.js`), type detection (`detect.js`), sorting (`compare.js`), filters (`filters.js`), URL state (`state.js`), column definitions (`columns.js`). Unit-tested in `tests/table-core.test.js`. |
| `shared/table-specs.js` | Column specs for the tables sorted on the server (players, teams, transfers). The browser and the server read the same list. |
| `components/table/data-table.js` | `createDataTable(table, options)`, the main entry point. |
| `components/table/auto.js` | Loaded on every page. Enhances each `<table data-dt>` automatically. |
| `components/table/header-cell.js`, `filter-panel.js`, `toolbar.js`, `filters/*.js` | The header buttons, the filter popover / bottom sheet, the chips and count, one panel per filter type. |
| `components/table/presets.js` | Site-specific helpers that columns refer to by name: position order, nation and position checklists. |
| `css/_data-table.scss` | All table styling, built only on the `--gf-*` tokens from `css/_tokens.scss`. Compile with `npm run build:css`. |

## Adding a new table

Most tables need no JavaScript at all: mark up the table and the auto
enhancer does the rest.

1. Give the `<table>` a `data-dt` attribute. Its value is the noun used in the
   count ("Showing 12 of 40 **clubs**").
2. Give each column header a `data-key` (unique in the table, used in the URL)
   and, ideally, a `data-type`. Without a type, it is detected from the values.
3. Where a cell's text isn't the value to sort or filter by, put the value in
   `data-v`. Typical cases are a fee shown as "€ 1.5M", a date shown as
   "01.08.2025", a form shown as badges, or a score "2 – 1". For cells with
   several values (e.g. positions), use `data-vs="GK|DF"`.

```hbs
<div class="table-container">
  <table class="gf-table" data-dt="clubs">
    <thead>
      <tr class="main-table-header">
        <th colspan="2" data-key="club" data-type="text" data-sticky>Club</th>
        <th data-key="league" data-type="category">League</th>
        <th data-key="founded" data-type="date" data-label="Founded">Est.</th>
        <th data-key="value" data-type="number" data-label="Squad value (€m)">Value</th>
      </tr>
    </thead>
    <tbody>
      {{#each clubs}}
      <tr>
        <td><img src="/images/logos/{{id}}.png" alt=""></td>
        <td>{{name}}</td>
        <td>{{leagueName}}</td>
        <td data-v="{{isoDateOnly founded}}">{{formatDateOnly founded}}</td>
        <td data-v="{{valueInMillions}}">{{valueText}}</td>
      </tr>
      {{else}}
      <tr data-dt-skip><td colspan="5">No clubs yet.</td></tr>
      {{/each}}
    </tbody>
  </table>
</div>
```

Put the table inside a `.table-container` so wide tables scroll sideways
instead of the page. The count, chips and "Reset all" appear above that
container.

### Header attributes

| Attribute | Meaning |
|---|---|
| `data-key` | Column key (falls back to `data-stat`, then to the label). |
| `data-type` | `text`, `number`, `date`, `boolean` or `category`. Each type picks a filter: text "contains", min/max range, from/to dates, yes/no, or a checklist built from the column's values. |
| `data-filter` | Override the filter kind: `text`, `range`, `date`, `select`, `bool`, or `none` for no filter. |
| `data-sortable="false"` | No sorting. Use only for columns that aren't data, such as action buttons. |
| `data-first-dir` | Direction of the first click. By default numbers and dates go `desc` first, text and categories `asc`. Use `asc` for ranks. |
| `data-label` | Full name for chips, the filter title and screen readers, when the visible header is short or an icon ("GD" → "Goal difference"). |
| `data-compare` | A named order from `presets.js`, e.g. `position` for pitch order. |
| `data-options` | Id of a `<script type="application/json">` with the checklist options. Used when the full list isn't in the page, e.g. all nations on a paginated server table. |
| `data-sticky` | Freeze this column (and the ones before it) while the table scrolls sideways. |
| `data-dt-ignore` | Not a column (e.g. a title cell in an extra header row). |

### Table attributes

| Attribute | Meaning |
|---|---|
| `data-dt="noun"` | Turn the table on. |
| `data-dt-prefix="x"` | Keep sort and filters in the URL as `?xsort=…&xfilters=…`, so the view can be shared or bookmarked. Give each table on a page its own prefix. |
| `data-dt-default-sort="goals:desc"` | The order the rows arrive in. "Reset all" returns to it, and it is left out of the URL. |
| `data-dt-group-rows=".league-row"` | Separator rows. Rows are sorted and filtered within each group, and a group with no visible rows is hidden. |
| `data-dt-manual` | Don't auto-enhance. The page's controller calls `createDataTable` itself. |
| `data-dt-mode="server"`, `data-dt-spec`, `data-dt-page-param`, `data-dt-total`, `data-dt-all` | Server-side tables, see below. |

`<tr data-dt-skip>` marks rows that aren't data, such as an empty-state message.

### Sort and filter behaviour

- A click cycles through first direction → other direction → no sort ("no sort" is the order the rows arrived in).
- Shift+click adds a column to a multi-column sort; the header shows its position (1, 2, …).
- Empty values ("", "-", "—") always sort last.
- Text is compared with `Intl.Collator`, ignoring case and accents.
- Text filters ignore case and accents ("Muller" finds "Müller") and wait 200 ms after typing.
- Headers keep their own height, padding and font. A sorted column gets a lighter background and a small arrow next to its label; a filtered column gets a small funnel.
- The controls ([sort | filter]) float in a small bar just above the header cell. With a mouse, the bar shows when the header is hovered or has keyboard focus, and clicking the label sorts. Keyboard users press Tab from the label to reach the bar's buttons.
- On touch screens, tapping a header opens the bar, with 44px buttons. The filter opens as a bottom sheet.

## Tables that need JavaScript options

Create them from the page's controller and mark the table `data-dt-manual`:

```js
import { createDataTable } from "../components/table/data-table.js";

const table = createDataTable(document.getElementById("my-table"), {
  noun: "matches",
  defaultSort: [{ key: "rank", dir: "asc" }],
  columns: { score: { type: "number" } },          // same keys as the header attributes
  isRowIncluded: (row) => row.dataset.hidden !== "1", // page-owned filters outside the table
  liveValues: true,                                  // re-read cells that hold inputs
});

table.refresh(); // cell contents changed (e.g. live scores)
table.reload();  // the page rebuilt the <tbody>
table.update();  // a page-owned filter changed
```

`controllers/admin-missing-xg.js` (missing-xG table), `controllers/admin.js` (Elo table) and
`controllers/ucl-last-round.js` (live standings) are working examples.

## Server-side tables

Top Players, Top Teams and Transfers have more rows than the page shows, so
the server sorts and filters them. The table only manages the UI: a click
writes the state to the URL and reloads the page. Both sides use the same
column spec and the same functions:

1. Add the columns to `shared/table-specs.js`. Use `field` when the server
   property differs from the key; a dotted path is allowed (`total.goals`).
2. On the server, `readState(req.query, { prefix, columns, defaultSort })`
   gives a `{ sorts, filters }` state. Then either:
   - `queryRows(items, state, { getValue, columns })` for in-memory data
     (`players-service.js`, `teams-service.js`), or
   - translate the state into SQL (`getTransfersPage` in `data-access.js`).
3. In the template, set `data-dt-mode="server"`, `data-dt-spec="<name>"`,
   `data-dt-prefix`, `data-dt-page-param` (dropped from the URL when the view
   changes), `data-dt-total` (matching rows) and `data-dt-all` (rows before
   filtering).

Old links in the previous `stat~operator~min~max` format still decode. The
one exception is "not equal", which has no equivalent and is ignored.

## Tables without sorting

Tables whose rows are fixed statistics (a player's season stats, H2H, lineups)
and the match lists (which already have their own date/round navigation)
aren't sortable. Give them the class `dt-look` for the shared header look.

The admin tables used for the image export (`match-list.js`,
`match-details.js`, `match-numbers.js`, `team-squad.js`) are left as they
are, because `instapics.js` copies their exact markup.

## Tests

`npm test` runs:

- `tests/table-core.test.js`: sorting, filters, type detection and URL state, including empty values, accents, ties and old links.
- `tests/table-contrast.test.js`: WCAG 2.2 AA contrast of every colour pair the table UI uses, read from `css/_tokens.scss`.
- `tests/table-partials.test.js`: the table templates have keys and the right `data-v` values.

To try the pages locally against the live database without writing to it, start
the server with `GF_READONLY_STARTUP=1`. That skips the startup schema checks
and the player-position rebuilds.
