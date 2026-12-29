import { useEffect, useRef, useState } from "react";
import "./index.css";

import { RaceViewport } from "./ui/RaceViewport";
import { SetupPanel } from "./ui/SetupPanel";
import { Standings } from "./ui/Standings";
import { WinnerBanner } from "./ui/WinnerBanner";
import { useIsMobile } from "./ui/useMediaQuery";
import { useRaceController, type RaceController } from "./ui/useRaceController";

/** Shared panel body: setup form, live standings, camera hints. */
function PanelContent({ controller }: { controller: RaceController }) {
  return (
    <>
      <SetupPanel controller={controller} />
      <Standings controller={controller} />
      <p className="text-[11px] leading-relaxed text-zinc-500">
        Camera: drag to orbit · scroll / pinch to zoom · WASD / arrows to orbit
      </p>
    </>
  );
}

function PanelHeader() {
  return (
    <header>
      <h1 className="text-2xl font-bold">🐢 Amazing Race</h1>
      <p className="text-sm text-zinc-400">
        Pick a winner by racing tortoises to the finish line.
      </p>
    </header>
  );
}

export function App() {
  const controller = useRaceController();
  const { state } = controller;
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(true);
  const prevPhaseRef = useRef(state.phase);

  // Mobile layout rules: collapse the sheet the moment the race starts so the
  // track stays visible, and re-open it after a mid-race reset. A finished ->
  // setup transition (rematch camera glide) is left collapsed on purpose to
  // avoid a flash of the sheet during the winner celebration.
  useEffect(() => {
    const prev = prevPhaseRef.current;
    prevPhaseRef.current = state.phase;
    if (!isMobile) return;
    if (state.phase === "running") setSheetOpen(false);
    else if (state.phase === "setup" && prev === "running") setSheetOpen(true);
  }, [isMobile, state.phase]);

  const leader = [...state.participants]
    .map((p) => ({ name: p.name, distance: state.distances.get(p.id) ?? 0 }))
    .sort((a, b) => b.distance - a.distance)[0];
  const winner = state.participants.find((p) => p.id === state.winnerId);

  const stripLabel = winner
    ? `🏆 ${winner.name} wins!`
    : leader
      ? `🐢 ${leader.name} · tick ${state.tickCount}`
      : "🐢 Add tortoises to race";

  return (
    <div className="relative min-h-dvh">
      {/* Fullscreen 3D scene */}
      <RaceViewport trackLength={controller.trackLength} state={controller.state} />

      {isMobile ? (
        sheetOpen ? (
          /* Mobile: bottom sheet with a collapse handle. */
          <aside
            className="fixed inset-x-0 bottom-0 z-10 flex max-h-[45dvh] flex-col rounded-t-2xl border-t border-zinc-700/60 bg-zinc-900/90 shadow-2xl backdrop-blur"
            style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
          >
            <button
              type="button"
              onClick={() => setSheetOpen(false)}
              aria-label="Hide controls"
              className="mx-auto flex shrink-0 cursor-pointer items-center justify-center px-6 pb-1 pt-2"
            >
              <span className="h-1.5 w-10 rounded-full bg-zinc-600" />
            </button>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pt-1">
              <PanelHeader />
              <PanelContent controller={controller} />
            </div>
          </aside>
        ) : (
          /* Mobile: compact strip keeps the race visible while racing. */
          <div
            className="fixed inset-x-0 bottom-0 z-10 px-3"
            style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
          >
            <button
              type="button"
              onClick={() => setSheetOpen(true)}
              className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-zinc-700/60 bg-zinc-900/90 px-4 py-3 text-left shadow-2xl backdrop-blur"
            >
              <span className="min-w-0 truncate text-sm font-medium">{stripLabel}</span>
              <span className="shrink-0 text-xs font-semibold text-emerald-400">
                Controls ▲
              </span>
            </button>
          </div>
        )
      ) : (
        /* Desktop: fixed left sidebar, unchanged behavior. */
        <aside className="fixed left-4 top-4 z-10 flex max-h-[calc(100dvh-2rem)] w-80 flex-col gap-4 overflow-y-auto overscroll-contain rounded-xl border border-zinc-700/60 bg-zinc-900/85 p-4 shadow-2xl backdrop-blur">
          <PanelHeader />
          <PanelContent controller={controller} />
        </aside>
      )}

      {/* Winner banner overlay */}
      <WinnerBanner controller={controller} />
    </div>
  );
}

export default App;