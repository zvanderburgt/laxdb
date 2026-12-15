import copy
import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import gamesheet
import player_identity as identity
import school_stats

main = runpy.run_path(str(SCRIPTS / "fetch-real-data.py"))
nf = runpy.run_path(str(SCRIPTS / "import-netfront-db.py"))
fetch = runpy.run_path(str(SCRIPTS / "fetch-netfront-db.py"))
merge = runpy.run_path(str(SCRIPTS / "merge-now.py"))


def profile(pid, team="a", **fields):
    season = dict(teamId=team, leagueId="ncaa-d1", season="2026", type="regular",
                  gp=16, g=9, a=4, pts=13)
    return dict(id=pid, slug=pid, name="Sam Smith", teamId=team, leagueId="ncaa-d1",
                seasons=[season], position="A", **fields)


class Schools(unittest.TestCase):
    def test_overall_and_conference_never_overwrite_each_other(self):
        def table(label, goals):
            return (f"<table><caption>Individual {label} Scoring Statistics</caption>"
                    "<tr><th>Player</th><th>GP-GS</th><th>G</th><th>A</th><th>PTS</th></tr>"
                    f"<tr><td>Smith, Sam</td><td>16-4</td><td>{goals}</td><td>2</td>"
                    f"<td>{goals+2}</td></tr></table>")
        overall, split = table("Overall", 9), table("Conference", 4)
        for page in (overall + split, split + overall):
            self.assertEqual(main["parse_stats_page"](page)["sam smith"]["g"], 9)
            self.assertEqual(main["parse_stats_page"](page, conference=True)["sam smith"]["g"], 4)
        self.assertFalse(main["parse_stats_page"](split))

    def test_faceoff_denominator_uses_published_rate(self):
        self.assertEqual(main["faceoff_attempts"](187, 351, .533), 351)
        self.assertEqual(main["faceoff_attempts"](3, 7, .300), 10)
        self.assertEqual(main["faceoff_attempts"](7, 2), 9)

    def test_school_urls(self):
        self.assertEqual(school_stats.url("vmikeydets.com", "stats", 2026),
                         "https://vmikeydets.com/sports/lacrosse/stats/2026")
        self.assertTrue(school_stats.url("fightingirish.com", "stats", 2026).endswith("/2025-26"))

    def test_both_pdf_layouts(self):
        va = ("PLAYER GP-GS G A APG PTS SH\n"
              "7 Smith, Sam 17-16 34 43 2.53 77 109 .312 70 .642 3 2 0 19 29 5 0-0 - 1-1.0")
        nd = ("NAME YR POS GP GS G A PTS\n"
              "12 Sam Smith Sr A 16 16 34 23 57 3 0 32 15 7 0-0 99 34.3 61 61.6")
        self.assertEqual(next(school_stats.pdf_rows(va))["gb"], 19)
        self.assertEqual(next(school_stats.pdf_rows(nd))["sh"], 99)
        with self.assertRaises(ValueError):
            list(school_stats.pdf_rows(nd.replace(" 57 ", " 55 ")))

    def test_profile_box_score_totals(self):
        text = ("Home Individual Statistics\nPenn St.\n"
                "2 Smith, Sam * 2 1 3 6 4 1 4-7 1 0 1-60\nTotals 2 1 3 6")
        stats = school_stats.box_rows(text)[0]
        self.assertEqual((stats["gs"], stats["foA"], stats["pen"]), (1, 7, 1))
        with self.assertRaises(ValueError):
            school_stats.box_rows(text.replace("Totals 2", "Totals 3"))

    def test_wrong_year_rejected(self):
        with self.assertRaises(ValueError):
            list(school_stats.conference_rows("gocrimson.com", "2026", lambda url:
                 "2025 Harvard Men's Lacrosse Overall Team Stats team_id: '275'", []))


