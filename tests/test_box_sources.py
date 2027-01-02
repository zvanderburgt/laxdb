import importlib
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
box = importlib.import_module("collect-box-stats")


def team(tid):
    return {"gsTeamId": str(tid), "name": f"Club {tid}", "gsSeasonId": "22"}


def club(tid, gp, goals):
    return {"id": tid, "title": f"Club {tid}", "stats": {"gp": gp, "g": goals}}


def player(*clubs):
    return {"id": 7, "teams": clubs, "stats": {"gp": sum(t["stats"]["gp"] for t in clubs)}}


def payload(rows):
    return {"status": "success", "data": rows}


class BoxSources(unittest.TestCase):
    def test_transfers_keep_club_stats_and_ignore_unused_roster_slots(self):
        row = player(club(1, 4, 3), club(2, 2, 1), club(3, 0, 0))
        teams = {"1": team(1), "2": team(2)}
        lines = list(box.player_lines(teams, [row], "playoff", "players"))
        self.assertEqual([(r["gsTeamId"], r["type"], r["stats"]["g"]) for r in lines],
                         [("1", "playoffs", 3), ("2", "playoffs", 1)])
        for bad in ([row, row], [player(club(3, 1, 0))], [dict(row, stats={"gp": 7})]):
            with self.assertRaises(ValueError):
                list(box.player_lines(teams, bad, "playoff", "players"))

    def test_endpoints_have_distinct_phase_parameters(self):
        standings = {"team": {"id": 1, "title": "Club 1"}, "gameType": "regular_season",
                     "stats": {"GP": 4, "GF": 7}}
        gs = Mock()
        gs._get.side_effect = [payload([{"standings": [standings]}]),
                               payload([player(club(1, 2, 5))]), payload([player(club(1, 1, 1))])]
        lines, summary = box.collect_phase(gs, {"1": team(1)}, "22", "regular_season")
        self.assertEqual([c.args[0] for c in gs._get.call_args_list], [
            "/api/standings/22?type=regular_season",
            "/api/players/standings/22?limit=5000&gameType=regular_season",
            "/api/goalies/standings/22?limit=5000&gameType=regular_season"])
        self.assertEqual([r["role"] for r in lines], ["players", "goalies"])
        self.assertEqual((summary[0]["teamGoals"], summary[0]["playerGoals"]), (7, 6))
        for bad in ([], [{"standings": [dict(standings, gameType="overall")]}]):
            with self.assertRaises(ValueError):
                box.team_totals(bad, {"1": team(1)}, "regular_season")

    def test_refuse_incomplete_or_nonpublic_responses(self):
        gs = Mock(blocked=False)
        for result in (None, dict(payload([]), total=1), payload([{}] * box.LIMIT)):
            gs._get.return_value = result
            with self.assertRaises(ValueError):
                box.fetch(gs, "/test")
        gs.season_info.return_value = {"id": 22, "stats_year": box.SEASON, "sport": "boxla",
                                       "isPublic": True, "isPlayerStatsPublic": False}
        with self.assertRaises(ValueError):
            box.collect(gs, {"1": team(1)})

    def test_hands_require_skater_link_in_same_season(self):
        def table(label, season, pid):
            return (f'<table><tr><th>NAME</th><th>{label}</th></tr><tr><td>'
                    f'<a href="/seasons/{season}/players/{pid}">Pat</a></td><td>Left</td></tr></table>')
        self.assertEqual(box.shooting_hands(table("CT", 22, 6) + table("SH", 22, 7), "22"), {"7": "L"})
        self.assertEqual(box.shooting_hands(table("SH", 23, 7), "22"), {})

    def test_skip_cups_and_zero_appearances_in_netfront(self):
        row = dict(gp=4, gk=False, npId=1)
        reg = dict(competition="League", year=box.SEASON, phase="Regular", teamSlug="club",
                   rows=[row, dict(row, gp=0, npId=2)])
        with patch.object(box.nf, "fetch_team", return_value=(
                {"name": "Club"}, [reg, dict(reg, competition="Mann Cup")])):
            found = box.netfront(dict(netfrontSlug="club", teamId="t", leagueId="l"), "League")
        self.assertEqual(found["regular"]["rows"], [row])

    def test_compare_requires_unique_skaters_and_all_five_stats(self):
        stats = dict(gp=2, g=1, a=3, pts=4, pim=2)
        gs = dict(firstName="Pat", lastName="Test", stats=stats, role="players")
        other = dict(stats, name="PAT TEST", gk=False)
        self.assertEqual(box.compare([gs], dict(rows=[other]), []), (1, 0, 0))
        self.assertEqual(box.compare([gs], dict(rows=[dict(other, pim=0)]), []), (0, 1, 0))
        self.assertEqual(box.compare([gs, gs], dict(rows=[other]), []), (0, 0, 0))
        self.assertEqual(box.compare([gs], dict(rows=[dict(other, gk=True)]), []), (0, 0, 0))
        widget = dict(name="Pat Test", role="players", stats={k: str(v) for k, v in stats.items()})
        self.assertEqual(box.compare([dict(gs, stats=dict(stats, g=0))], dict(rows=[other]), [widget]),
                         (0, 1, 1))

    def test_rmll_season_and_phase_must_be_selected(self):
        page = """<option value="7757" selected>2026&nbsp;</option>
          <option value="regu" SELECTED>Regular</option>
          <tr><th>Player</th><th>Team</th><th>GP</th></tr>
          <tr><td><a href="javascript:ViewPlayer(12,0)">Pat</a></td><td>Blizz</td><td>3</td></tr>
          <tr><td>Other</td><td>Blizz</td><td>0</td></tr>"""
        rows = box.rmll.parse(page, 2026, "regu")
        self.assertEqual([r["playerId"] for r in rows], ["12"])
        self.assertEqual(rows[0]["teamId"], "t-rmll-junior-a-blizz")
        for year, phase in [(2027, "regu"), (2026, "plyo")]:
            with self.assertRaises(ValueError):
                box.rmll.parse(page, year, phase)


