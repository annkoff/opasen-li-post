// Отложенная выборка: фразы, на которых правила НЕ подгонялись. node tests/holdout-node.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { evaluate } = await import(pathToFileURL(path.join(root, 'js/metrics.js')).href);
const config = JSON.parse(fs.readFileSync(path.join(root, 'data/config.json'), 'utf8'));
const set = JSON.parse(fs.readFileSync(path.join(root, 'data/holdout.json'), 'utf8'));
const ev = evaluate(set, config);
const pct = (x) => (x * 100).toFixed(1) + ' %';
console.log('Отложенная выборка, фраз:', ev.total);
for (const [k, m] of Object.entries(ev.markers)) console.log(k.padEnd(15), 'точность', pct(m.precision), 'полнота', pct(m.recall), `(TP ${m.tp}, FP ${m.fp}, FN ${m.fn})`);
console.log('ВСЕГО'.padEnd(15), 'точность', pct(ev.overall.precision), 'полнота', pct(ev.overall.recall));
console.log('Ложные тревоги на нейтральных:', ev.neutralAlarms, 'из', ev.neutralTotal, '=', pct(ev.falseAlarm));
for (const r of ev.rows.filter((x) => !x.ok)) console.log('  ✘', r.item.text, '| ожидалось:', r.expected.join(',') || '—', '| получено:', r.got.join(',') || '—');
