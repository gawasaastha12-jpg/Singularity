import * as fs from 'fs';
import * as path from 'path';
import { generateDeterministicBodies } from '../packages/physics/src/benchmark/benchmark';
import { createGravityDerivative } from '../packages/physics/src/forces/gravity';
import { Simulator } from '../packages/physics/src/engine/simulator';
import { velocityVerlet } from '../packages/physics/src/integrators/verlet';
import { G } from '../packages/physics/src/constants/physicalConstants';
import type { StateVector } from '../packages/physics/src/types/state';

export interface ColdCollapseSummaryRow {
    N: number;
    seed: number;
    epsilon: number;
    dt: number;
    tFreeFall: number;
    targetTime: number;
    totalSteps: number;
    maxRelEnergyError: number;
    finalRelEnergyError: number;
    exceeds1PctFlag: boolean;
    peakVirialRatio: number;
    lateMeanVirialRatio: number;
    finalVirialRatio: number;
    minRHalfMass: number;
    finalRHalfMass: number;
    lateMeanRHalfMass: number;
    wallSeconds: number;
}

function measureDiagnostics(state: StateVector, masses: number[], epsilon: number) {
    const n = masses.length;
    const eps2 = epsilon * epsilon;
    let K = 0;
    let U = 0;
    let totalMass = 0;
    let comX = 0;
    let comY = 0;

    for (let i = 0; i < n; i++) {
        const ix = i * 4;
        const m = masses[i];
        const vx = state[ix + 2];
        const vy = state[ix + 3];
        K += 0.5 * m * (vx * vx + vy * vy);
        totalMass += m;
        comX += m * state[ix];
        comY += m * state[ix + 1];

        for (let j = i + 1; j < n; j++) {
            const jx = j * 4;
            const dx = state[jx] - state[ix];
            const dy = state[jx + 1] - state[ix + 1];
            const dist = Math.sqrt(dx * dx + dy * dy + eps2);
            U -= (G * m * masses[j]) / dist;
        }
    }

    comX /= totalMass;
    comY /= totalMass;

    // Radii relative to center of mass for half-mass radius
    const radii = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const ix = i * 4;
        radii[i] = Math.hypot(state[ix] - comX, state[ix + 1] - comY);
    }
    radii.sort();
    const rHalfMass = radii[Math.floor(n * 0.5)];
    const r90Mass = radii[Math.floor(n * 0.9)];

    const E = K + U;
    const virialRatio = U !== 0 ? (2 * K) / Math.abs(U) : 0;

    return { K, U, E, virialRatio, rHalfMass, r90Mass };
}

