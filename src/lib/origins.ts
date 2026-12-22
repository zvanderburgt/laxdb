import { region, regionCode } from "./geo";

type Row = {
  code: string;
  name: string;
  country: "US" | "CA";
  players: number;
  share: number;
  per100k: number;
  programs: { id: string; n: number }[];
};

export type OriginPerson = { teamId: string; state?: string | null; school?: string | null };

/** The first occurrence in dataset order breaks ties for programmes and school names. */
export function summarizeOrigins(people: OriginPerson[]) {
  const total = people.length || 1;
  const byState = new Map<string, { players: number; programs: Map<string, number> }>();

  for (const p of people) {
    const code = regionCode(p.state);
    if (!code) continue;
    const entry = byState.get(code) ?? { players: 0, programs: new Map() };
    entry.players += 1;
    entry.programs.set(p.teamId, (entry.programs.get(p.teamId) ?? 0) + 1);
    byState.set(code, entry);
  }

  const out: Row[] = [];
  for (const [code, v] of byState) {
    const meta = region(code);
    if (!meta) continue;
    out.push({
      code,
      name: meta.name,
      country: meta.country,
      players: v.players,
      share: (v.players / total) * 100,
      per100k: (v.players / meta.pop) * 100000,
      programs: [...v.programs]
        .map(([id, n]) => ({ id, n }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 3),
    });
  }
  const rows = out.sort((a, b) => b.players - a.players);

  const d1 = people.filter((p) => p.school);
  const map = new Map<string, { name: string; players: number; programs: Map<string, number>; states: Map<string, number> }>();
  for (const p of d1) {
    const name = (p.school ?? "").trim();
    if (!name || name.length < 3) continue;
    const key = name.toLowerCase();
    const entry = map.get(key) ?? { name, players: 0, programs: new Map(), states: new Map() };
    entry.players += 1;
    entry.programs.set(p.teamId, (entry.programs.get(p.teamId) ?? 0) + 1);
    const st = regionCode(p.state);
    if (st) entry.states.set(st, (entry.states.get(st) ?? 0) + 1);
    map.set(key, entry);
  }
  const schools = [...map.values()]
    .filter((r) => r.players >= 2)
    .sort((a, b) => b.players - a.players)
    .slice(0, 40)
    .map((r) => ({
      name: r.name, players: r.players,
      state: [...r.states.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "",
      programs: [...r.programs.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3),
    }));
  return { rows, schools };
}

export type OriginSummary = ReturnType<typeof summarizeOrigins>;
