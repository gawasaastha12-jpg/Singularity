import { buildSync } from 'esbuild';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, 'experiments/output');
const mode = process.argv[2] ?? 'all';

function runTsModule(tsPath) {
    const res = buildSync({
        entryPoints: [tsPath],
        bundle: true,
        write: false,
        format: 'cjs',
        platform: 'node',
        target: 'node20',
    });
    const mod = { exports: {} };
    const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', res.outputFiles[0].text);
    fn(createRequire(import.meta.url), mod, mod.exports, tsPath, path.dirname(tsPath));
    return mod.exports;
}

if (mode === 'kepler' || mode === 'all') {
    console.log('=== Running Two-Body Kepler Test (100 orbits, 3 time steps) ===');
    const kepler = runTsModule(path.resolve(__dirname, 'experiments/kepler-test.ts'));
    const rows = kepler.runKeplerExperiment(outDir);
    console.table(rows);
}

if (mode === 'collapse' || mode === 'all') {
    console.log('=== Running Cold Collapse Direct Summation Study (N=1000, T=200 > 5 t_ff) ===');
    const collapse = runTsModule(path.resolve(__dirname, 'experiments/cold-collapse-study.ts'));
    collapse.runColdCollapseStudy(outDir);
}
