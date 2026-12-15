# LAXDB style guide · The Scorebook

**Use this direction for all pages.** [Open the light and dark specimen](scorebook.html) · [Review and rollout](frontend-redesign.md)

Think of the printed lineup sheet at a lacrosse game. The masthead identifies the sport, the top line tells you whose record you’re reading, and a straight edge takes your eye from a name to a number. Give fans a recognizable place to land and a quiet place to compare.

## Production patterns

- Start directories with `.page-head`, a short `.eyebrow` and one heading. Use the shared `Segmented` control for switching views. Check focus, arrow keys, Home and End.
- Follow [Player](../src/pages/PlayerPage.tsx) for profiles. Put identity and actions in `.profile-banner`. Keep the season and career groups on the neutral surface below the gold rule.
- Follow [Scores](../src/pages/Scores.tsx) for results. Keep the score centered, allow team names to wrap and check missing crests. Preserve team and game links.
- Use [Players](../src/pages/Players.tsx) for mobile stat blocks. For side-by-side comparisons keep row labels visible and let only the table scroll, as in [Compare](../src/pages/Compare.tsx).

## Start a page

1. Write the question it answers. For “Who led Division I in goals?” use **Goals** as the heading and “NCAA Division I · 2026 · Regular season” as context. Remove duplicate labels like “Leaders / Stat leaders.”
2. Put the relevant controls, qualification rule and source within the same section as the answer. Keep the current selection in shared URLs where supported.
3. Choose a layout below. Start with the shared primitives in [ui.tsx](../src/components/ui.tsx). Use the [shared theme tokens](../src/styles.css) and [Scorebook layouts](../src/scorebook.css) in both themes.
4. Check the narrow layout, dark theme, missing data and keyboard path before shipping.

| Page | First screen | Then |
| --- | --- | --- |
| Home | LAXDB masthead, “Find a player”, labeled search, short coverage line | Selected competition and metric, with a note that players’ latest seasons can differ, then featured players and coverage detail |
| Directory or leaders | Subject, competition and season selectors, active metric, minimums, first rows | More results, definitions and related boards |
| Player or team | Portrait or crest, name, team, competition, position where applicable, one main action | Labeled season line, indexed career span, tabs, season table and chart |
| Scores or game | Date and competition, aligned team names, score and explicit status | Period totals, box score, source. Never show a future game as 0–0 |
| Compare | Selected names pinned above matching columns, scope and units | Group by scoring, possession and specialist stats. Explain any weighting before the first affected row |

## Signature

- Use a solid midnight masthead, 56px high, in both themes. Use the [LAXDB wordmark](../public/laxdb.svg) at 122px wide. Crossed gold lacrosse sticks form the X. Leave 8px clear space. Use the [standalone mark](../public/laxdb-icon.svg) for the favicon or beside a text label.
- Underline the current navigation item with a 3px yellow rule and set `aria-current="page"`. Use a short yellow rule on midnight for a section marker. Keep yellow off white paper.
- Let school and club identity come from real crests, portraits and series labels. Use a neutral initials block when a photo is absent. Keep the same footprint. The [homepage illustration](../public/lacrosse-print.webp) is decorative. Keep it separate from real player records and leave a clear background behind text.
- Use a 2px ink rule above each major table and 1px separators between rows. Reserve shadows for floating menus, dialogs and the compare tray. Let sections share an edge instead of nesting panels.

The footer theme menu defaults to **System** and follows device changes immediately. **Light** and **Dark** stay selected until the reader chooses System again.

## Colour reference

These roles come from the shared theme in [styles.css](../src/styles.css).

| CSS role | Light | Dark | Job |
| --- | --- | --- | --- |
| `--nav-bg` | `#092137` | `#092137` | Masthead with white type |
| `--ball` | `#FFD43B` | `#FFD43B` | Crease, active nav and focus on midnight |
| `--bg` | `#F4F6F5` | `#091522` | Page |
| `--card` | `#FFFFFF` | `#102437` | Data surface |
| `--text` | `#102538` | `#F3F7FA` | Names, values, headings |
| `--text-2` | `#485E6B` | `#B4C7D4` | Context, notes and labels |
| `--hairline` | `#CFD9DC` | `#395064` | Decorative separators only |
| `--accent` | `#006451` | `#67E4BE` | Links, focus, active metric text and control outlines |
| `--accent-soft` | `#DDF4EB` | `#163D3B` | Selected column or row |
| `--accent-fill` | `#006451` | `#006451` | Primary action with white text. Add a mint outline in dark mode |

