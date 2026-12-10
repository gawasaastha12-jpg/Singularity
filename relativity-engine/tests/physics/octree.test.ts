import { describe, it, expect } from 'vitest';
import { Octree, MAX_OCTREE_DEPTH } from '../../packages/physics/src/forces/octree';
import { createBarnesHutDerivative } from '../../packages/physics/src/forces/integrationAdapter';
import { createGravityDerivative } from '../../packages/physics/src/forces/gravity';
import { generateDeterministicBodies } from '../../packages/physics/src/benchmark/benchmark';
import { G } from '../../packages/physics/src/constants/physicalConstants';
import { hashFloat64Array } from '../../packages/physics/src/utils/hash';

describe('Octree coincident and nearly coincident bodies', () => {
    it('does not throw Octree max nodes exceeded for coincident bodies', () => {
        const masses = [10, 20, 30, 40];
        const state = new Float64Array([
            0, 0, 0, 0,
            0, 0, 0, 0,       // coincident with body 0
            100, 100, 0, 0,
            -100, -100, 0, 0,
        ]);

        const tree = new Octree(masses.length);
        expect(() => tree.build(state, masses)).not.toThrow();

        // Also when all bodies occupy the exact same coordinate (maxSpan === 0)
        const allSameState = new Float64Array([
            5, -3, 0, 0,
            5, -3, 0, 0,
            5, -3, 0, 0,
        ]);
        const sameTree = new Octree(3);
        expect(() => sameTree.build(allSameState, [10, 20, 30])).not.toThrow();
    });

    it('does not throw Octree max nodes exceeded for nearly coincident bodies', () => {
        // 200 tight pairs (400 bodies) separated by 1e-12 inside a 2000-wide box
        const pairCount = 200;
        const n = pairCount * 2;
        const masses = new Array(n).fill(10);
        const state = new Float64Array(n * 4);
        for (let p = 0; p < pairCount; p++) {
            const x = ((p % 20) - 10) * 100;
            const y = (Math.floor(p / 20) - 5) * 200;
            const i0 = (p * 2) * 4;
            const i1 = (p * 2 + 1) * 4;
            state[i0] = x;
            state[i0 + 1] = y;
            state[i1] = x + 1e-12;
            state[i1 + 1] = y + 1e-12;
        }

        const deriv = createBarnesHutDerivative(masses, 1e-3, 0.5);
        const out = new Float64Array(state.length);
        expect(() => deriv(state, out)).not.toThrow();
    });

    it('forces growNodes() to resize every per-node array and matches direct summation at theta = 0', () => {
        // 200 tight pairs (400 bodies) separated by 1e-12 inside a 2000-wide box -> > 3200 initial nodes
        const pairCount = 200;
        const n = pairCount * 2;
        const masses = new Array(n).fill(0).map((_, idx) => 5 + (idx % 7));
        const state = new Float64Array(n * 4);
        for (let p = 0; p < pairCount; p++) {
            const x = ((p % 20) - 10) * 100;
            const y = (Math.floor(p / 20) - 5) * 200;
            const i0 = (p * 2) * 4;
            const i1 = (p * 2 + 1) * 4;
            state[i0] = x;
            state[i0 + 1] = y;
            state[i1] = x + 1e-12;
            state[i1 + 1] = y + 1e-12;
        }

        const tree = new Octree(n);
        const initialMaxNodes = tree.maxNodes;
        tree.build(state, masses);

        expect(tree.nodeCount).toBeGreaterThan(initialMaxNodes);
        expect(tree.maxNodes).toBeGreaterThan(initialMaxNodes);
        // Confirm every per-node array matches tree.maxNodes capacity
        expect(tree.centerX.length).toBe(tree.maxNodes);
        expect(tree.centerY.length).toBe(tree.maxNodes);
        expect(tree.centerZ.length).toBe(tree.maxNodes);
        expect(tree.halfSize.length).toBe(tree.maxNodes);
        expect(tree.mass.length).toBe(tree.maxNodes);
        expect(tree.comX.length).toBe(tree.maxNodes);
        expect(tree.comY.length).toBe(tree.maxNodes);
        expect(tree.comZ.length).toBe(tree.maxNodes);
        expect(tree.child.length).toBe(tree.maxNodes * 8);
        expect(tree.bodyIndex.length).toBe(tree.maxNodes);
        expect(tree.leafTail.length).toBe(tree.maxNodes);

        const eps = 1e-3;
        const bhDeriv = createBarnesHutDerivative(masses, eps, 0);
        const directDeriv = createGravityDerivative(masses, eps);
        const outBH = new Float64Array(state.length);
        const outDirect = new Float64Array(state.length);

        bhDeriv(state, outBH);
        directDeriv(state, outDirect);

        for (let i = 0; i < outDirect.length; i++) {
            const scale = Math.max(1e-12, Math.abs(outDirect[i]));
            expect(Math.abs(outBH[i] - outDirect[i]) / scale).toBeLessThan(1e-12);
        }
    });

    it('matches direct sums for total mass and centre of mass at the root', () => {
        const masses = [12.5, 37.5, 50, 25, 15];
        const state = new Float64Array([
            10, 20, 0, 0,
            10, 20, 0, 0,             // coincident with body 0
            10 + 1e-12, 20 - 1e-12, 0, 0, // nearly coincident, shares leaf at maxDepth
            -400, 300, 0, 0,
            600, -500, 0, 0,
        ]);

        const tree = new Octree(masses.length);
        tree.build(state, masses);

        let totalMass = 0;
        let mx = 0;
        let my = 0;
        for (let i = 0; i < masses.length; i++) {
            totalMass += masses[i];
            mx += masses[i] * state[i * 4];
            my += masses[i] * state[i * 4 + 1];
        }

        expect(tree.mass[0]).toBeCloseTo(totalMass, 12);
        expect(tree.comX[0]).toBeCloseTo(mx / totalMass, 12);
        expect(tree.comY[0]).toBeCloseTo(my / totalMass, 12);
        expect(tree.comZ[0]).toBe(0);
    });

    it('never attracts itself, while bodies sharing a leaf attract each other one by one with softening', () => {
        // Distant anchors force box span ~2000 so three close bodies near (0,0) share a leaf at maxDepth
        const masses = [100, 250, 400, 1e-6, 1e-6];
        const eps = 0.05;
        const dx01 = 1e-12;
        const dy02 = 2e-12;
        const state = new Float64Array([
            0, 0, 0, 0,
            dx01, 0, 0, 0,
            0, dy02, 0, 0,
            -1000, -1000, 0, 0,
            1000, 1000, 0, 0,
        ]);

        // Verify bodies 0, 1, 2 actually share a leaf in the tree
        const tree = new Octree(masses.length, MAX_OCTREE_DEPTH);
        tree.build(state, masses);
        let sharedLeafBodies: number[] = [];
        for (let n = 0; n < tree.nodeCount; n++) {
            if (tree.bodyIndex[n] === 0) {
                let b = tree.bodyIndex[n];
                while (b !== -1) {
                    sharedLeafBodies.push(b);
                    b = tree.bodyNext[b];
                }
                break;
            }
        }
        expect(sharedLeafBodies).toEqual([0, 1, 2]);

        // Evaluate Barnes-Hut with theta=0 (exact) and compare body 0 against analytical pairwise softened sum
        const bhDeriv = createBarnesHutDerivative(masses, eps, 0);
        const outBH = new Float64Array(state.length);
        bhDeriv(state, outBH);

        const directDeriv = createGravityDerivative(masses, eps);
        const outDirect = new Float64Array(state.length);
        directDeriv(state, outDirect);

        // Analytical softened acceleration on body 0 from bodies 1, 2, 3, 4 (excluding self)
        let expectedAx0 = 0;
        let expectedAy0 = 0;
        for (let j = 1; j < masses.length; j++) {
            const dx = state[j * 4] - state[0];
            const dy = state[j * 4 + 1] - state[1];
            const distSq = dx * dx + dy * dy + eps * eps;
            const invDist3 = Math.pow(distSq, -1.5);
            expectedAx0 += G * masses[j] * dx * invDist3;
            expectedAy0 += G * masses[j] * dy * invDist3;
        }

        expect(outBH[2]).toBeCloseTo(expectedAx0, 15);
        expect(outBH[3]).toBeCloseTo(expectedAy0, 15);
        expect(outBH[2]).toBeGreaterThan(0); // body 1 attracts body 0 in +x
        expect(outBH[3]).toBeGreaterThan(0); // body 2 attracts body 0 in +y

        // Strictly coincident bodies with softening exert zero force on each other (no self-force / NaN)
        const coinMasses = [100, 200];
        const coinState = new Float64Array([10, 20, 0, 0, 10, 20, 0, 0]);
        const coinDeriv = createBarnesHutDerivative(coinMasses, eps, 0.5);
        const coinOut = new Float64Array(coinState.length);
        coinDeriv(coinState, coinOut);
        expect(coinOut[2]).toBe(0);
        expect(coinOut[3]).toBe(0);
        expect(coinOut[6]).toBe(0);
        expect(coinOut[7]).toBe(0);
    });

    it('remains deterministic across repeated builds and force evaluations', () => {
        const { state, masses } = generateDeterministicBodies(100, 42, 'RANDOM');
        // Inject coincident & nearly coincident pairs
        state[4] = state[0];
        state[5] = state[1];
        state[8] = state[0] + 1e-12;
        state[9] = state[1] - 1e-12;

        const d1 = createBarnesHutDerivative(masses, 1e-2, 0.5);
        const d2 = createBarnesHutDerivative(masses, 1e-2, 0.5);
        const out1 = new Float64Array(state.length);
        const out2 = new Float64Array(state.length);

        d1(state, out1);
        d2(state, out2);

        expect(hashFloat64Array(out1)).toBe(hashFloat64Array(out2));
        expect(out1).toEqual(out2);
    });

    it('matches direct summation within floating-point tolerance when theta = 0', () => {
        const { state, masses } = generateDeterministicBodies(80, 99, 'RANDOM');
        // Include coincident and nearly coincident bodies in the test set
        state[4] = state[0];
        state[5] = state[1];
        state[8] = state[0] + 1e-12;
        state[9] = state[1] + 1e-12;

        const eps = 1e-3;
        const bhDeriv = createBarnesHutDerivative(masses, eps, 0);
        const directDeriv = createGravityDerivative(masses, eps);

        const outBH = new Float64Array(state.length);
        const outDirect = new Float64Array(state.length);

        bhDeriv(state, outBH);
        directDeriv(state, outDirect);

        for (let i = 0; i < outDirect.length; i++) {
            const scale = Math.max(1e-12, Math.abs(outDirect[i]));
            expect(Math.abs(outBH[i] - outDirect[i]) / scale).toBeLessThan(1e-12);
        }
    });
});
