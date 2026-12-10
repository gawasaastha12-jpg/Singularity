import * as fs from 'fs';
import * as path from 'path';
import { createGravityDerivative } from '../packages/physics/src/forces/gravity';
import { totalEnergy } from '../packages/physics/src/energy/totalEnergy';
import { Simulator } from '../packages/physics/src/engine/simulator';
import { velocityVerlet } from '../packages/physics/src/integrators/verlet';
import { G } from '../packages/physics/src/constants/physicalConstants';

interface KeplerRow {
    dt: number;
    stepsPerOrbitTheory: number;
    orbitsCompleted: number;
    totalSteps: number;
    tTheoryPeriod: number;
    tMeasuredMeanPeriod: number;
    relPeriodError: number;
    maxRelEnergyError: number;
    finalRelEnergyError: number;
    wallSeconds: number;
}

export function runKeplerExperiment(outputDir: string): KeplerRow[] {
    fs.mkdirSync(outputDir, { recursive: true });

    const m1 = 1000;
    const m2 = 1;
    const totalMass = m1 + m2;
    const masses = [m1, m2];
    const a = 100;
    const eccentricity = 0.5;
    const epsilon = 0;

    // Exact Kepler period: T = 2*pi * sqrt(a^3 / (G * (m1 + m2)))
    const tTheory = 2 * Math.PI * Math.sqrt((a * a * a) / (G * totalMass));
    const rApo = a * (1 + eccentricity);
    const vRelApo = Math.sqrt(((G * totalMass) / a) * ((1 - eccentricity) / (1 + eccentricity)));

    // Barycentric rest frame
    const r1 = -(m2 / totalMass) * rApo;
    const r2 = (m1 / totalMass) * rApo;
    const v1y = -(m2 / totalMass) * vRelApo;
    const v2y = (m1 / totalMass) * vRelApo;

    const initialState = new Float64Array([
        r1, 0, 0, v1y,
        r2, 0, 0, v2y,
    ]);

    const derivative = createGravityDerivative(masses, epsilon);
    const targetOrbits = 100;
    const dts = [0.2, 0.1, 0.05];

    const summaryRows: KeplerRow[] = [];
    const orbitRows: string[] = ['dt,orbitIndex,measuredPeriod,relPeriodError,relEnergyError'];

    for (const dt of dts) {
        const sim = new Simulator(initialState, derivative, {
            dt,
            epsilon,
            integrator: velocityVerlet,
        });
        const E0 = totalEnergy(initialState, masses, epsilon);
        const maxSteps = Math.ceil((targetOrbits * tTheory * 1.05) / dt);

        let prevDy = initialState[5] - initialState[1]; // 0
        let prevTime = 0;
        let lastCrossingTime = 0;
        let orbitsCompleted = 0;
        let maxRelEnergyError = 0;
        let finalRelEnergyError = 0;

        const t0 = performance.now();
        let step = 0;
        for (step = 1; step <= maxSteps; step++) {
            sim.tick();
            const st = sim.getState();
            const tNow = step * dt;
            const dx = st[4] - st[0];
            const dy = st[5] - st[1];

            // Detect upward crossing of y_rel = 0 at apoapsis (dx > 0)
            if (step > 1 && dx > 0 && prevDy < 0 && dy >= 0) {
                const frac = -prevDy / (dy - prevDy);
                const tCross = prevTime + frac * dt;
                orbitsCompleted++;
                const period = tCross - lastCrossingTime;
                lastCrossingTime = tCross;

                const E = totalEnergy(st, masses, epsilon);
                const relE = Math.abs((E - E0) / E0);
                if (relE > maxRelEnergyError) maxRelEnergyError = relE;
                finalRelEnergyError = relE;

                orbitRows.push(
                    [
                        dt,
                        orbitsCompleted,
                        period.toFixed(8),
                        (Math.abs(period - tTheory) / tTheory).toExponential(6),
                        relE.toExponential(6),
                    ].join(',')
                );

                if (orbitsCompleted >= targetOrbits) break;
            } else if (step % 25 === 0) {
                const E = totalEnergy(st, masses, epsilon);
                const relE = Math.abs((E - E0) / E0);
                if (relE > maxRelEnergyError) maxRelEnergyError = relE;
                finalRelEnergyError = relE;
            }

            prevDy = dy;
            prevTime = tNow;
        }

        const wallSeconds = (performance.now() - t0) / 1000;
        const meanPeriod = lastCrossingTime / orbitsCompleted;
        const relPeriodError = Math.abs(meanPeriod - tTheory) / tTheory;

        summaryRows.push({
            dt,
            stepsPerOrbitTheory: tTheory / dt,
            orbitsCompleted,
            totalSteps: step,
            tTheoryPeriod: tTheory,
            tMeasuredMeanPeriod: meanPeriod,
            relPeriodError,
            maxRelEnergyError,
            finalRelEnergyError,
            wallSeconds,
        });
    }

    const header = [
        'dt',
        'stepsPerOrbitTheory',
        'orbitsCompleted',
        'totalSteps',
        'tTheoryPeriod',
        'tMeasuredMeanPeriod',
        'relPeriodError',
        'maxRelEnergyError',
        'finalRelEnergyError',
        'wallSeconds',
    ].join(',');
    const lines = [
        header,
        ...summaryRows.map((r) =>
            [
                r.dt,
                r.stepsPerOrbitTheory.toFixed(2),
                r.orbitsCompleted,
                r.totalSteps,
                r.tTheoryPeriod.toFixed(8),
                r.tMeasuredMeanPeriod.toFixed(8),
                r.relPeriodError.toExponential(6),
                r.maxRelEnergyError.toExponential(6),
                r.finalRelEnergyError.toExponential(6),
                r.wallSeconds.toFixed(3),
            ].join(',')
        ),
    ];

    fs.writeFileSync(path.join(outputDir, 'kepler-summary.csv'), lines.join('\n') + '\n', 'utf-8');
    fs.writeFileSync(path.join(outputDir, 'kepler-orbits.csv'), orbitRows.join('\n') + '\n', 'utf-8');

    return summaryRows;
}
