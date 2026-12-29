import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

test("adding a search result loads the profile, teams and seasons before updating the comparison", async (t) => {
  const { outputFiles } = await build({
    entryPoints: ["src/lib/data.ts"],
    define: { "import.meta.env.BASE_URL": '"/"' },
    platform: "node", format: "esm", bundle: true, write: false,
  });
  const db = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
  const first = { id: "a", slug: "first", seasons: [{ g: 2 }] };
  const second = { id: "b", slug: "second", teamId: "club", leagueId: "league", seasons: [{ g: 4 }, { a: 3 }] };
  const initial = { route: "/player-set", players: [first], teams: [], leagues: [] };
  db.applyPlayerSet(initial);
  let response = initial;
  t.mock.method(global, "fetch", async (url) => {
    const params = new URL(url, "http://test.invalid").searchParams;
    assert.equal(params.get("path"), "/player-set");
    assert.equal(params.get("ids"), "a,b");
    return Response.json(response);
  });

  await assert.rejects(db.loadComparison(["a", "b"]), /Incomplete comparison/);
  assert.equal(db.playerById.has("b"), false);
  assert.equal(db.playerById.get("a"), first);

  response = {
    ...initial, players: [second, first],
    teams: [{ id: "club", slug: "team", shortName: "Club" }],
    leagues: [{ id: "league", name: "League" }],
  };
  await db.loadComparison(["a", "b"]);
  const added = db.playerById.get("b");
  assert.equal(db.careerTotals(added).pts, 7);
  assert.equal(db.teamOf(added).shortName, "Club");
  assert.equal(db.leagueOf(added).name, "League");
  assert.equal(db.careerTotals(db.playerById.get("a")).pts, 2);
});
