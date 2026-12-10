import * as fs from 'fs';
import * as path from 'path';
import { generateDeterministicBodies } from '../packages/physics/src/benchmark/benchmark';
import { createGravityDerivative } from '../packages/physics/src/forces/gravity';
import { Simulator } from '../packages/physics/src/engine/simulator';
import { velocityVerlet } from '../packages/physics/src/integrators/verlet';
import { G } from '../packages/physics/src/constants/physicalConstants';
import type { StateVector } from '../packages/physics/src/types/state';

/**
 * 2D motion (x, y, vx, vy) under softened 3D-law inverse-square gravity:
 *   F_ij = G * m_i * m_j * (r_j - r_i) / (|r_j - r_i|^2 + eps^2)^(3/2)
 *   U_ij = -G * m_i * m_j / sqrt(|r_j - r_i|^2 + eps^2)
 * Dynamical time formula: t_dyn = sqrt(R^3 / (G * M))
 */
export interface ColdCollapseSummaryRow {
    N: number;
    seed: number;
    epsilon: number;
    dt: number;
    tDyn: number;
    targetTime: number;
    totalSteps: number;
    maxRelEnergyError: number;
    finalRelEnergyError: number;
    exceeds1PctFlag: boolean;
    peakVirialRatioU: number;
    lateMeanVirialRatioU: number;
    finalVirialRatioU: number;
    peakVirialRatioW: number;
    lateMeanVirialRatioW: number;
    finalVirialRatioW: number;
    minRHalfMass: number;
    finalRHalfMass: number;
    lateMeanRHalfMass: number;
    minBoundFraction: number;
    finalBoundFraction: number;
    lateMeanBoundFraction: number;
    wallSeconds: number;
}

function measureDiagnostics(state: StateVector, masses: number[], epsilon: number) {
    const n = masses.length;
    const eps2 = epsilon * epsilon;
    let totalMass = 0;
    let comX = 0;
    let comY = 0;
    let comVx = 0;
    let comVy = 0;

    for (let i = 0; i < n; i++) {
        const ix = i * 4;
        const m = masses[i];
        totalMass += m;
        comX += m * state[ix];
        comY += m * state[ix + 1];
        comVx += m * state[ix + 2];
        comVy += m * state[ix + 3];
    }

    comX /= totalMass;
    comY /= totalMass;
    comVx /= totalMass;
    comVy /= totalMass;

    const ax = new Float64Array(n);
    const ay = new Float64Array(n);
    const phi = new Float64Array(n);
    let K = 0;
    let U = 0;

    for (let i = 0; i < n; i++) {
        const ix = i * 4;
        const mi = masses[i];
        const xi = state[ix];
        const yi = state[ix + 1];
        const dvx = state[ix + 2] - comVx;
        const dvy = state[ix + 3] - comVy;
        K += 0.5 * mi * (dvx * dvx + dvy * dvy);

        for (let j = i + 1; j < n; j++) {
            const jx = j * 4;
            const mj = masses[j];
            const dx = state[jx] - xi;
            const dy = state[jx + 1] - yi;
            const distSq = dx * dx + dy * dy + eps2;
            const dist = Math.sqrt(distSq);
            const invDist = 1 / dist;
            const invDist3 = invDist * invDist * invDist;

            const uPair = -G * mi * mj * invDist;
            U += uPair;
            phi[i] += uPair;
            phi[j] += uPair;

            const gInvDist3 = G * invDist3;
            const fi = gInvDist3 * mj;
            const fj = gInvDist3 * mi;
            ax[i] += fi * dx;
            ay[i] += fi * dy;
            ax[j] -= fj * dx;
            ay[j] -= fj * dy;
        }
    }

    // Clausius virial W = sum_i m_i * ((r_i - r_com) . a_i) and bound particle count
    let W = 0;
    let boundCount = 0;
    const radii = new Float64Array(n);

    for (let i = 0; i < n; i++) {
        const ix = i * 4;
        const mi = masses[i];
        const rx = state[ix] - comX;
        const ry = state[ix + 1] - comY;
        const dvx = state[ix + 2] - comVx;
        const dvy = state[ix + 3] - comVy;

        W += mi * (rx * ax[i] + ry * ay[i]);
        radii[i] = Math.hypot(rx, ry);

        const ei = 0.5 * mi * (dvx * dvx + dvy * dvy) + phi[i];
        if (ei < 0) boundCount++;
    }

    radii.sort();
    const rHalfMass = radii[Math.floor(n * 0.5)];
    const r90Mass = radii[Math.floor(n * 0.9)];

    const E = K + U;
    const virialRatioU = U !== 0 ? (2 * K) / Math.abs(U) : 0;
    const virialRatioW = W !== 0 ? (2 * K) / Math.abs(W) : 0;
    const boundFraction = boundCount / n;

    return { K, U, W, E, virialRatioU, virialRatioW, rHalfMass, r90Mass, boundFraction };
}

