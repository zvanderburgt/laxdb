import importlib
import json
from datetime import date
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import gamesheet
import ingest
import mcla
import results
import school_stats

core = importlib.import_module("fetch-real-data")
polls = importlib.import_module("fetch-rankings")
digital = importlib.import_module("fetch-digitalshift-api")
netfront = importlib.import_module("import-netfront-db")
saved = importlib.import_module("import-gs-pages")


def event(status):
    sides = [dict(homeAway=side, team=dict(displayName=side, id=n), score=str(n))
             for n, side in enumerate(["home", "away"], 1)]
    return dict(id=100, date="2026-02-02T01:30Z",
                competitions=[dict(status={"type": {"name": status}}, competitors=sides)])


class Finals(unittest.TestCase):
    def test_scoreboard_date_and_nonfinal_reconciliation(self):
        old = [{"date": f"2026-02-0{i}"} for i in range(1, 4)]

        def fetch(day):
            if day.day == 3:
                raise OSError("offline")
            return {"events": [] if day.day == 2 else [event("STATUS_CANCELED"),
                    event("STATUS_POSTPONED"), event("STATUS_FINAL")]}

        rows, failed = results.refresh_days(old, [date(2026, 2, i) for i in range(1, 4)], fetch)
        self.assertEqual(failed, ["2026-02-03"])
        self.assertEqual(rows[1:], [old[2]])
        self.assertEqual(rows[0]["date"], "2026-02-01")
        self.assertTrue(rows[0]["start"].startswith("2026-02-02"))
        self.assertEqual(rows[0]["eventId"], "100")

    def test_malformed_and_truncated_days_keep_old(self):
        old = [dict(date="2026-02-01")]
        for broken in ({}, {"events": None}, {"events": [{}] * 200}):
            rows, failed = results.refresh_days(old, [date(2026, 2, 1)], lambda _: broken)
            self.assertEqual(rows, old)
            self.assertTrue(failed)

    def test_pll_uses_pim_and_starts_and_preserves_points(self):
        item = dict(officialId="001", firstName="Player", lastName="One", slug="one",
                    team=dict(fullName="Club", location="City"), position="A", positionName="Attack",
                    stats=dict(gamesPlayed=5, gamesStarted=1, numPenalties=2, pim=1.5, goals=1, points=2))
        with patch.object(core, "get", return_value=json.dumps(dict(data=dict(items=[item])))):
            _, players = core.fetch_pll_years([2026])
        row = players[0]["seasons"][0]
        self.assertEqual((row["pen"], row["gs"], row["pts"]), (1.5, 1, 2))

    def test_no_unplayed_pll_games(self):
        zero = dict(eventStatus=3, homeScore=0, visitorScore=0)
        self.assertEqual(results.pll_games({"data": {"items": [zero, {"eventStatus": 2}]}}), [])


class Schools(unittest.TestCase):
    def test_ties_pagination_and_edition(self):
        header = "<tr><th>Rank</th><th>Name</th><th>Team</th><th>Per Game</th></tr>"

        def page(url):
            second = url.endswith("/p2")
            cells = ["-" if second else "1", "B" if second else "A", "Army", "G", "Sr", "3", "35", "11"]
            link = '' if second else '<a href="/stats/lacrosse-men/d1/current/individual/586/p2">'
            return "Through games May 25, 2026" + header + "<tr>" + "".join(
                f"<td>{v}</td>" for v in cells) + "</tr>" + link

        self.assertEqual(len(list(core.goalie_category(586, 2026, page))), 2)
        with self.assertRaises(ValueError):
            list(core.goalie_category(586, 2025, page))

    def test_school_and_season_required_and_unreported_field_untouched(self):
        teams = [dict(leagueId="ncaa-d1", name=k, id=k) for k in ("Army", "Navy")]
        players = [dict(name="Pat Smith", seasons=[dict(leagueId="ncaa-d1", season=y, teamId=t,
                         type="regular", gp=2, ga=12)]) for t, y in (("Navy","2026"),("Army","2025"),("Army","2026"))]
        stat = {("pat smith", "armywestpoint"): dict(gp=2, sv=10)}
        self.assertEqual(core.match_goalies(stat, players, teams), 1)
        self.assertEqual([p["seasons"][0].get("sv") for p in players], [None, None, 10])
        self.assertEqual(players[2]["seasons"][0]["ga"], 12)
        self.assertEqual(core.match_goalies(stat, players + [players[2]], teams), 0)

    def test_archived_title(self):
        self.assertTrue(school_stats.roster_year("<title>2025-26 Men's Lacrosse Roster</title>", 2026))
        self.assertFalse(school_stats.roster_year("<title>2026-27 Men's Lacrosse Roster</title>", 2026))
        self.assertFalse(school_stats.roster_year("<footer>2026</footer>", 2026))


