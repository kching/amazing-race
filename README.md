# Tortoise Race Picker

A single-page **Bun + React + Three.js** web app that picks a random winner from a group by simulating a 3D tortoise race to the finish line. Built with imperative Three.js (no `react-three-fiber`).

## How the Race Works
Each simulation tick resolves sequentially—no simultaneous batching and no tie-breaks:
1. **Roll 1 (Initiative)**: Every tortoise rolls an initiative value; tortoises take turns in **ascending order** (lowest number goes first).
2. **Roll 2 (Distance)**: In that turn order, each tortoise rolls a non-negative step distance (may be `0`) and advances immediately.
3. **Finish condition**: The **first tortoise to cross the finish line wins** immediately, ending the race. Because turns are strictly sequential, ties cannot occur.

## Tech Stack
- **Runtime & bundler**: Bun
- **UI**: React + TypeScript
- **3D rendering**: Three.js (imperative scene/renderer management)

## Getting Started
```bash
bun install
bun run dev
