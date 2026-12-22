import type { Player } from "./types";
import { data, teamById } from "./data";

/**
 * Where a player sits among his peers for the season he is being shown.
 * Comparisons stay inside one position group, league and season — "12th of 94
 * attackmen in Division I" is a claim we can defend from the data we hold.
 */

export type PeerRank = { label: string; rank: number; pool: number; value: string };

const GROUPS: Record<string, string[]> = {
  A: ["A"],
  F: ["F"],
  T: ["T", "M"],
  M: ["M", "SSDM"],
  D: ["D", "LSM"],
  FO: ["FO"],
  // a runner is a box skater whose feed never printed a position, so his peer pool is
  // every skater in the league rather than one code we cannot prove
  R: ["R", "F", "T", "D"],
  G: ["G"],
};

/** The position group a player is ranked inside. Exported so a caller building the pool in SQL
 * filters by exactly the codes `peerRanks` would have used — one definition, two places that read it. */
export const peerGroupOf = (position: string): string[] => GROUPS[position] ?? ["M", "SSDM"];

export function peerRanks(player: Player, players: Player[] = data.players): PeerRank[] {
  const season = player.seasons.reduce<string | null>(
    (best, s) => (!best || s.season > best ? s.season : best),
    null,
  );
  if (!season) return [];

  const codes = peerGroupOf(player.position);
  const peers = players.filter((p) => p.leagueId === player.leagueId && codes.includes(p.position));
  return rankGroup(peers, season, player.position === "G").get(player.id) ?? [];
}

/** Rank the entire group once when the importer builds every profile. */
export function rankGroup(peers: Player[], season: string, goalie: boolean): Map<string, PeerRank[]> {
  const ranks = new Map<string, PeerRank[]>();
  const values = new Map<string, number>();
  const goals = new Map<string, number>();
  for (const p of peers) {
    // The first line wins when a player changed clubs during a season.
    const s = p.seasons.find((x) => x.season === season);
    if (!s || !(s.gp >= 5)) continue;
    if (goalie) {
      values.set(p.id, s.sv + s.ga > 0 ? (s.sv / (s.sv + s.ga)) * 100 : 0);
    } else {
      values.set(p.id, (s.pts || 0) / s.gp);
      goals.set(p.id, (s.g || 0) / s.gp);
    }
  }
  function append(metric: Map<string, number>, label: string) {
    // Ties are broken by player id, independent of fetch or roster order.
    const sorted = [...metric].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    sorted.forEach(([id, value], i) => {
      const list = ranks.get(id) ?? [];
      list.push({ label, rank: i + 1, pool: sorted.length, value: goalie ? `${value.toFixed(1)}%` : value.toFixed(2) });
      ranks.set(id, list);
    });
  }
  append(values, goalie ? "Save %" : "Points / game");
  if (!goalie) append(goals, "Goals / game");
  return ranks;
}

/** Season label used in the copy, e.g. "2026 Division I". */
export function contextLabel(player: Player): string {
  const team = teamById.get(player.teamId);
  const league = data.leagues.find((l) => l.id === player.leagueId);
  return [team?.shortName, league?.short].filter(Boolean).join(" · ");
}