class History(unittest.TestCase):
    def test_missing_history_keeps_independent_sections_and_years(self):
        old = {k: [1] * n for k, n in ingest.HISTORY_MIN.items()}
        old["records"] = {"sections": [{"rows": [1]}] * 13}
        old["allAmericans"] = [dict(division="D1", year=2026, teams=[dict(players=[1]*32)]*3)]
        fresh = dict(champions=[2]*110)
        ingest.preserve_history(fresh, old, [("D1", 2026)])
        self.assertEqual(fresh["allAmericans"], old["allAmericans"])
        self.assertEqual(fresh["champions"][0], 2)
        self.assertEqual(fresh["records"], old["records"])
        with self.assertRaises(ValueError):
            ingest.preserve_history({}, {}, [])

    def test_only_and_stale_do_not_erase_polls_or_repeat_history(self):
        with tempfile.TemporaryDirectory() as folder:
            latest, archive = Path(folder)/"latest", Path(folder)/"archive"
            records = [dict(key=k, rows=[{"rank": 1}], fetched="2026-01-01") for k in polls.SOURCES]
            ingest.write_json(latest, {"polls": records})
            ingest.write_json(archive, records)
            with patch.object(polls, "OUT", latest), patch.object(polls, "HISTORY", archive):
                with patch.object(polls, "fetch", side_effect=OSError()):
                    polls.refresh("rpi")
                result = json.loads(latest.read_text())["polls"]
                self.assertEqual([p.get("stale", False) for p in result], [False, True, False])
                with patch.object(polls, "fetch", return_value=records[1]):
                    polls.refresh("rpi")
                self.assertEqual(len(json.loads(archive.read_text())), 3)

    def test_shared_and_vacated_championships(self):
        table = (["Team", "Titles", "Years won"], [["A","2","1890, 1900"], ["B","1","1900"],
                                                    ["Syracuse","1","1989, 1990 [a]"]])
        with patch.object(core, "get", return_value=""), patch.object(core, "_wiki_tables", return_value=[table]):
            history = core.build_history([])
        self.assertEqual([(r["year"], r["team"]) for r in history["champions"]],
                         [(1989,"Syracuse"), (1900,"A / B"), (1890,"A")])


class Rosters(unittest.TestCase):
    def test_mcla_links_and_activity(self):
        card = """<title>2026 Roster | A</title><div class="player-tile uk-flex">
          <a href="/players/p-1"><div class="player-tile__meta">6' 2" 190 lbs</div>
          <div class="player-tile__location">One &amp; Two</div>"""
        self.assertEqual(mcla.roster(card, 2026)["p-1"],
                         dict(heightIn=74, weightLb=190, hometown="One & Two"))
        game = """<title>Sat Feb 7 2026 | A</title><table><tr><th>Player</th><th>G</th><th>A</th></tr>
          <tr><td><a href="/players/p-1">P</a></td><td>1</td><td>0</td></tr>
          <tr><td><a href="/players/p-2">Q</a></td><td>0</td><td>0</td></tr></table>"""
        self.assertEqual(list(mcla.game(game, 2026)), ["p-1"])
        self.assertIsNone(mcla.game(game, 2026)["p-1"]["foW"])
        with self.assertRaises(ValueError):
            mcla.game(game, 2025)

    def test_saved_partial_exports_retain_links_and_blanks(self):
        for block in saved.build_rows(False).values():
            self.assertTrue(block["partial"])
            self.assertTrue(all(r["seasonId"] == block["seasonId"] and r["playerId"].isdigit()
                                and not r["stats"]["sh"] for r in block["rows"]))

    def test_gamesheet_limits_and_failure_do_not_replace_complete_cache(self):
        with tempfile.TemporaryDirectory() as folder:
            client = gamesheet.GameSheet(folder, refresh=True)
            data = [{"id": i} for i in range(4)]
            with patch.object(client, "_get", side_effect=[{"data":data}, {"data":data[:1]},
                              {"data":data[:2], "total":4}, None]):
                self.assertEqual(client.players(1), data)
                self.assertEqual(client.players(1, 1), data[:1])
                self.assertEqual(client.players(1), data)
                self.assertEqual(client.players(1), data)

    def test_digitalshift_scopes_same_name_clubs(self):
        clubs = [dict(divisionId=i, name="Club", id=i) for i in (1, 2)]
        season = dict(id=10, type="Tournament", season="2026 playoffs", teams=clubs)
        with tempfile.TemporaryDirectory() as folder, patch.object(digital, "CACHE", folder), \
             patch.object(digital, "seasons_and_teams", return_value=[season]), \
             patch.object(digital, "partial", return_value="") as fetch, \
             patch.object(digital, "parse_roster", side_effect=lambda _: [{"name":"Pat"}]):
            result = digital.collect("nf-pnwjll", True)
            self.assertIn("tournament_id=10", fetch.call_args.args[1])
            self.assertEqual({r[0]["context"]["divisionId"] for r in next(iter(result.values())).values()}, {1,2})
        season["type"] = "League Play"
        self.assertIn("season_id=10", digital.roster_path(season, clubs[0]))

    def test_legacy_box_history_retained_without_copying_modern_feed(self):
        old = dict(id="old", name="Pat", seasons=[dict(leagueId="nf-l", teamId="t")],
                   careerLine={"gp":7})
        baseline = dict(teams=[dict(id="t", leagueId="nf-l")], players=[old, dict(old,id="p-nf-13")])
        fresh = dict(teams=[], leagues=[dict(id="nf-l")], players=[])
        netfront.seed_box_history(fresh, baseline)
        self.assertEqual(fresh["players"], [old])
        self.assertEqual(fresh["teams"], baseline["teams"])