Use underlines for inline links and a visible arrow for sort order. Keep W, L, OT and Final in text. Reserve result colours for outcomes. Test normal text at 4.5:1 or higher and meaningful boundaries, focus indicators and chart marks at 3:1 or higher against adjacent colours. Verify team colours separately in both themes.

## Type and spacing

| Use | Face | Size / line height | Weight |
| --- | --- | --- | --- |
| Short page titles | Barlow Condensed, Arial Narrow, sans-serif | 48/50 desktop, 36/40 phone | 800 |
| Player and team names in profiles | Same display family, proper case | 52/54 → 36/37 | 800 |
| Section title | Barlow Condensed | 24/27 | 800 |
| Score or primary total | System sans, tabular | 32/36 → 26/32 | 700 |
| Body, controls | System sans | 16/24 | 400 or 600 |
| Table values and names | System sans, tabular numbers | 14/20 | 400, 700 for selected stat |
| Context / column headers | System sans | 13/18 or 12/16 | 500 or 700 |

Use uppercase only for short labels, abbreviations and the wordmark. Limit tracking to 0.06em on labels. Preserve accents and full names, including on phones. The specimen uses locally available fonts. [The app](../src/main.tsx) bundles Barlow Condensed Latin 800 through Fontsource. Reuse the [shared styles](../src/scorebook.css) and test fallback wrapping.

Keep the existing 1180px maximum width. Use 24px side padding, 16px at 640px and below. Space related elements by 4 or 8px, groups by 16px and sections by 24–32px. At 900px and below, stack secondary content. Preserve the existing compact navigation breakpoint. Use 4px corners on controls, 6px on portraits, square table edges. Pills are for removable filters only.

## Component rules

- **Search and actions.** Use a persistent label, a 44px field and one solid action. Other actions use text or an outline. On phones keep Compare and Save visible and group Share and Card under More. Keep the command shortcut, field labels and focus return.
- **Filters.** Put selects on a common baseline. Use underlined tabs for views and a labeled select for a long metric list on narrow screens. Show the chosen metric even when filters collapse. Give touch controls at least 44×44px.
- **Tables.** Left-align names and right-align numeric headers and cells. Use tabular figures, consistent decimal precision per metric and units in the header. Target 44px rows with 12px horizontal padding. Bold and tint the active metric. Only sortable headers get buttons and the sorted header gets `aria-sort`. Use a caption and scoped headers. Retain keyboard-accessible definitions through Term.
- **Phones.** Keep rank, name, team and the deciding stat together. Use BlockList for longer rows with labeled secondary values. A short season table can stay a table. If extra columns require horizontal scrolling, contain it locally, pin the identifier and give a visible scroll cue.
- **Player images.** Use `PlayerAvatar` with the current team ID. Missing or broken headshots show initials over the team crest. When the crest is unavailable, show the initials alone.
- **Profiles.** Separate season and career with a rule and explicit years. Use role-appropriate measures such as saves and save percentage for goalies. Put the attempt count beside a percentage. Never merge box and field rates without explaining the scope.
- **Charts.** Label axes and series, pair colour with line pattern or marker shape and supply a table of values. Break lines across unreported seasons. Keep labels clear of marks. Use a zero baseline for bars.
- **States.** Zero means a reported zero. Show an em dash with an accessible “Not reported” label for unknowns. Explain an empty filter result and offer Clear filters. For failed loads retain selections and offer Retry. Reserve row height while loading and announce completion without moving focus.
- **Interaction.** Use a 2px focus outline with 3px offset. Match hover feedback on keyboard focus. Keep transitions to 120–200ms for controls, respect reduced motion and keep stats stationary. No automatic slide changes while someone reads a record.

## Ready to ship

Check 320, 390, 768, 1160, 1161 and 1440px, both themes and 200% zoom. Try a long name, missing crest, tied total, zero, missing season and an empty result. Tab through search, filters, sort, definitions and actions. Verify a shared link restores the view. Ask a reader to identify the leader, metric, competition, season and qualifying rule without opening a tooltip.
