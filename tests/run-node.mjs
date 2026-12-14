// Консольный прогон проверочного набора: node tests/run-node.mjs [--fails] [--nn tests/nn-scores.json]
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { evaluate, fixedChecks, meetsTargets } = await import(pathToFileURL(path.join(root, 'js/metrics.js')).href);
const config = JSON.parse(fs.readFileSync(path.join(root, 'data/config.json'), 'utf8'));
const testset = JSON.parse(fs.readFileSync(path.join(root, 'data/testset.json'), 'utf8'));
const args = process.argv.slice(2);
const nnIdx = args.indexOf('--nn');
const nnScores = nnIdx >= 0 ? JSON.parse(fs.readFileSync(args[nnIdx + 1], 'utf8')) : null;

const ev = evaluate(testset, config, { nnScores });
const pct = (x) => (x * 100).toFixed(1).padStart(5) + ' %';
console.log(`Фраз в наборе: ${ev.total}`);
for (const [k, m] of Object.entries(ev.markers)) console.log(`${k.padEnd(15)} точность ${pct(m.precision)}  полнота ${pct(m.recall)}  (TP ${m.tp}, FP ${m.fp}, FN ${m.fn})`);
console.log(`${'ВСЕГО'.padEnd(15)} точность ${pct(ev.overall.precision)}  полнота ${pct(ev.overall.recall)}`);
console.log(`Ложные тревоги на нейтральных: ${ev.neutralAlarms} из ${ev.neutralTotal} = ${pct(ev.falseAlarm)}`);
for (const [k, m] of Object.entries(ev.apology)) console.log(`извинение:${k.padEnd(12)} точность ${pct(m.precision)}  полнота ${pct(m.recall)}`);
console.log(`Цель достигнута: ${meetsTargets(ev, config.targets) ? 'ДА' : 'НЕТ'}`);
let failed = 0;
for (const c of fixedChecks(config)) { if (!c.ok) failed++; console.log(`${c.ok ? '✔' : '✘'} ${c.name} ${c.detail ? '— ' + c.detail : ''}`); }
if (args.includes('--fails')) for (const r of ev.rows.filter((x) => !x.ok)) console.log(`  ✘ [${r.item.group}] ${r.item.text}\n      ожидалось: ${r.expected.join(',') || '—'} | получено: ${r.got.join(',') || '—'}`);
if (args.includes('--json')) fs.writeFileSync(args[args.indexOf('--json') + 1], JSON.stringify({ markers: ev.markers, overall: ev.overall, falseAlarm: ev.falseAlarm, apology: ev.apology, total: ev.total }, null, 1));
process.exit(failed || !meetsTargets(ev, config.targets) ? 1 : 0);
