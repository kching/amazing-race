import type { RaceController } from "./useRaceController";

export function WinnerBanner({ controller }: { controller: RaceController }) {
  const { state } = controller;
  if (state.phase !== "finished" || !state.winnerId) return null;
  const winner = state.participants.find((p) => p.id === state.winnerId);
  if (!winner) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-6 z-20 flex justify-center">
      <div className="pointer-events-auto flex items-center gap-4 rounded-xl border border-amber-400/50 bg-zinc-900/90 px-6 py-4 shadow-2xl backdrop-blur">
        <div>
          <p className="text-xs uppercase tracking-widest text-amber-300">Winner 🏁</p>
          <p className="text-2xl font-bold mt-2">🏆 {winner.name} 🏆</p>
        </div>
      </div>
    </div>
  );
}