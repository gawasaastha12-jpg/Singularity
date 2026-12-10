import { buildSync } from 'esbuild';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const entry = path.resolve(__dirname, 'packages/physics/src/benchmark/scenarioAudit.ts');

const result = buildSync({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
});

const runner = new Function('require', 'module', 'exports', '__filename', '__dirname', result.outputFiles[0].text);
const mod = { exports: {} };
runner(
    (await import('module')).createRequire(import.meta.url),
    mod,
    mod.exports,
    entry,
    path.dirname(entry)
);
