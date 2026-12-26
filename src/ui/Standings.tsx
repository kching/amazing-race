import type { RaceController } from "./useRaceController";

export function Standings({ controller }: { controller: RaceController }) {
  const { state, trackLength } = controller;
  const ranked = [...state.participants]
    .map((p) => ({ ...p, distance: state.distances.get(p.id) ?? 0 }))
    .sort((a, b) => b.distance - a.distance);

  if (ranked.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
        Standings · tick {state.tickCount}
      </h2>
      <ol className="flex flex-col gap-1.5">
        {ranked.map((entry, rank) => {
          const pct = Math.min((entry.distance / trackLength) * 100, 100);
          const isWinner = state.winnerId === entry.id;
          return (
            <li key={entry.id} className="relative overflow-hidden rounded bg-zinc-800">
              <div
                className={`absolute inset-y-0 left-0 ${isWinner ? "bg-amber-500/40" : "bg-emerald-500/25"}`}
                style={{ width: `${pct}%` }}
              />
              <div className="relative flex items-center justify-between px-2 py-1 text-sm">
                <span className="truncate">
                  {rank + 1}. {entry.name}
                  {isWinner && " 🏆"}
                </span>
                <span className="ml-2 shrink-0 tabular-nums text-zinc-400">
                  {entry.distance.toFixed(1)}m
                </span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}