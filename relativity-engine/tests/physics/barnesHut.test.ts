import { describe, it, expect } from 'vitest';
import { Octree } from '../../packages/physics/src/forces/octree';
import { createBarnesHutDerivative } from '../../packages/physics/src/forces/integrationAdapter';
import { createGravityDerivative } from '../../packages/physics/src/forces/gravity';
import { generateDeterministicBodies } from '../../packages/physics/src/benchmark/benchmark';
import {
    audit_approximationsPerformed,
    resetAuditCounters,
    traverseForBody,
} from '../../packages/physics/src/forces/deterministicTraversal';

describe('Barnes-Hut opening criterion and accuracy', () => {
    it('never causes self-attraction at theta = 1.2 even when ancestor width/distance < theta', () => {
        // Root covers [-1000, 1000] (width = 2000). Body 2 sits on the right boundary at (1000, 0).
        // With masses [5e6, 5e6, 1e6], root COM is at x = -817.7, distance = 1817.7 -> width/distance = 1.10 < 1.2.
        // Because root contains body 2, root must NOT be approximated as a monopole.
        const buildState = () =>
            new Float64Array([
                -1000, 0, 0, 0,
                -999, 0, 0, 0,
                1000, 0, 0, 0,
            ]);

        const state1 = buildState();
        const out1 = new Float64Array(state1.length);
        createBarnesHutDerivative([5e6, 5e6, 1], 1e-3, 1.2)(state1, out1);

        const state2 = buildState();
        const out2 = new Float64Array(state2.length);
        createBarnesHutDerivative([5e6, 5e6, 1e6], 1e-3, 1.2)(state2, out2);

        const state3 = buildState();
        const out3 = new Float64Array(state3.length);
        createBarnesHutDerivative([5e6, 5e6, 1e9], 1e-3, 1.2)(state3, out3);

        // Acceleration of body 2 must be completely independent of body 2's own mass
        expect(out2[10]).toBe(out1[10]);
        expect(out2[11]).toBe(out1[11]);
        expect(out3[10]).toBe(out1[10]);
        expect(out3[11]).toBe(out1[11]);

        // And it must match direct summation closely (no self-mass bias)
        const directOut = new Float64Array(state2.length);
        createGravityDerivative([5e6, 5e6, 1e6], 1e-3)(state2, directOut);
        expect(Math.abs(out2[10] - directOut[10]) / Math.abs(directOut[10])).toBeLessThan(1e-3);
        expect(out2[11]).toBe(0);

        // Single body at theta = 1.2 must experience zero acceleration
        const singleOut = new Float64Array(4);
        createBarnesHutDerivative([1e6], 1e-3, 1.2)(new Float64Array([10, 20, 0, 0]), singleOut);
        expect(singleOut[2]).toBe(0);
        expect(singleOut[3]).toBe(0);
    });

    it('uses full node width (2 * halfSize) rather than halfSize in the opening test', () => {
        // Anchors at (0, 400) and (400, 0) with mass 0 fix root bounds to [0, 400] x [0, 400] (halfSize = 200).
        // Bodies 0 & 1 sit in quadrant [0, 200] x [0, 200] (halfSize = 100, full width = 200, COM = (100, 100)).
        // Body 2 sits at (350, 100) in [200, 400] x [0, 200] (distance to (100, 100) = 250).
        // halfSize / distance = 100 / 250 = 0.4 (< 0.5), whereas fullWidth / distance = 200 / 250 = 0.8 (> 0.5).
        const masses = [100, 100, 100, 0, 0];
        const state = new Float64Array([
            99, 99, 0, 0,
            101, 101, 0, 0,
            350, 100, 0, 0,
            0, 400, 0, 0,
            400, 0, 0, 0,
        ]);

        const tree = new Octree(masses.length);
        tree.build(state, masses);
        const stack = new Int32Array(1024);
        const eps2 = 1e-6;

        // For body 2 at (350, 100), quadrant [0, 200]x[0, 200] has halfSize=100, fullWidth=200, distance=250.
        // halfSize/distance = 0.4 (< 0.5), fullWidth/distance = 0.8 (>= 0.5) -> must NOT approximate at theta = 0.5
        resetAuditCounters();
        const res05 = traverseForBody(2, 350, 100, 0, tree, eps2, 0.5, stack);
        expect(audit_approximationsPerformed).toBe(0);

        // At theta = 0.9, 200 / 250 = 0.8 < 0.9 -> DOES approximate [0, 200]x[0, 200]
        resetAuditCounters();
        const res09 = traverseForBody(2, 350, 100, 0, tree, eps2, 0.9, stack);
        expect(audit_approximationsPerformed).toBe(1);
        expect(res09.ax).not.toBe(res05.ax);
    });

    it('matches direct summation closely and scales error monotonically across theta values', () => {
        const N = 500;
        const eps = 1e-3;
        const { state, masses } = generateDeterministicBodies(N, 42, 'RANDOM');

        const directOut = new Float64Array(state.length);
        createGravityDerivative(masses, eps)(state, directOut);

        const thetas = [0, 0.3, 0.5, 0.7, 1.0, 1.2];
        const l2NormRatios: number[] = [];
        const perBodyRmsErrors: number[] = [];
        const medianErrors: number[] = [];
        const p99Errors: number[] = [];

        for (const theta of thetas) {
            const bhOut = new Float64Array(state.length);
            createBarnesHutDerivative(masses, eps, theta)(state, bhOut);

            let errSq = 0;
            let refSq = 0;
            let relSqSum = 0;
            const rels: number[] = [];

            for (let i = 0; i < N; i++) {
                const ix = i * 4 + 2;
                const dax = bhOut[ix] - directOut[ix];
                const day = bhOut[ix + 1] - directOut[ix + 1];
                const ax = directOut[ix];
                const ay = directOut[ix + 1];
                const e2 = dax * dax + day * day;
                const r2 = ax * ax + ay * ay;
                errSq += e2;
                refSq += r2;
                if (r2 > 0) {
                    const rel = Math.sqrt(e2 / r2);
                    rels.push(rel);
                    relSqSum += rel * rel;
                }
            }

            rels.sort((a, b) => a - b);
            const median = rels[Math.floor(rels.length / 2)];
            const p99 = rels[Math.min(rels.length - 1, Math.floor(rels.length * 0.99))];
            const perBodyRms = Math.sqrt(relSqSum / rels.length);
            const l2Ratio = Math.sqrt(errSq / refSq);

            medianErrors.push(median);
            p99Errors.push(p99);
            perBodyRmsErrors.push(perBodyRms);
            l2NormRatios.push(l2Ratio);
        }

        // theta = 0 matches direct summation to machine precision
        expect(perBodyRmsErrors[0]).toBeLessThan(1e-13);
        expect(medianErrors[0]).toBeLessThan(1e-13);
        expect(l2NormRatios[0]).toBeLessThan(1e-13);

        // Monotonic increase with theta across all error metrics
        for (let k = 1; k < thetas.length; k++) {
            expect(perBodyRmsErrors[k]).toBeGreaterThan(perBodyRmsErrors[k - 1]);
            expect(medianErrors[k]).toBeGreaterThan(medianErrors[k - 1]);
            expect(l2NormRatios[k]).toBeGreaterThan(l2NormRatios[k - 1]);
            expect(perBodyRmsErrors[k]).toBeGreaterThanOrEqual(medianErrors[k]);
        }

        // Practical accuracy bounds under full-width criterion
        expect(medianErrors[2]).toBeLessThan(1e-2);     // theta = 0.5 median
        expect(perBodyRmsErrors[2]).toBeLessThan(5e-2); // theta = 0.5 per-body RMS
        expect(p99Errors[2]).toBeLessThan(0.2);         // theta = 0.5 p99
        expect(l2NormRatios[2]).toBeLessThan(2e-3);     // theta = 0.5 aggregate L2 norm ratio
        expect(l2NormRatios[5]).toBeLessThan(2e-2);     // theta = 1.2 aggregate L2 norm ratio
    });
});