export function runColdCollapseStudy(outputDir: string): ColdCollapseSummaryRow[] {
    fs.mkdirSync(outputDir, { recursive: true });

    const N = 1000;
    const seeds = [42, 123, 999];
    const epsilons = [5, 40];
    const dts = [0.05, 0.025];
    const targetTime = 200; // >= 5 * tDyn (tDyn = sqrt(R^3 / (G * M)) = 35.3553)
    const sampleIntervalTime = 0.5;

    const summaryRows: ColdCollapseSummaryRow[] = [];
    const tsLines: string[] = [
        'seed,epsilon,dt,time,tOverTDyn,K,U,W,E,relEnergyError,virialRatioU,virialRatioW,rHalfMass,r90Mass,boundFraction',
    ];

    for (const seed of seeds) {
        for (const epsilon of epsilons) {
            for (const dt of dts) {
                const { state, masses } = generateDeterministicBodies(N, seed, 'COLD_COLLAPSE');
                let totalMass = 0;
                for (let i = 0; i < N; i++) totalMass += masses[i];
                const R = 500 * Math.cbrt(N / 1000);
                // Dynamical time: t_dyn = sqrt(R^3 / (G * M))
                const tDyn = Math.sqrt((R * R * R) / (G * totalMass));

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
                        diag0.W.toExponential(6),
                        diag0.E.toExponential(6),
                        '0.000000e+0',
                        diag0.virialRatioU.toFixed(6),
                        diag0.virialRatioW.toFixed(6),
                        diag0.rHalfMass.toFixed(4),
                        diag0.r90Mass.toFixed(4),
                        diag0.boundFraction.toFixed(4),
                    ].join(',')
                );

                let maxRelEnergyError = 0;
                let finalRelEnergyError = 0;
                let peakVirialRatioU = diag0.virialRatioU;
                let finalVirialRatioU = diag0.virialRatioU;
                let peakVirialRatioW = diag0.virialRatioW;
                let finalVirialRatioW = diag0.virialRatioW;
                let minRHalfMass = diag0.rHalfMass;
                let finalRHalfMass = diag0.rHalfMass;
                let minBoundFraction = diag0.boundFraction;
                let finalBoundFraction = diag0.boundFraction;

                let lateVirialUSum = 0;
                let lateVirialWSum = 0;
                let lateRHalfSum = 0;
                let lateBoundSum = 0;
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
                        if (diag.virialRatioU > peakVirialRatioU) peakVirialRatioU = diag.virialRatioU;
                        finalVirialRatioU = diag.virialRatioU;
                        if (diag.virialRatioW > peakVirialRatioW) peakVirialRatioW = diag.virialRatioW;
                        finalVirialRatioW = diag.virialRatioW;
                        if (diag.rHalfMass < minRHalfMass) minRHalfMass = diag.rHalfMass;
                        finalRHalfMass = diag.rHalfMass;
                        if (diag.boundFraction < minBoundFraction) minBoundFraction = diag.boundFraction;
                        finalBoundFraction = diag.boundFraction;

                        if (tNow >= 120) {
                            lateVirialUSum += diag.virialRatioU;
                            lateVirialWSum += diag.virialRatioW;
                            lateRHalfSum += diag.rHalfMass;
                            lateBoundSum += diag.boundFraction;
                            lateSamples++;
                        }

                        tsLines.push(
                            [
                                seed,
                                epsilon,
                                dt,
                                tNow.toFixed(2),
                                (tNow / tDyn).toFixed(4),
                                diag.K.toExponential(6),
                                diag.U.toExponential(6),
                                diag.W.toExponential(6),
                                diag.E.toExponential(6),
                                relErr.toExponential(6),
                                diag.virialRatioU.toFixed(6),
                                diag.virialRatioW.toFixed(6),
                                diag.rHalfMass.toFixed(4),
                                diag.r90Mass.toFixed(4),
                                diag.boundFraction.toFixed(4),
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
                    tDyn,
                    targetTime,
                    totalSteps,
                    maxRelEnergyError,
                    finalRelEnergyError,
                    exceeds1PctFlag: maxRelEnergyError > 0.01,
                    peakVirialRatioU,
                    lateMeanVirialRatioU: lateSamples > 0 ? lateVirialUSum / lateSamples : finalVirialRatioU,
                    finalVirialRatioU,
                    peakVirialRatioW,
                    lateMeanVirialRatioW: lateSamples > 0 ? lateVirialWSum / lateSamples : finalVirialRatioW,
                    finalVirialRatioW,
                    minRHalfMass,
                    finalRHalfMass,
                    lateMeanRHalfMass: lateSamples > 0 ? lateRHalfSum / lateSamples : finalRHalfMass,
                    minBoundFraction,
                    finalBoundFraction,
                    lateMeanBoundFraction: lateSamples > 0 ? lateBoundSum / lateSamples : finalBoundFraction,
                    wallSeconds,
                };
                summaryRows.push(row);

                console.log(
                    `seed=${seed} eps=${epsilon} dt=${dt} | maxDE=${row.maxRelEnergyError.toExponential(3)} ` +
                    `${row.exceeds1PctFlag ? '[FLAG>1%]' : ''} | late(2K/|U|)=${row.lateMeanVirialRatioU.toFixed(3)} ` +
                    `late(2K/|W|)=${row.lateMeanVirialRatioW.toFixed(3)} | lateR50=${row.lateMeanRHalfMass.toFixed(1)} ` +
                    `finalBound=${row.finalBoundFraction.toFixed(3)} | ${row.wallSeconds.toFixed(1)}s`
                );
            }
        }
    }

    const sumHeader = [
        'N',
        'seed',
        'epsilon',
        'dt',
        'tDyn',
        'targetTime',
        'totalSteps',
        'maxRelEnergyError',
        'finalRelEnergyError',
        'exceeds1PctFlag',
        'peakVirialRatioU',
        'lateMeanVirialRatioU',
        'finalVirialRatioU',
        'peakVirialRatioW',
        'lateMeanVirialRatioW',
        'finalVirialRatioW',
        'minRHalfMass',
        'finalRHalfMass',
        'lateMeanRHalfMass',
        'minBoundFraction',
        'finalBoundFraction',
        'lateMeanBoundFraction',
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
                r.tDyn.toFixed(4),
                r.targetTime,
                r.totalSteps,
                r.maxRelEnergyError.toExponential(6),
                r.finalRelEnergyError.toExponential(6),
                r.exceeds1PctFlag,
                r.peakVirialRatioU.toFixed(4),
                r.lateMeanVirialRatioU.toFixed(4),
                r.finalVirialRatioU.toFixed(4),
                r.peakVirialRatioW.toFixed(4),
                r.lateMeanVirialRatioW.toFixed(4),
                r.finalVirialRatioW.toFixed(4),
                r.minRHalfMass.toFixed(2),
                r.finalRHalfMass.toFixed(2),
                r.lateMeanRHalfMass.toFixed(2),
                r.minBoundFraction.toFixed(4),
                r.finalBoundFraction.toFixed(4),
                r.lateMeanBoundFraction.toFixed(4),
                r.wallSeconds.toFixed(2),
            ].join(',')
        ),
    ];

    fs.writeFileSync(path.join(outputDir, 'cold-collapse-summary.csv'), sumLines.join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(outputDir, 'cold-collapse-timeseries.csv'), tsLines.join('\n') + '\n', 'utf-8');

    return summaryRows;
}