class Reconciliation(unittest.TestCase):
    def test_mcla_scrimmages_are_excluded(self):
        tile = """<div class="game-opponent-tile game"><a href="/games/one"></a>
            <a href="/teams/test/2026">Test</a><span class="outcome">W</span>
            <div class="game-opponent-tile__type">Scrimmage</div>"""
        page = "<title>2026 Schedule | A</title>" + tile
        self.assertFalse(list(mcla.schedule(page, 2026)))
        self.assertEqual(len(list(mcla.schedule(page.replace("Scrimmage", "Divisional"), 2026))), 1)

    def test_mcla_both_sides_share_one_fetch_and_inconsistent_logs_are_withheld(self):
        players = [dict(id=n, name=n, seasons=[dict(season="2026", teamId=n, leagueId="mcla",
                       type="regular", gp=1, g=i)]) for i, n in enumerate(["A","B"])]
        teams = [dict(id=n, leagueId="mcla", slug="mcla-"+n) for n in ["A","B"]]
        calls = []

        def read(url):
            calls.append(url)
            return "<title>2026 Stats | Club</title>"

        def stats(page, team):
            return [dict(name=team, profile=team)]

        with patch.object(mcla, "roster", return_value={}), \
             patch.object(mcla, "schedule", return_value=[("/games/one","Club","W")]), \
             patch.object(mcla, "game", return_value={n: dict(date="2026-02-01", g=1) for n in ["A","B"]}):
            counts = mcla.enrich(players, teams, read, stats)
        self.assertEqual(calls.count(mcla.BASE + "/games/one"), 1)
        self.assertEqual((counts["conflicts"], counts["logs"]), (1, 1))
        self.assertNotIn("games", players[0])
        self.assertIn("mcla:2026:B:B", players[1]["sourceIdentities"])

    def test_roster_link_wins_over_display_name(self):
        page = """<title>Lacrosse vs Test on 2/7/2026</title>
            <table><tr><th>Player</th><th>G</th><th>A</th></tr>
            <tr><td><a href="/sports/mens-lacrosse/roster/p-smith/11">P Smith</a></td>
            <td>1</td><td>2</td></tr></table>"""
        _, lines = core.parse_boxscore(page, {"pat smith": {}}, references={"11":"pat smith"})
        self.assertEqual(lines["pat smith"]["a"], 2)
        self.assertIsNone(core.roster_reference(page.replace("/11", "/0")))

    def test_espn_alias_requires_provider_evidence(self):
        index = {"umass": {"id":"school"}}
        game = {"away": "Massachusetts MInutewomen", "awayId":"113"}
        self.assertEqual(ingest.espn_team(index, game, "away"), index["umass"])
        self.assertIsNone(ingest.espn_team(index, dict(game, awayId="999"), "away"))

    def test_empty_wiki_response_does_not_replace_good_text(self):
        franchise = importlib.import_module("fetch-franchises")
        with tempfile.TemporaryDirectory() as folder, patch.object(franchise, "CACHE", folder), \
             patch.object(franchise, "api", side_effect=[{"parse":{"wikitext":"record"}}, None]), \
             patch.object(franchise.time, "sleep"):
            self.assertEqual(franchise.wikitext("Team"), "record")
            self.assertEqual(franchise.wikitext("Team", True), "record")
            self.assertEqual(franchise.wikitext("Team"), "record")