class Identity(unittest.TestCase):
    def test_no_name_only_dob_only_or_tie(self):
        a = profile("1", dob="2003-05-01")
        match = identity.match_import
        self.assertIsNone(match([a], a["name"], {"other"}))
        self.assertIsNone(match([a], "Other Smith", {"a"}, dob=a["dob"]))
        self.assertIsNone(match([a], a["name"], {"a"}, dob="2003-02-01"))
        self.assertIsNone(match([a, profile("2")], a["name"], {"a"}))
        self.assertIs(match([a], a["name"], {"other"}, dob=a["dob"]), a)

    def test_gamesheet_uses_club_evidence_and_retains_id(self):
        a = profile("1")
        row = dict(id=91, firstName="Sam", lastName="Smith", teams=[{"title": "Falcons"}])
        teams = {"a": {"name": "Falcons"}}
        self.assertEqual(gamesheet.match_row(row, [a], teams), (a, "a"))
        self.assertEqual(a["sourceIdentities"], ["gamesheet:91"])
        self.assertEqual(gamesheet.match_row(row, [profile("2"), profile("3")], teams), (None, None))

    def test_conflicting_provider_and_line_are_reviewed(self):
        a, b = profile("p-nf-101"), profile("p-nf-102")
        self.assertEqual(identity.evaluate_pair(a, b, {})["decision"], "review")
        b["id"] = "b"
        b["seasons"][0]["gp"] = 10
        self.assertEqual(identity.evaluate_pair(a, b, {})["decision"], "review")

    def test_match_collapses_one_season_retains_logs_and_sources(self):
        a, b = profile("p-nf-123"), profile("p-gs-23")
        logs = {a["id"]: [{"date": "2026-02-01"}],
                b["id"]: [{"date": "2026-02-01"}, {"date": "2026-02-02"}]}
        original = copy.deepcopy([a, b])
        result = main["merge_players"]([a, b], [], logs)
        self.assertEqual(len(result), 1)
        self.assertEqual(len(result[0]["seasons"]), 1)
        self.assertEqual(result[0]["sourceIdentities"], ["gamesheet:23", "netfront:123"])
        self.assertEqual(len(logs[result[0]["id"]]), 2)
        self.assertEqual([a, b], original)
        self.assertEqual(main["merge_players"](result, [], logs), result)

    def test_collision_repair_deterministic_and_blocks_ambiguous_logs(self):
        pair = [profile("x", "team-a"), profile("x", "team-b")]
        with self.assertRaises(ValueError):
            identity.unique_ids(pair, {"x": [{}]})
        rev = copy.deepcopy(pair[::-1])
        identity.unique_ids(pair, {})
        identity.unique_ids(rev, {})
        self.assertEqual(pair, rev[::-1])
        self.assertNotEqual(pair[0]["id"], pair[1]["id"])

    def test_provider_route_survives_rebuild(self):
        new = profile("p-nf-22")
        old = profile("original", sourceIdentities=["netfront:22"])
        data = {"meta": {"playerAliases": {}}, "players": [new]}
        logs = {new["id"]: [{"date": "2026-02-02"}]}
        merge["preserve_routes"](data, {"meta": {"playerAliases": {"prior": "original"}},
                                       "players": [old]}, logs)
        self.assertIn("original", logs)
        self.assertEqual(new["slug"], "original")
        self.assertEqual(data["meta"]["playerAliases"], {"prior": "original"})


class NetFront(unittest.TestCase):
    def test_preserve_phases_and_missing_data(self):
        args = ("nf-ojll", "team", 2026, dict(gp=6, g=5, a=7), "F")
        season = nf["season_row"](*args, "Regular")
        po = nf["season_row"](*args, "Playoffs")
        self.assertIsNone(season["sh"])
        self.assertNotEqual(identity.season_key(po), identity.season_key(season))
        self.assertTrue(nf["ambiguous_phase"]([season], po, False))
        self.assertFalse(nf["ambiguous_phase"]([season], po, True))
        with self.assertRaises(ValueError):
            nf["season_row"](*args, "Exhibition")

    def test_no_columnwise_maxima_or_partial_replacement(self):
        existing = profile("1")["seasons"][0]
        prior = existing.copy()
        for gp in (6, 16):
            nf["merge_row"](existing, dict(prior, gp=gp, g=12, a=1))
            self.assertEqual(existing, prior)

    def test_cached_year_still_fetches_missing_phase_and_current_year(self):
        years = {"1": {"year": 2025, "phase": "Regular"},
                 "2": {"year": 2025, "phase": "Playoffs"},
                 "3": {"year": 2026, "phase": "Regular"}}
        def parse(url):
            blocks = {(s["year"], s["phase"]): dict(**s, rows=[{}], competition="Test")
                      for s in years.values()}
            return {"name": "Team"}, years, blocks
        read = fetch["fetch_team"]
        with patch.dict(read.__globals__, get=lambda url: url, parse_team_page=parse):
            cache = {("club", 1, "Regular"), ("club", 3, "Regular")}
            self.assertEqual([r["seasonId"] for r in read("club", 2025, False, cache, 2026)[1]], [2, 3])
            self.assertEqual(len(read("club", 2025, False, cache, 0)[1]), 3)

    def test_integrity_failure_stops_publication(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            data = {"teams": [{"id": "a", "name": "Team", "slug": "a"}],
                    "players": [profile("x")], "leagues": [{"id": "ncaa-d1"}]}
            (path / "games.json").write_text("{}")
            for expected in (0, 1):
                (path / "data.json").write_text(json.dumps(data))
                status = subprocess.run([sys.executable, SCRIPTS / "check-data.py", "--directory", path],
                                        capture_output=True)
                self.assertEqual(status.returncode, expected, status.stdout + status.stderr)
                data["players"].append(profile("x"))


if __name__ == "__main__":
    unittest.main()
