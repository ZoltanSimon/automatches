---
title: "Sorting and filtering tables: find the rows you need"
navTitle: Sorting and filtering
description: "How to sort and filter the tables on Generation Football: sort by one or more columns, filter by text, number ranges, dates or checklists, and share a filtered view with a link."
lead: "Every big table on the site can be sorted and filtered by any of its columns. Here is how it works, with examples you can try straight away."
order: 8
published: 2026-12-07
updated: 2026-12-07
image: /images/wiki/table-filters-header.svg
imageAlt: "A player table with sort and filter buttons shown above the Goals column"
related: [player-stat-icons, abbreviations, player-positions]
---

<div class="wiki-summary">
<h2>In short</h2>
<ul>
<li><strong>Click a column header</strong> to sort by it. Click again to flip the order, and a third time to go back to the original order.</li>
<li><strong>Hover a header</strong> (or tap it on a phone) and press the <strong>funnel</strong> to filter that column.</li>
<li>Everything you've applied is listed in the <strong>bar above the table</strong>. Click a chip to remove it, or <strong>Reset all</strong> to start over.</li>
</ul>
</div>

## Where you can use it

Sorting and filtering work the same way on every table that lists players, teams or transfers:

- [Top Players](/top-players), [Top Teams](/top-teams) and [Transfers](/transfers).
- The player and team lists on the home page, league pages, team pages and match pages.
- League tables and World Cup group tables.
- The competition breakdowns on team and player pages, and the positions table on a player's page.

Match lists aren't sortable: they already have their own date and round navigation. Tables of fixed statistics, such as a player's season totals, lineups and head-to-head records, aren't sortable either, because their rows only make sense in their set order.

## The header controls

<figure class="wiki-figure">
<img src="/images/wiki/table-filters-header.svg" alt="A player table sorted by goals, high to low. The Goals header is a lighter blue with a small down arrow and the Apps header shows a small funnel. Above the Goals header floats a small bar with a sort button and a filter button." width="800" height="430" loading="lazy">
<figcaption>The sorted column is a lighter blue with an arrow next to its name. A small funnel marks a column that is filtered, here Apps.</figcaption>
</figure>

Headers look the same as always until you point at one. Then a small bar with two buttons appears just above it:

- **Sort**, the arrow. It does the same as clicking the column name.
- **Filter**, the funnel. It opens the filter for that column.

## Sorting

<figure class="wiki-figure">
<img src="/images/wiki/table-filters-sort-cycle.svg" alt="Three clicks on the Goals header. The first sorts high to low (18, 14, 11, 9), the second low to high (9, 11, 14, 18), and the third returns the table to its original order. Below, Shift and click adds a second sort column; the headers show 1 and 2." width="800" height="440" loading="lazy">
<figcaption>Each click moves the column one step along: high to low, low to high, then back to how the table was.</figcaption>
</figure>

The first click picks the order you most likely want:

- **Numbers and dates** start **high to low**, so the top scorer or the latest transfer comes first.
- **Names and other text** start **A to Z**.
- **Rank columns**, like the position in a league table, start from **1st**.
- **Positions** sort the way a team lines up, from goalkeeper to striker, rather than alphabetically.

The third click removes the sort and puts the rows back in the table's own order. On a league table, that's the official standings.

A few details:

- **Empty cells always go last.** A player with no rating ("-") sits at the bottom whichever way you sort, so blanks never push real numbers off the top of the list.
- **Accents don't affect the order.** Éder sorts among the Es, not after Z.
- **Sort by two columns at once.** Hold **Shift** and click a second header. For example, sort by **Goals**, then Shift + click **Assists**: players on the same number of goals are then ordered by assists. The headers show **1** and **2** so you can see which comes first.

## Filtering

Press the funnel on any column to open its filter. The kind of filter depends on what the column holds.

<figure class="wiki-figure">
<img src="/images/wiki/table-filters-types.svg" alt="Four filter panels. Text: Contains “muller” on the Player column finds Thomas Müller. Numbers: a minimum of 10 on the Goals column. Dates: from 1 July 2026 on the transfer Date column. Checklist: All attackers ticked on the Position column, which ticks ST, LW and RW." width="800" height="500" loading="lazy">
<figcaption>Text, numbers, dates and lists of choices each get their own filter.</figcaption>
</figure>

### Text

Type part of a name. **Contains** keeps the rows that match. **Doesn't contain** hides them instead.

Case and accents are ignored, so you don't need to type special letters:

| You type | It finds |
|---|---|
| `muller` | Thomas Müller |
| `odegaard` | Martin Ødegaard |
| `lukasz` | Łukasz Fabiański |

