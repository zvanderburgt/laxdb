import { careerTotals } from "../src/lib/data";
import { peerGroupOf, rankGroup } from "../src/lib/peers";
import { pools, groupOf, similarityScore } from "../src/lib/similar";
import type { Player } from "../src/lib/types";

type Match = { slug: string; score: number };

// Compare each pair only once. Players are visited in slug order, so equal scores
// keep the same tie break as similarTo without sorting an entire group per player.
function matches(players: Player[]) {
  const result = new Map<string, Match[]>();
  const sizes = new Map<string, number>();
  for (const [group, { ids, z }] of pools(players)) {
    sizes.set(group, ids.length);
    const sorted = [...ids].sort((a, b) => a.slug.localeCompare(b.slug));
    const keys = [...new Set([...z.values()].flatMap(Object.keys))];
    const width = keys.length;
    const vectors = new Float64Array(sorted.length * width);
    const best = sorted.map((p, i) => {
      const features = z.get(p.id)!;
      keys.forEach((k, j) => { vectors[i * width + j] = features[k] ?? NaN; });
      const list: Match[] = [];
      result.set(p.slug, list);
      return list;
    });

    function keep(i: number, j: number, score: number) {
      const list = best[i];
      if (list.length === 6 && score <= list[5].score) return;
      let at = list.length;
      while (at && score > list[at - 1].score) at--;
      list.splice(at, 0, { slug: sorted[j].slug, score });
      if (list.length > 6) list.pop();
    }

    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        let sum = 0, count = 0;
        for (let k = 0; k < width; k++) {
          const diff = vectors[i * width + k] - vectors[j * width + k];
          if (Number.isNaN(diff)) continue;
          sum += diff * diff;
          count++;
        }
        if (count < 3 || sorted[i].id === sorted[j].id) continue;
        const score = similarityScore(sum, count);
        keep(i, j, score);
        keep(j, i, score);
      }
    }
  }
  return { result, sizes };
}

export function profileSnapshots(players: Player[]) {
  const { result, sizes } = matches(players);
  const points = new Map(players.map((p) => [p.slug, careerTotals(p).pts]));
  const rosters = new Map<string, Set<Player>>();
  const seasons = new Map<string, Set<Player>>();
  const add = (index: Map<string, Set<Player>>, key: string, p: Player) => {
    if (!index.has(key)) index.set(key, new Set());
    index.get(key)!.add(p);
  };
  for (const p of players) {
    for (const s of p.seasons) {
      add(rosters, s.teamId + "|" + s.season, p);
      add(seasons, p.leagueId + "|" + s.season, p);
    }
  }

  const groups = new Map<string, { ranks: ReturnType<typeof rankGroup>; size: number }>();
  return players.map((p) => {
    const mates = new Set<Player>();
    let latest = "";
    for (const s of p.seasons) {
      if (s.season > latest) latest = s.season;
      for (const mate of rosters.get(s.teamId + "|" + s.season)!) if (mate !== p) mates.add(mate);
    }
    const codes = peerGroupOf(p.position);
    const period = p.leagueId + "|" + latest;
    const key = period + "|" + codes.join(",");
    let group = groups.get(key);
    if (!group) {
      const peers = [...(seasons.get(period) ?? [])].filter((x) => codes.includes(x.position));
      group = { ranks: rankGroup(peers, latest, p.position === "G"), size: peers.length };
      groups.set(key, group);
    }
    const top = [...mates].map((m) => m.slug)
      .sort((a, b) => points.get(b)! - points.get(a)! || a.localeCompare(b)).slice(0, 6);
    return {
      key: "profile:" + p.slug,
      body: {
        peers: group.ranks.get(p.id) ?? [], mates: top, similar: result.get(p.slug) ?? [],
        counts: { mates: mates.size, peerPool: group.size, groupPool: sizes.get(groupOf(p)) ?? 0 },
      },
    };
  });
}
