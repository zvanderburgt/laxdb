import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import mcla
import mcla_backfill as backfill
import mcla_crawl as crawl


BOX = """<title>Fri Feb 6 2026 | Florida @ Clemson | MCLA</title>
<span class="info__score info__result--away">7</span>
<span class="info__result--status">FINAL</span>
<span class="info__score info__result-home">19</span>
<div id="box-score"><table><a href="/teams/florida/2026/schedule">Florida</a>
<a href="/teams/clemson/2026/schedule">Clemson</a></table></div>
<table><tr><th>Player</th><th>G</th><th>A</th><th>GB</th><th>CTO</th></tr>
<tr><td><a href="/players/p">P</a></td><td>2</td><td>0</td><td>1</td><td>1</td></tr>
<tr><td><a href="/players/q">Q</a></td><td>0</td><td>0</td><td>0</td><td>0</td></tr></table>"""
SIDES = {"clemson": ("florida", "Florida", "W", (19, 7)), "florida": ("clemson", "Clemson", "L", (7, 19))}
PROFILE = """<h2>2026 Statistics By Game</h2><table>
<tr><td><a href="/games/one">02/6/2026</a></td><td><b><abbr>GP?</abbr></b>
<span class="value">Y</span></td></tr>
<tr><td><a href="/games/two">02/8/2026</a></td><td><b><abbr>GP?</abbr></b>
<span class="value">N</span></td></tr></table>"""


