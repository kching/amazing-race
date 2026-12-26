import "./index.css";

import { RaceViewport } from "./ui/RaceViewport";
import { SetupPanel } from "./ui/SetupPanel";
import { Standings } from "./ui/Standings";
import { WinnerBanner } from "./ui/WinnerBanner";
import { useRaceController } from "./ui/useRaceController";

export function App() {
  const controller = useRaceController();

  return (
    <div className="relative min-h-screen">
      {/* Fullscreen 3D scene */}
      <RaceViewport trackLength={controller.trackLength} state={controller.state} />

      {/* Overlay controls panel */}
      <aside className="fixed left-4 top-4 z-10 flex max-h-[calc(100vh-2rem)] w-80 flex-col gap-4 overflow-y-auto rounded-xl border border-zinc-700/60 bg-zinc-900/85 p-4 shadow-2xl backdrop-blur">
        <header>
          <h1 className="text-2xl font-bold">🐢 Amazing Race</h1>
          <p className="text-sm text-zinc-400">
            Pick a winner by racing tortoises to the finish line.
          </p>
        </header>
        <SetupPanel controller={controller} />
        <Standings controller={controller} />
        <p className="text-[11px] leading-relaxed text-zinc-500">
          Camera: drag to orbit · scroll to zoom · WASD / arrows to orbit
        </p>
      </aside>

      {/* Winner banner overlay */}
      <WinnerBanner controller={controller} />
    </div>
  );
}

export default App;