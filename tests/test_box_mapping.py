import importlib
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import box_mapping as mapping
import rmll

collector = importlib.import_module("collect-box-stats")
importer = importlib.import_module("import-box-stats")


class BoxMapping(unittest.TestCase):
    def setUp(self):
        self.seed = mapping.previous_map({})
        self.league = "nf-ojll"
        self.old = [t for t in self.seed if t["leagueId"] == self.league]
        self.clubs = [{"id": i + 101, "title": t["name"]} for i, t in enumerate(self.old)]
        self.info = dict(leagueId=300680, sport="boxla", isPublic=True, isPlayerStatsPublic=True,
                         id=27, stats_year="2027", title="2027 Ontario Junior Lacrosse League")

    def test_catalog_requires_correct_year_competition_and_visibility(self):
        self.assertTrue(mapping.matches(self.info, self.league, 2027))
        for changes in (dict(title="2026 Ontario Junior Lacrosse League"), dict(stats_year="2026"),
                        dict(title="Ontario Junior Lacrosse League: Pre-Season"), dict(leagueId=4),
                        dict(title="Mann Cup 2027"), dict(sport="fieldla"), dict(isPublic=False),
                        dict(isPlayerStatsPublic=False)):
            self.assertFalse(mapping.matches(dict(self.info, **changes), self.league, 2027))
        junior_c = dict(self.info, leagueId=1147891, title="2027 Ontario Junior C Lacrosse League: Regular Season")
        self.assertTrue(mapping.matches(junior_c, "nf-ojcll", 2027))

    def test_opener_advances_only_one_league(self):
        gs = Mock()
        gs.season_info.return_value = self.info
        rows = [dict(team=t, gameType="regular_season", stats=dict(GP=int(i < 2)))
                for i, t in enumerate(reversed(self.clubs))]
        fetch = Mock(side_effect=[[self.info], [{"standings": rows}]])
        teams, _ = mapping.discover(gs, fetch, self.league, self.old, [], 2027)
        self.assertEqual([t["teamId"] for t in teams], [t["teamId"] for t in self.old])
        self.assertEqual({t["year"] for t in teams}, {2027})
        self.assertEqual(teams[2]["teamId"], "t-ojbll-elora-hawks")
        active = teams + [t for t in self.seed if t["leagueId"] != self.league]
        meta = {"boxTeamGames": {"nf-ojll/club/regular": 20, "nf-msl/club/regular": 16}}
        self.assertEqual(mapping.check_transition(meta, active, []), {"nf-msl/club/regular": 16})
        self.assertEqual(importer.season_line(dict(teams[0], role="players", type="regular",
                         stats=dict(gp=1, g=1, a=0, pts=1)))["season"], "2027")
        with self.assertRaisesRegex(ValueError, "inconsistent"):
            mapping.check_transition(meta, [dict(active[0], teamId="t-wrong"), *active[1:]], [])

    def test_empty_next_season_keeps_last_publication_and_duplicates_stop(self):
        gs = Mock()
        current = dict(self.info, title="2026 Ontario Junior Lacrosse League", stats_year="2026", id=14861)
        gs.season_info.side_effect = [self.info, current]
        old_rows = [dict(team=dict(id=t["gsTeamId"], title=t["name"]),
                         gameType="regular_season", stats=dict(GP=18)) for t in self.old]
        fetch = Mock(side_effect=[[current, self.info], [], [{"standings": old_rows}]])
        self.assertEqual(mapping.discover(gs, fetch, self.league, self.old, [], 2027)[0], self.old)
        for bad in ([], [self.info, dict(self.info, id=28)]):
            with self.assertRaises(ValueError):
                mapping.discover(gs, Mock(return_value=bad), self.league, self.old, [], 2027)

    def test_names_are_league_scoped_and_expansion_is_deterministic(self):
        self.clubs[9]["title"] = "ST CATHARINES ATHLETICS"
        self.clubs.append(dict(id=991, title="New Town Bears"))
        other = [dict(leagueId="nf-ojbll", id="t-other", slug="other", name="New Town Bears")]
        result = mapping.resolve(self.league, 2027, "27", self.clubs, self.old, other)
        self.assertEqual(result[9]["teamId"], self.old[9]["teamId"])
        self.assertEqual(result[-1]["teamId"], "t-ojll-new-town-bears")
        self.assertEqual(result[-1]["netfrontSlug"], "")
        with self.assertRaisesRegex(ValueError, "rename"):
            mapping.resolve(self.league, 2027, "27", self.clubs[1:], self.old, other)

    def test_ambiguous_or_missing_teams_are_never_guessed(self):
        directory = [dict(leagueId=self.league, id="t-other", slug="other", name=self.clubs[0]["title"])]
        with self.assertRaisesRegex(ValueError, "ambiguous"):
            mapping.resolve(self.league, 2027, "27", self.clubs, self.old, directory)
        with self.assertRaisesRegex(ValueError, "changed within"):
            mapping.resolve(self.league, 2026, "14861", self.clubs, self.old, [])
        with self.assertRaisesRegex(ValueError, "incomplete"):
            mapping.check_transition({}, self.seed[1:], [])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            mapping.validate(self.seed + [self.seed[0]])

    def test_no_playoff_games_and_widget_new_club(self):
        gs = Mock()
        gs._get.return_value = {"status": "success", "data": []}
        t = self.old[0]
        lines, summary = collector.collect_phase(gs, {t["gsTeamId"]: t}, "14861", "playoff")
        self.assertEqual((lines, summary[0]["teamGP"]), ([], 0))
        clubs = [{"name": "Jr. A Bears", "teamId": "t-bears"}]
        self.assertEqual(rmll.resolve_team("Jr A Bears", clubs), "t-bears")
        with self.assertRaises(ValueError):
            rmll.resolve_team("Blizz", clubs)