export function runColdCollapseStudy(outputDir: string): ColdCollapseSummaryRow[] {
    fs.mkdirSync(outputDir, { recursive: true });

    const N = 1000;
    const seeds = [42, 123, 999];
    const epsilons = [5, 40];
    const dts = [0.05, 0.025];
    const targetTime = 200; // > 5 free-fall times (sqrt(500^3/1e5)=35.36 -> 5*t_ff=176.8; disk t_ff=39.27 -> 5*t_ff=196.3)
    const sampleIntervalTime = 0.5; // Identical physical times t = 0, 0.5, ..., 200

    const summaryRows: ColdCollapseSummaryRow[] = [];
    const tsLines: string[] = [
        'seed,epsilon,dt,time,tOverTff,K,U,E,relEnergyError,virialRatio,rHalfMass,r90Mass',
    ];

    for (const seed of seeds) {
        for (const epsilon of epsilons) {
            for (const dt of dts) {
                const { state, masses } = generateDeterministicBodies(N, seed, 'COLD_COLLAPSE');
                let totalMass = 0;
                for (let i = 0; i < N; i++) totalMass += masses[i];
                const R = 500 * Math.cbrt(N / 1000);
                const tFreeFall = Math.sqrt((R * R * R) / (G * totalMass));

                const derivative = createGravityDerivative(masses, epsilon);
                const sim = new Simulator(state, derivative, {
                    dt,
                    epsilon,
                    integrator: velocityVerlet,
                });

                const totalSteps = Math.round(targetTime / dt);
                const sampleEverySteps = Math.round(sampleIntervalTime / dt);

                const diag0 = measureDiagnostics(state, masses, epsilon);
                const E0 = diag0.E;

                tsLines.push(
                    [
                        seed,
                        epsilon,
                        dt,
                        '0.00',
                        '0.0000',
                        diag0.K.toExponential(6),
                        diag0.U.toExponential(6),
                        diag0.E.toExponential(6),
                        '0.000000e+0',
                        diag0.virialRatio.toFixed(6),
                        diag0.rHalfMass.toFixed(4),
                        diag0.r90Mass.toFixed(4),
                    ].join(',')
                );

                let maxRelEnergyError = 0;
                let finalRelEnergyError = 0;
                let peakVirialRatio = diag0.virialRatio;
                let finalVirialRatio = diag0.virialRatio;
                let minRHalfMass = diag0.rHalfMass;
                let finalRHalfMass = diag0.rHalfMass;

                let lateVirialSum = 0;
                let lateRHalfSum = 0;
                let lateSamples = 0;

                const tStart = performance.now();
                for (let step = 1; step <= totalSteps; step++) {
                    sim.tick();
                    if (step % sampleEverySteps === 0 || step === totalSteps) {
                        const tNow = step * dt;
                        const st = sim.getState();
                        const diag = measureDiagnostics(st, masses, epsilon);
                        const relErr = Math.abs((diag.E - E0) / E0);

                        if (relErr > maxRelEnergyError) maxRelEnergyError = relErr;
                        finalRelEnergyError = relErr;
                        if (diag.virialRatio > peakVirialRatio) peakVirialRatio = diag.virialRatio;
                        finalVirialRatio = diag.virialRatio;
                        if (diag.rHalfMass < minRHalfMass) minRHalfMass = diag.rHalfMass;
                        finalRHalfMass = diag.rHalfMass;

                        if (tNow >= 120) {
                            lateVirialSum += diag.virialRatio;
                            lateRHalfSum += diag.rHalfMass;
                            lateSamples++;
                        }

                        tsLines.push(
                            [
                                seed,
                                epsilon,
                                dt,
                                tNow.toFixed(2),
                                (tNow / tFreeFall).toFixed(4),
                                diag.K.toExponential(6),
                                diag.U.toExponential(6),
                                diag.E.toExponential(6),
                                relErr.toExponential(6),
                                diag.virialRatio.toFixed(6),
                                diag.rHalfMass.toFixed(4),
                                diag.r90Mass.toFixed(4),
                            ].join(',')
                        );
                    }
                }
                const wallSeconds = (performance.now() - tStart) / 1000;

                const row: ColdCollapseSummaryRow = {
                    N,
                    seed,
                    epsilon,
                    dt,
                    tFreeFall,
                    targetTime,
                    totalSteps,
                    maxRelEnergyError,
                    finalRelEnergyError,
                    exceeds1PctFlag: maxRelEnergyError > 0.01,
                    peakVirialRatio,
                    lateMeanVirialRatio: lateSamples > 0 ? lateVirialSum / lateSamples : finalVirialRatio,
                    finalVirialRatio,
                    minRHalfMass,
                    finalRHalfMass,
                    lateMeanRHalfMass: lateSamples > 0 ? lateRHalfSum / lateSamples : finalRHalfMass,
                    wallSeconds,
                };
                summaryRows.push(row);

                console.log(
                    `seed=${seed} eps=${epsilon} dt=${dt} | maxDE=${row.maxRelEnergyError.toExponential(3)} ` +
                    `${row.exceeds1PctFlag ? '[FLAG>1%]' : ''} | peakVirial=${row.peakVirialRatio.toFixed(3)} ` +
                    `lateVirial=${row.lateMeanVirialRatio.toFixed(3)} | minR50=${row.minRHalfMass.toFixed(1)} ` +
                    `lateR50=${row.lateMeanRHalfMass.toFixed(1)} | ${row.wallSeconds.toFixed(1)}s`
                );
            }
        }
    }

    const sumHeader = [
        'N',
        'seed',
        'epsilon',
        'dt',
        'tFreeFall',
        'targetTime',
        'totalSteps',
        'maxRelEnergyError',
        'finalRelEnergyError',
        'exceeds1PctFlag',
        'peakVirialRatio',
        'lateMeanVirialRatio',
        'finalVirialRatio',
        'minRHalfMass',
        'finalRHalfMass',
        'lateMeanRHalfMass',
        'wallSeconds',
    ].join(',');
    const sumLines = [
        sumHeader,
        ...summaryRows.map((r) =>
            [
                r.N,
                r.seed,
                r.epsilon,
                r.dt,
                r.tFreeFall.toFixed(4),
                r.targetTime,
                r.totalSteps,
                r.maxRelEnergyError.toExponential(6),
                r.finalRelEnergyError.toExponential(6),
                r.exceeds1PctFlag,
                r.peakVirialRatio.toFixed(4),
                r.lateMeanVirialRatio.toFixed(4),
                r.finalVirialRatio.toFixed(4),
                r.minRHalfMass.toFixed(2),
                r.finalRHalfMass.toFixed(2),
                r.lateMeanRHalfMass.toFixed(2),
                r.wallSeconds.toFixed(2),
            ].join(',')
        ),
    ];

    fs.writeFileSync(path.join(outputDir, 'cold-collapse-summary.csv'), sumLines.join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(outputDir, 'cold-collapse-timeseries.csv'), tsLines.join('\n') + '\n', 'utf-8');

    return summaryRows;
}