class BoxImport(unittest.TestCase):
    def setUp(self):
        self.imp = importlib.import_module("import-box-stats")
        self.club = dict(team(1), leagueId="league", teamId="t-club")
        self.data = dict(meta={}, leagues=[dict(id="league", name="League")], teams=[], players=[])
        self.row = dict(self.club, type="regular", role="players", year=box.SEASON, playerId="7",
                        firstName="Pat", lastName="Test", positions=["runner"], birthdate="2000-01-01",
                        stats=dict(gp=3, g=2, a=1, pts=3, pim=2))

    def merge(self, rows, official=(), held=()):
        return self.imp.merge(self.data, [self.club], rows, official, held)

    def test_split_replaces_combined_totals_and_replay_is_stable(self):
        combined = dict(self.row, stats=dict(gp=5, g=4, a=2, pts=6, pim=4))
        self.merge([combined])
        playoff = dict(self.row, type="playoffs", stats=dict(gp=2, g=2, a=1, pts=3, pim=2))
        result = self.merge([self.row, playoff])
        self.assertEqual((result["updated"], result["added"]), (1, 1))
        p, = self.data["players"]
        self.assertNotIn("dob", p)
        self.assertEqual([(s["type"], s["gp"]) for s in p["seasons"]], [("playoffs", 2), ("regular", 3)])
        self.assertEqual(self.merge([self.row, playoff]), {"accepted": 2})

    def test_duplicate_identity_and_held_team_never_add_appearances(self):
        self.assertEqual(self.merge([self.row, dict(self.row, playerId="8")])["ambiguous_club_name"], 2)
        self.assertEqual(self.merge([self.row], held={"t-club"})["team_held"], 1)
        self.assertFalse(self.data["players"])
        self.merge([self.row])
        self.assertEqual(self.merge([dict(self.row, type="playoffs")])["phase_held"], 1)
        self.assertEqual(len(self.data["players"][0]["seasons"]), 1)

    def test_rmll_requires_unique_official_totals(self):
        self.club["leagueId"] = self.imp.RMLL
        self.data["leagues"][0]["id"] = self.imp.RMLL
        row = dict(self.row, leagueId=self.imp.RMLL)
        widget = dict(self.club, type="regular", role="players", name="Pat Test",
                      stats=dict(gp="2", g="1", a="1", pts="2", pim="0"))
        widget.pop("gsTeamId")
        self.assertEqual(self.merge([row], [widget, widget])["rmll_unconfirmed"], 1)
        self.merge([row], [widget])
        self.assertEqual(self.data["players"][0]["seasons"][0]["pts"], 2)

    def test_held_report_tracks_each_observation_without_raw_bios(self):
        report = []
        self.imp.merge(self.data, [self.club], [self.row], [], {"t-club"}, report)
        self.assertEqual(report, [["team_held", "league", "t-club", "regular", "players", "7"]])

    def test_untracked_goalie_shots_do_not_generate_negative_saves(self):
        row = dict(self.row, role="goalies", stats=dict(self.row["stats"], sa=0, ga=12, gs=2,
                   ice_time=120, wins=1, losses=1, gaa=6, svpct=0))
        line = self.imp.season_line(row)
        self.assertIsNone(line["sv"])
        self.assertIsNone(line["svp"])

    def test_coverage_checks_previous_games_both_phases_and_goal_totals(self):
        goalie = dict(self.row, role="goalies", playerId="8", stats=dict(gp=3, g=0))
        regular = dict(self.club, type="regular", teamGP="3", teamGoals="3",
                       playerGoals="2", skaters="1", goalies="1")
        playoff = dict(self.club, type="playoffs", teamGP="0", teamGoals="0",
                       playerGoals="0", skaters="0", goalies="0")
        check = self.imp.check_collection
        coverage = [regular, playoff]
        rows = [self.row, goalie]
        held, games = check([self.club], coverage, rows, [])
        self.assertEqual(held, {"t-club"})
        for incomplete, lines in (([regular], rows), (coverage, rows[:1]), (coverage, rows * 2)):
            with self.assertRaises(ValueError):
                check([self.club], incomplete, lines, [])
        games["league/t-club/regular"] += 1
        with self.assertRaisesRegex(ValueError, "regressed"):
            check([self.club], coverage, rows, [], games)