class ImportTests(unittest.TestCase):
    def test_schedule_keeps_only_game_path_and_opponent_label(self):
        for suffix in ["&amp;other", "%20extra", "+suffix", ""]:
            page = f"""<title>2026 Schedule | A</title><div class="game-opponent-tile game">
                <a href="/teams/florida/2026{suffix}">Florida</a>
                <span class='outcome'>W</span> <span class='score'>19 - 7</span>
                <a href="/games/one">Stats</a></div>"""
            self.assertEqual(list(mcla.fixtures(page, 2026)), [("/games/one", *SIDES["clemson"])])
            self.assertFalse(list(mcla.fixtures(page.replace("/2026", "/20260"), 2026)))

    def test_box_validation(self):
        zero = {}
        self.assertEqual(list(crawl.check_box(BOX, SIDES, zero)), ["p"])
        self.assertEqual(list(zero), ["q"])
        for bad in [BOX.replace("FINAL", "LIVE"), BOX.replace(">19<", ">20<"),
                    BOX.replace("/teams/florida", "/teams/other"), BOX.replace("2026", "2025")]:
            with self.assertRaises(ValueError):
                crawl.check_box(bad, SIDES)

    def test_only_confirmed_zero_rows(self):
        flags = backfill.participation(PROFILE)
        zero = {"/games/one": {"date": "2026-02-06"}, "/games/two": {"date": "2026-02-08"}}
        got = backfill.with_appearances({}, zero, flags, {"gp": 1})
        self.assertEqual(list(got), ["/games/one"])
        for rows, candidates, gp in [({}, zero, 2), ({}, {}, 1), ({"/games/two": {}}, zero, 1),
                                     ({}, {"/games/one": {"date": "2026-02-07"}}, 1)]:
            with self.assertRaises(ValueError):
                backfill.with_appearances(rows, candidates, flags, {"gp": gp})
        with self.assertRaises(ValueError):
            backfill.participation(PROFILE.replace("2026", "2025"))

    def test_profile_cannot_fill_missing_points_with_a_zero(self):
        zero = {"/games/one": {"date": "2026-02-06", "g": 0}}
        with self.assertRaises(ValueError):
            backfill.with_appearances({}, zero, backfill.participation(PROFILE), {"gp": 1, "g": 1})
        page = PROFILE.replace("</tr>", '<b><abbr>Goals</abbr></b><span class="value">1</span></tr>')
        with self.assertRaises(ValueError):
            backfill.participation(page, zero)
        self.assertEqual(list(backfill.profile_queue({"p": ("a", "id", {"gp": 1, "g": 1})},
                                                     {}, {"p": zero})), [])

    def test_conflicts_retain_previous_log(self):
        for field in ("gp", "g", "a", "gb", "ct", "foW", "foA", "sv", "ga"):
            old = {"id": [{"date": "2026-01-01", "opponent": "A"}]}
            issues = []
            backfill.reconcile({"p": ("team", "id", {"gp": 1, field: 0})}, old,
                               {"p": {"game": {field: 1}}}, {}, issues)
            self.assertEqual(issues[0]["fields"], [field])
            self.assertEqual(old["id"][0]["opponent"], "A")

    def test_replace_correction_is_idempotent_and_protects_prior_years(self):
        old = [{"date": "2025-01-01"}, {"date": "2026-02-06", "opponent": "A", "g": 1}]
        rows = {"one": dict(old[1], g=2, mclaGame="one")}
        result = backfill.replace_season(old, rows)
        self.assertEqual(result, [old[0], rows["one"]])
        self.assertEqual(backfill.replace_season(result, rows), result)
        with self.assertRaises(ValueError):
            backfill.replace_season(old, {})

    def test_rebuild_restores_prior_appearances_by_scoped_identity(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(backfill, "PUBLIC", Path(tmp)):
            player = {"leagueId": "mcla", "id": "old", "sourceIdentities": ["mcla:2026:a:p"],
                      "seasons": [{"season": "2026", "teamId": "t-mcla-a", "gp": 2}]}
            games = [{"date": "2026-01-01"}, {"date": "2026-01-02"}]
            (Path(tmp)/"data.json").write_text(json.dumps({"players": [player]}))
            (Path(tmp)/"games.json").write_text(json.dumps({"old": games}))
            rebuilt = dict(player, id="new", games=games[:1])
            other = dict(player, id="other", sourceIdentities=["mcla:2026:b:p"])
            backfill.retain_published([rebuilt, other])
            self.assertEqual(rebuilt["games"], games)
            self.assertNotIn("games", other)

    def test_profile_queue_requires_enough_verifiable_rows(self):
        people = {ref: ("team", ref, {"gp": 2}) for ref in ("a", "b", "c")}
        active = {"a": {"one": {}}, "b": {"one": {}, "two": {}}}
        zero = {ref: {"two": {}} for ref in people}
        self.assertEqual(list(backfill.profile_queue(people, active, zero)), ["/players/a"])


class QueueTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for name, value in (("CACHE", Path(tmp.name)), ("STATE", Path(tmp.name)/"queue")):
            ctx = patch.object(crawl, name, value)
            ctx.start()
            self.addCleanup(ctx.stop)

    def test_retry_after_persisted_on_interruption_and_resume(self):
        self.assertEqual(crawl.retry_seconds("Thu, 01 Jan 1970 00:04:00 GMT", 100), 140)
        limited = HTTPError("https://mcla.us", 429, "rate limited", {"Retry-After": "2000"}, None)
        first = crawl.Crawl()
        with patch.object(crawl, "request", side_effect=limited), patch("time.time", return_value=100), \
                patch("time.sleep", side_effect=[None, KeyboardInterrupt]), self.assertRaises(KeyboardInterrupt):
            first.fetch("games", ["/games/one"], lambda *_: "ok")
        first.close()
        second = crawl.Crawl()
        self.addCleanup(second.close)
        self.assertEqual(second.state["next_request"], 2100)
        with patch("time.time", return_value=200), patch("time.sleep") as sleep, \
                patch.object(crawl, "request", return_value="good") as request:
            second.fetch("games", ["/games/one"], lambda *_: "ok")
            sleep.assert_called_once_with(1900)
            second.fetch("games", ["/games/one"], lambda *_: "ok")
            request.assert_called_once()
        self.assertEqual(json.loads((crawl.STATE/"progress.json").read_text())["counts"], {"ok": 1})

    def test_retries_bounded_and_failed_pages_do_not_replace_cache(self):
        job = crawl.Crawl()
        self.addCleanup(job.close)
        path = "/games/one"
        with patch("time.sleep"), patch.object(crawl, "request", side_effect=TimeoutError) as request:
            job.fetch("games", [path], lambda *_: "ok")
            job.fetch("games", [path], lambda *_: "ok")
            self.assertEqual(request.call_count, 3)
        self.assertFalse(crawl.cache_path(path).exists())
        self.assertEqual(job.state["counts"]["failed"], 1)

    def test_single_worker(self):
        job = crawl.Crawl()
        self.addCleanup(job.close)
        with self.assertRaises(BlockingIOError):
            crawl.Crawl()
