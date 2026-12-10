import * as fs from 'fs';
import * as path from 'path';
import {
    generateDeterministicBodies,
    SCENARIO_DEFAULTS,
    type ScenarioType,
} from './benchmark';
import { createGravityDerivative } from '../forces/gravity';
import { createBarnesHutDerivative } from '../forces/integrationAdapter';
import { totalEnergy } from '../energy/totalEnergy';
import { calculateTotalMomentum } from '../energy/physicsMetrics';
import { Simulator } from '../engine/simulator';
import { velocityVerlet } from '../integrators/verlet';
import { G } from '../constants/physicalConstants';
import type { StateVector } from '../types/state';

export interface ScenarioAuditRow {
    scenario: ScenarioType;
    method: 'DIRECT' | 'BH_0.3' | 'BH_0.5';
    stepLabel: 'dt' | 'dt/2';
    N: number;
    dt: number;
    epsilon: number;
    tDynCore: number;
    tDynBulk: number;
    targetTime: number;
    targetSteps: number;
    stepsCompleted: number;
    timeReached: number;
    bulkDynCompleted: number;
    coreDynCompleted: number;
    truncatedByBudget: boolean;
    wallSeconds: number;
    msPerStep: number;
    maxRelEnergyDrift: number;
    energyDriftFlagGT1Pct: boolean;
    maxAbsMomentumDrift: number;
    momentumNormDenom: number;
    momentumNormBasis: 'sum_m_abs_v0' | 'char_M_v_dyn';
    relMomentumDrift: number;
}

const BULK_TDYN: Record<ScenarioType, number> = {
    RANDOM: 1000,
    BINARY: 60,
    SOLAR: 88,
    THREE_BODY: 37.2,
    COLD_COLLAPSE: 35.4,
    COLLISION_SPHERE: 29.5,
};

function computeInitialSpeedMomentumSum(state: StateVector, masses: number[]): number {
    let sum = 0;
    for (let i = 0; i < masses.length; i++) {
        const ix = i * 4;
        sum += masses[i] * Math.hypot(state[ix + 2], state[ix + 3]);
    }
    return sum;
}

function computeCharacteristicMomentum(state: StateVector, masses: number[]): number {
    let totalMass = 0;
    let rSum = 0;
    for (let i = 0; i < masses.length; i++) {
        const ix = i * 4;
        totalMass += masses[i];
        rSum += Math.hypot(state[ix], state[ix + 1]);
    }
    const rMean = rSum / masses.length;
    const vChar = Math.sqrt((G * totalMass) / Math.max(rMean, 1e-6));
    return totalMass * vChar;
}

