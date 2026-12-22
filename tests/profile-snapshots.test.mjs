import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: `export { profileSnapshots } from "./scripts/profile-snapshots";
               export { similarTo } from "./src/lib/similar";`,
    resolveDir: process.cwd(),
  },
  platform: "node", format: "esm", bundle: true, write: false,
});
const { profileSnapshots, similarTo } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));

test("profile snapshots keep full roster counts and exact scores across ties and missing stats", () => {
  const players = Array.from({ length: 36 }, (_, i) => ({
    id: String(i), slug: "player-" + i, leagueId: "league",
    position: i < 12 ? "G" : i % 2 ? "M" : "SSDM",
    heightIn: i % 2 ? 72 : undefined,
    seasons: [{
      teamId: "team", season: "2026", gp: 10, g: i % 5, a: 1, pts: i % 5 + 1,
      sh: i % 3 ? 20 : 0, gb: i % 4, sv: i + 5, ga: 10, foA: i, foW: 7,
    }],
  }));
  players[0].seasons.push({ ...players[0].seasons[0], sv: 999 });
  players[1].seasons[0].gp = 2;
  players[2].seasons = [];
  const profiles = profileSnapshots(players);
  for (const [i, { key, body }] of profiles.entries()) {
    assert.equal(key, "profile:" + players[i].slug);
    assert.deepEqual(body.similar, similarTo(players[i], 6, players).map(({ player, score }) =>
      ({ slug: player.slug, score })));
    assert.equal(body.counts.mates, i === 2 ? 0 : 34);
    assert.equal(body.mates.length, i === 2 ? 0 : 6);
    assert.ok(!body.mates.includes(players[i].slug));
  }
  assert.deepEqual(profiles[0].body.peers, [{ label: "Save %", rank: 10, pool: 10, value: "33.3%" }]);
  assert.deepEqual(profiles[1].body.peers, []);
  assert.deepEqual(profiles[2].body.peers, []);
  assert.equal(profiles[12].body.peers[0].pool, 24);
});
