# Singularity: A 2D N-Body Particle Simulation

Newtonian N-body simulation with Barnes-Hut approximation and symplectic integrators, in TypeScript.

## What it does

- **2D planar motion:** Evolves `[x, y, vx, vy]` per body in `Float64Array` buffers across six deterministic presets (`RANDOM`, `BINARY`, `SOLAR`, `THREE_BODY`, `COLD_COLLAPSE`, `COLLISION_SPHERE`).
- **Inverse-square gravity with Plummer softening:** Uses $F_{ij} \propto (r_{ij}^2 + \epsilon^2)^{-3/2}$ with `G = 1` in simulation units.
- **Direct and Barnes-Hut force solvers:** Pairwise $O(N^2)$ direct summation (`gravity.ts`) and a flat-array Barnes-Hut tree solver (`octree.ts`, `bhForce.ts`, `deterministicTraversal.ts`) using an 8-child node layout with `z = 0`, bounded tree depth (`MAX_OCTREE_DEPTH = 32`) with multi-body leaves, full node width (`2 * halfSize`) opening test, and target-bounds containment checks.
- **Velocity Verlet and RK4 integrators:** Symplectic Velocity Verlet (`verlet.ts`) and 4th-order Runge-Kutta (`rk4.ts`).
- **Deterministic seeded runs with replay:** Seeded Mulberry32 PRNG (`rng.ts`), binary snapshot serialization (`serializer.ts`, `replay.ts`), and FNV-1a state hashing (`hash.ts`).
- **Web Worker and `SharedArrayBuffer`:** Runs the simulation loop (`5,000` bodies by default in the web app) in a module Web Worker (`physics.worker.ts`) and streams `Float32` render positions via `SharedArrayBuffer` to React/Zustand (`AppUI.tsx`, `useSimulationStore.ts`).
- **Three.js `Points` rendering:** Renders particles as a single `THREE.Points` draw call with custom GLSL shaders (`BodyPoints.tsx`, `shaders.ts`) in `Research` mode (dots + numeric telemetry panel) and `Cosmos` mode (bloom, radial glow shader, and starfield background).

## Verified results

- **Two-body Kepler test (`100` orbits, `e = 0.5`, direct summation + Velocity Verlet):** Halving the time step reduces both the orbital period error and maximum relative energy error by about `4x` (measured relative period error `6.3e-5`, `1.6e-5`, `3.9e-6` for `dt = 0.2`, `0.1`, `0.05` in `relativity-engine/experiments/kepler-test.ts`).
- **Barnes-Hut at `theta = 0.5`, `5,000` bodies (`RANDOM` preset):** Median relative force error is about `1%` (`9.6e-3`) against direct summation; median single-step speedup is about `7x` at `5,000` bodies and `9.6x` at `8,000` bodies (measured in Node via Vite SSR).
- **Cold collapse (`N = 1000`, `3` seeds, softening `5` and `40`, `dt = 0.05` and `0.025`, direct summation):** Maximum relative energy error stayed below `0.07%` in all `12` runs; late-time Clausius virial ratio `2K/|W|` settled around `0.9` to `1.1`; final half-mass radius varied strongly by seed at large softening (`relativity-engine/experiments/cold-collapse-study.ts`).

## Limitations

- **2D only:** All simulation state and forces are 2D planar (`z = 0`); the octree uses an 8-child node layout with `z = 0`, not 3D physics.
- **Newtonian gravity only:** No general-relativistic or post-Newtonian terms are implemented.
- **No live-browser frame-rate testing:** Physics benchmarks and experiments were run in Node; live browser frame rates and UI controls were not tested in a running browser.
- **Performance:** Node benchmarks of Barnes-Hut (theta = 0.5) at 5,000 bodies measured roughly 74 to 280 ms per step depending on the scenario, so smooth real-time performance at that count is not established.
- **`SharedArrayBuffer` requirement:** `AppUI.tsx` allocates `SharedArrayBuffer` unconditionally with no fallback if cross-origin isolation (`COOP`/`COEP`) is unavailable.
- **Unwired UI overlays:** The octree debug mesh (`SET_DEBUG` / `OctreeOverlay.tsx`) and divergence vector overlay (`DivergenceVectors.tsx`) are not wired to worker data; particle trails, nebula effects, instanced rendering, and scientific charts/graphs are not implemented.
- **AI-assisted development:** Built with AI coding assistance and audited against code and numerical tests.

## History

An earlier units mismatch (`G = 6.67430e-11` in `physicalConstants.ts` while preset generators assumed `G = 1`) made gravitational potential energy negligible compared to initial kinetic energy; this was identified during auditing, fixed to `G = 1` with dynamical-time defaults and unit-consistent tests, and `43` stale compiled `.js` files that shadowed TypeScript sources in Vite and Vitest were removed.

## How to run

From the repository root:

```bash
# Install dependencies
npm install

# Start the development server (Vite with COOP/COEP headers)
npm run dev

# Run tests and type-check
npm test
npm run typecheck

# Build the web app for production
npm run build --workspace=app
```