function runSingleConfiguration(
    scenario: ScenarioType,
    method: 'DIRECT' | 'BH_0.3' | 'BH_0.5',
    stepLabel: 'dt' | 'dt/2',
    N: number,
    seed: number,
    maxWallSecondsPerRun: number
): ScenarioAuditRow {
    const defaults = SCENARIO_DEFAULTS[scenario];
    const dt = stepLabel === 'dt' ? defaults.dt : defaults.dt * 0.5;
    const epsilon = defaults.epsilon;
    const tDynCore = defaults.dynamicalTime;
    const tDynBulk = BULK_TDYN[scenario];
    const targetTime = 3 * tDynBulk;
    const targetSteps = Math.ceil(targetTime / dt);

    const { state, masses } = generateDeterministicBodies(N, seed, scenario);
    const E0 = totalEnergy(state, masses, epsilon);
    const P0 = calculateTotalMomentum(state, masses);
    const sumAbsP0 = computeInitialSpeedMomentumSum(state, masses);
    const momentumNormBasis: 'sum_m_abs_v0' | 'char_M_v_dyn' =
        sumAbsP0 > 0 ? 'sum_m_abs_v0' : 'char_M_v_dyn';
    const momentumNormDenom =
        sumAbsP0 > 0 ? sumAbsP0 : computeCharacteristicMomentum(state, masses);

    const derivative =
        method === 'DIRECT'
            ? createGravityDerivative(masses, epsilon)
            : createBarnesHutDerivative(masses, epsilon, method === 'BH_0.3' ? 0.3 : 0.5);

    const sim = new Simulator(state, derivative, {
        dt,
        epsilon,
        integrator: velocityVerlet,
    });

    let maxRelEnergyDrift = 0;
    let maxAbsMomentumDrift = 0;
    let stepsCompleted = 0;
    let truncatedByBudget = false;

    // Sample energy (O(N^2)) every 25 steps so intermediate peaks are captured with <2% overhead
    const sampleEvery = Math.max(1, Math.min(25, Math.floor(targetSteps / 25)));
    const tStart = performance.now();

    for (let step = 1; step <= targetSteps; step++) {
        sim.tick();
        stepsCompleted = step;

        const shouldSample = step % sampleEvery === 0 || step === targetSteps;
        const elapsedSec = (performance.now() - tStart) / 1000;
        const overBudget = elapsedSec >= maxWallSecondsPerRun && step < targetSteps;

        if (shouldSample || overBudget) {
            const st = sim.getState();
            const E = totalEnergy(st, masses, epsilon);
            const relE = Math.abs((E - E0) / E0);
            if (relE > maxRelEnergyDrift) maxRelEnergyDrift = relE;

            const P = calculateTotalMomentum(st, masses);
            const dP = Math.hypot(P[0] - P0[0], P[1] - P0[1]);
            if (dP > maxAbsMomentumDrift) maxAbsMomentumDrift = dP;
        }

        if (overBudget) {
            truncatedByBudget = true;
            break;
        }
    }

    const wallSeconds = (performance.now() - tStart) / 1000;
    const timeReached = stepsCompleted * dt;
    const msPerStep = (wallSeconds * 1000) / Math.max(1, stepsCompleted);

    return {
        scenario,
        method,
        stepLabel,
        N,
        dt,
        epsilon,
        tDynCore,
        tDynBulk,
        targetTime,
        targetSteps,
        stepsCompleted,
        timeReached,
        bulkDynCompleted: timeReached / tDynBulk,
        coreDynCompleted: timeReached / tDynCore,
        truncatedByBudget,
        wallSeconds,
        msPerStep,
        maxRelEnergyDrift,
        energyDriftFlagGT1Pct: maxRelEnergyDrift > 0.01,
        maxAbsMomentumDrift,
        momentumNormDenom,
        momentumNormBasis,
        relMomentumDrift: maxAbsMomentumDrift / momentumNormDenom,
    };
}

export function runProbe(N: number = 5000, seed: number = 42): void {
    const scenarios = Object.keys(SCENARIO_DEFAULTS) as ScenarioType[];
    for (const sc of scenarios) {
        const { state, masses } = generateDeterministicBodies(N, seed, sc);
        const { dt, epsilon } = SCENARIO_DEFAULTS[sc];
        const dSim = new Simulator(state, createGravityDerivative(masses, epsilon), { dt, epsilon, integrator: velocityVerlet });
        const b3Sim = new Simulator(state, createBarnesHutDerivative(masses, epsilon, 0.3), { dt, epsilon, integrator: velocityVerlet });
        const b5Sim = new Simulator(state, createBarnesHutDerivative(masses, epsilon, 0.5), { dt, epsilon, integrator: velocityVerlet });
        dSim.tick(); b3Sim.tick(); b5Sim.tick();
        const t0 = performance.now(); for (let i = 0; i < 3; i++) dSim.tick(); const tD = (performance.now() - t0) / 3;
        const t1 = performance.now(); for (let i = 0; i < 5; i++) b3Sim.tick(); const tB3 = (performance.now() - t1) / 5;
        const t2 = performance.now(); for (let i = 0; i < 5; i++) b5Sim.tick(); const tB5 = (performance.now() - t2) / 5;
        const targetSteps = Math.ceil((3 * BULK_TDYN[sc]) / dt);
        console.log(`${sc}: targetSteps(dt)=${targetSteps} | Direct=${tD.toFixed(1)}ms | BH0.3=${tB3.toFixed(1)}ms | BH0.5=${tB5.toFixed(1)}ms`);
    }
}

