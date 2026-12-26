# AGENTS.md

## Project Overview
Single-page HTML application built with **Bun**, **React**, and **vanilla Three.js** (no `react-three-fiber` or `@react-three/*`). It simulates tortoises racing to a finish line to pick a random winner using per-tick initiative ordering and sequential distance rolls.

## Commands
- Install dependencies: `bun install`
- Dev server: `bun run dev`
- Typecheck: `bunx tsc --noEmit`
- Production build: `bun run build`
- Tests (logic/RNG): `bun test`

## Architecture & Boundaries
- `index.html`: Single-page entry mounting the React root.
- `src/ecs/`: Entity Component System
- `src/sim/`: Pure TypeScript simulation engine, sequential tick loop, RNG helpers, and race state types. No React or Three.js imports.
- `src/render/`: Imperative Three.js scene, lighting, camera controller, track geometry, and tortoise meshes/animations. No React state subscriptions inside the `requestAnimationFrame` loop.
- `src/ui/`: React controls (participant setup, start/reset, camera toggle, winner banner, standings).

## Core Invariants
1. **No R3F**: Do not introduce `react-three-fiber`, `drei`, or reconciler wrappers. Manage `WebGLRenderer`, `Scene`, `PerspectiveCamera`, geometries, materials, and disposal explicitly.
2. **Sequential Tick & No Tie-Breaks**: On each tick, roll initiative for all active tortoises, sort ascending (lowest number acts first), and evaluate Roll 2 (distance `>= 0`) one tortoise at a time. Stop immediately on the first tortoise to cross or reach the finish line—never defer to a tie-breaker.
3. **Deterministic-ready RNG**: Route all initiative and distance rolls through an injectable RNG interface so unit tests can verify bounds, order, and stop-on-first-crosser behavior.
4. **Simulation vs. Render**: Keep race logic in fixed/clamped ticks decoupled from display frame pacing. Interpolate mesh positions smoothly between ticks.
5. **GPU Cleanup**: Dispose geometries, materials, textures, controls, and WebGL contexts on unmount or scene rebuild.

## Coding Conventions
- Strict TypeScript (`noUncheckedIndexedAccess` preferred); avoid `any`.
- Keep per-frame allocations out of the render loop (reuse `Vector3`/scratch objects).
- Prefer small, pure modules for roll bounds, initiative sorting, and config validation.

## Assets
- Use cubes as placeholder models for tortoises, do not create 3D models as part of development.  

## Definition of Done
- `bunx tsc --noEmit` and `bun run build` pass.
- Race starts, rolls initiative ascending, advances sequentially with zero-distance steps allowed, halts immediately on the first finisher with no tie-breaks, and resets without WebGL leaks or console errors.
