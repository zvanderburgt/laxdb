# Frontend review and redesign plan

[Scorebook style guide](scorebook.md) · [Player specimen](scorebook.html)

**Rollout update**  The shared Scorebook theme now covers all routes. Use the [style guide](scorebook.md) for new work. The review below records the original design and rollout proposal.

Reviewed the React components, stylesheet and saved [home](screenshots/home.png), [leaders](screenshots/leaders.png), [desktop profile](screenshots/player.png) and [phone profile](screenshots/player-mobile.png) images. The images are historical. For example, the home headline now inherits its colour. This is a design review, with proposed checks for the implementation pass.

## What makes the site feel generic?

The same rounded, raised treatment frames a player, a form and a leaderboard. In the saved home view the biggest elements are a database count and a rotating panel. The most recognizable lacrosse material — a real player beside a ranked list — takes less space. A cropped view of the controls could belong to almost any search app.

The strongest existing pattern is the profile’s season and career split. It answers two different questions without making someone change tabs. Keep that distinction, the tabular numbers, visible source notes, specialist metrics, keyboard search and phone-specific row layout.

| Area | Finding | Change and acceptance check |
| --- | --- | --- |
| [Chrome](../src/components/Chrome.tsx) and [CSS](../src/styles.css) | Frosted navigation, translucent segmented tracks, pill buttons and shadowed cards soften every boundary. | Introduce the crease mark, solid masthead and ruled sections. Check navigation near 1160px and keyboard visibility under sticky chrome. |
| [Leaders](../src/pages/Leaders.tsx) | Repeated title, three selectors, two rows of choices and a separate results panel push the first result about halfway down the saved 900px view. | Combine controls and results under one heading. At 1440×900 aim for ten complete rows with default filters. At 390×844 show the first three names and active values. Allow extra space for long methodology notes. |
| [Player](../src/pages/PlayerPage.tsx) | Four actions occupy two phone rows ahead of the numbers. Tags can multiply with awards, status and commitments. | Lead with portrait, name and team. Move secondary actions into More and awards into a linked summary. Check the season and indexed career span are visible at 390×844 for the reference profile. |
| [Home](../src/pages/Home.tsx) | A count-led pitch, shortcut pills, spotlight and repeated coverage counts compete with search. | Put player search first, follow with a dated leaders list and move coverage counts into one strip. Retain CMS editing, player discovery and manual spotlight navigation. Verify search and at least one leader appear at 390×844. |
| [Scores](../src/pages/Scores.tsx), [Game](../src/pages/Game.tsx) and [Compare](../src/pages/Compare.tsx) | These pages need stable alignment as names, game status and column counts change. | Use the same rules, type and spacing. Test an overtime result, a missing box score and comparison of two players with different coverage. |

## Implementation order

**Pilot implemented on Leaders.** The [shared CSS](../src/scorebook.css) now applies the new masthead across the site. The [homepage](../src/pages/Home.tsx) uses a search-first layout, a manually controlled player spotlight and a board covering each player’s latest season. Chromium checks with local data and simulated API responses showed 12 full default rows at 1440×900 and three at 390×844. Check the deployed API and collect reader feedback before promoting these styles across the site.

1. **Pilot on Leaders.** Capture current light and dark baselines. Add theme roles in [styles.css](../src/styles.css) and trial the table, heading and filters together. Preserve URL restoration, qualifying minimums, Term definitions and BlockList. Compare row counts and ask a reader to find a qualifying points leader and explain the scope.
2. **Promote the shared patterns.** Apply the successful pilot to [ui.tsx](../src/components/ui.tsx), including its radius helpers, then Chrome and the directories. Check the command palette, compare tray, mobile menu and CMS editor before changing global defaults.
3. **Apply the identity to profiles and home.** Use the specimen for type and alignment. Test a field attacker, box goalie, long team name and player without a photo. Keep existing team palette logic for charts. Coordinate homepage copy changes with [site defaults](../src/lib/site.ts) and CMS overrides.
4. **Finish the remaining routes.** Migrate scores, game, compare, team, league, history, origins, coaches, versus and roster views. Run the guide’s device and accessibility checks, refresh screenshots and reconcile the shipped token reference in [DESIGN.md](../DESIGN.md). Retire old styles only after checking all consumers.

Treat the row counts and first-screen targets as design goals. Preserve readable text and complete qualifications when they compete with density. No data, ranking or identity-matching changes are needed.