export function runScenarioAudit(options?: {
    N?: number;
    seed?: number;
    directBudgetSec?: number;
    bh03BudgetSec?: number;
    bh05BudgetSec?: number;
    csvPath?: string;
}): ScenarioAuditRow[] {
    const N = options?.N ?? 5000;
    const seed = options?.seed ?? 42;
    const directBudgetSec = options?.directBudgetSec ?? 8;
    const bh03BudgetSec = options?.bh03BudgetSec ?? 10;
    const bh05BudgetSec = options?.bh05BudgetSec ?? 18;
    const defaultCsv = path.resolve(
        typeof __dirname !== 'undefined' ? __dirname : process.cwd(),
        '../../../../scenario-audit-results.csv'
    );
    const csvPath = options?.csvPath ?? defaultCsv;

    const scenarios = Object.keys(SCENARIO_DEFAULTS) as ScenarioType[];
    const methods: Array<'DIRECT' | 'BH_0.3' | 'BH_0.5'> = ['DIRECT', 'BH_0.3', 'BH_0.5'];
    const stepLabels: Array<'dt' | 'dt/2'> = ['dt', 'dt/2'];

    const rows: ScenarioAuditRow[] = [];

    for (const sc of scenarios) {
        for (const method of methods) {
            for (const stepLabel of stepLabels) {
                const budget =
                    method === 'DIRECT'
                        ? directBudgetSec
                        : method === 'BH_0.3'
                          ? bh03BudgetSec
                          : bh05BudgetSec;
                const row = runSingleConfiguration(sc, method, stepLabel, N, seed, budget);
                rows.push(row);
                console.log(
                    `${row.scenario} | ${row.method} | ${row.stepLabel} | steps=${row.stepsCompleted}/${row.targetSteps} ` +
                    `(${row.bulkDynCompleted.toFixed(4)} tdyn_bulk, ${row.coreDynCompleted.toFixed(4)} tdyn_core) | ` +
                    `maxDE=${row.maxRelEnergyDrift.toExponential(3)} ${row.energyDriftFlagGT1Pct ? '[FLAG>1%]' : ''} | ` +
                    `relDP=${row.relMomentumDrift.toExponential(3)} | ${row.wallSeconds.toFixed(1)}s`
                );
            }
        }
    }

    const headers = [
        'scenario', 'method', 'stepLabel', 'N', 'dt', 'epsilon',
        'tDynCore', 'tDynBulk', 'targetTime', 'targetSteps',
        'stepsCompleted', 'timeReached', 'bulkDynCompleted', 'coreDynCompleted',
        'truncatedByBudget', 'wallSeconds', 'msPerStep',
        'maxRelEnergyDrift', 'energyDriftFlagGT1Pct',
        'maxAbsMomentumDrift', 'momentumNormDenom', 'momentumNormBasis', 'relMomentumDrift',
    ];
    const lines = [headers.join(',')];
    for (const r of rows) {
        lines.push([
            r.scenario, r.method, r.stepLabel, r.N, r.dt, r.epsilon,
            r.tDynCore, r.tDynBulk, r.targetTime, r.targetSteps,
            r.stepsCompleted, r.timeReached.toFixed(6), r.bulkDynCompleted.toFixed(4), r.coreDynCompleted.toFixed(4),
            r.truncatedByBudget, r.wallSeconds.toFixed(2), r.msPerStep.toFixed(2),
            r.maxRelEnergyDrift.toExponential(6), r.energyDriftFlagGT1Pct,
            r.maxAbsMomentumDrift.toExponential(6), r.momentumNormDenom.toExponential(6), r.momentumNormBasis, r.relMomentumDrift.toExponential(6),
        ].join(','));
    }
    fs.writeFileSync(csvPath, lines.join('\n') + '\n', 'utf-8');
    console.log(`Saved CSV to ${csvPath}`);

    return rows;
}

if (typeof process !== 'undefined' && process.argv.includes('--probe')) {
    runProbe();
} else if (typeof process !== 'undefined' && process.argv.includes('--run')) {
    const directArg = process.argv.find(a => a.startsWith('--direct-budget='));
    const bh03Arg = process.argv.find(a => a.startsWith('--bh03-budget='));
    const bh05Arg = process.argv.find(a => a.startsWith('--bh05-budget='));
    runScenarioAudit({
        directBudgetSec: directArg ? parseFloat(directArg.split('=')[1]) : 8,
        bh03BudgetSec: bh03Arg ? parseFloat(bh03Arg.split('=')[1]) : 10,
        bh05BudgetSec: bh05Arg ? parseFloat(bh05Arg.split('=')[1]) : 18,
    });
}