For example, filter the **Team** column with *Doesn't contain* `united` to hide every United from a list.

### Numbers

Enter a **minimum**, a **maximum** or both. Both ends are included, and decimals work too. The empty boxes show the lowest and highest values in the table, so you know the range before you type.

- **Goals**, min `10`: players with 10 or more goals.
- **Rating**, min `7`: players averaging 7.0 or better.
- **Apps**, min `5` and max `5`: players with exactly five appearances.

### Dates

Choose a **from** date, a **to** date or both, and both days are included. On [Transfers](/transfers), *from* 1 July 2026 shows the summer window so far.

### Checklists

Columns with a short list of possible values, such as nation and position, show a checklist. Tick as many as you like and a row is kept if it matches any of them.

- Positions are grouped. Ticking **All attackers** selects ST, LW and RW in one go.
- Long lists, like nations, have a search box at the top.

### Combining filters

You can filter as many columns as you like, and a row has to pass all of them. For example, on [Top Players](/top-players):

1. Filter **Goals**, min `10`.
2. Filter **Position**, tick **Striker**.
3. Sort by **Assists**.

That shows the strikers with at least 10 goals, best creators first.

## The bar above the table

<figure class="wiki-figure">
<img src="/images/wiki/table-filters-bar.svg" alt="A navy bar on top of a player table showing, from left to right, a league logo, the count “38 of 486 players”, an outlined sort chip for Assists, filter chips for Goals at least 10 and Position Striker, and a Reset all link." width="800" height="300" loading="lazy">
<figcaption>The bar sums up the view: which leagues, how many rows match, and every sort and filter you've applied.</figcaption>
</figure>

Once a table is sorted or filtered, the bar above it shows:

- **The leagues** the table covers, on pages where you can choose them.
- **The count**, such as "**38** of 486 players": how many rows match out of the total.
- **A chip for the sort**, with its arrow, when the table isn't in its usual order.
- **A chip for each filter**, such as "Goals ≥ 10". Click a chip to remove that one sort or filter.
- **Reset all**, which clears every filter and puts the table back in its usual order.

## Sharing a filtered view

On [Top Players](/top-players), [Top Teams](/top-teams) and [Transfers](/transfers), your sort and filters are saved in the page address. Copy the link from your browser and whoever opens it sees exactly the same view. Bookmarks work the same way.

On these pages the filters cover the whole list, not just the page of results you're looking at. The page reloads with the matching rows, and moving to the next page keeps your filters. That's why their filter button says **Apply**. On other tables the rows update as you type and the button says **Done**.

## On a phone

<figure class="wiki-figure">
<img src="/images/wiki/table-filters-mobile.svg" alt="Two phones. On the first, a tap on the Goals header shows its sort and filter buttons while the Player column stays in place as the table scrolls sideways. On the second, the Goals filter has opened from the bottom of the screen with Min goals 10 and Clear filter and Done buttons." width="800" height="520" loading="lazy">
<figcaption>Bigger buttons, and the filter opens from the bottom of the screen where your thumb can reach it.</figcaption>
</figure>

- **Tap a header** to show its buttons, then tap the arrow to sort. A tap on its own never reorders the table, so a stray tap while scrolling is harmless.
- The buttons are larger, so they're easy to hit with a thumb.
- Filters open as a panel from the bottom of the screen. Tap **Done** or **Apply** when you're finished, or tap outside the panel to close it.
- On wide tables, the player or team name stays in place while you scroll sideways, so you always know whose numbers you're reading.

## With a keyboard

- **Tab** to a column header and press **Enter** to sort.
- Press **Tab** again to reach that column's sort and filter buttons.
- In a filter, **Enter** applies it and **Escape** closes it and takes you back to the header.

Screen readers announce the sort order of each column and, after every change, how many rows are showing.

## Good to know

<div class="wiki-faq">
<details>
<summary>Does filtering change any of the numbers?</summary>
<p>No. Filters only hide rows. A player's goals, rating and other figures stay exactly the same, and the totals aren't recalculated for the rows that remain.</p>
</details>
<details>
<summary>Why is a player always at the bottom, whichever way I sort?</summary>
<p>That player has no value in the column, shown as "-". Empty cells always go last so they never crowd out real numbers.</p>
</details>
<details>
<summary>My filter shows no rows. What now?</summary>
<p>The count in the bar will read 0. Click the chip for the filter that's too strict to remove it, or press <strong>Reset all</strong>.</p>
</details>
<details>
<summary>Do my filters stay when I leave the page?</summary>
<p>On Top Players, Top Teams and Transfers they're kept in the link, so going back or opening a bookmark restores them. On other tables, sorting and filters reset when you leave the page.</p>
</details>
</div>
