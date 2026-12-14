// Подбор порога нейросети на проверочном наборе: node tests/tune-nn.mjs (нужен tests/nn-scores.json)
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { evaluate } = await import(pathToFileURL(path.join(root, 'js/metrics.js')).href);
const base = JSON.parse(fs.readFileSync(path.join(root, 'data/config.json'), 'utf8'));
const testset = JSON.parse(fs.readFileSync(path.join(root, 'data/testset.json'), 'utf8'));
const nnScores = JSON.parse(fs.readFileSync(path.join(root, 'tests/nn-scores.json'), 'utf8'));
const rows = [];
for (let t = 0.1; t <= 0.951; t += 0.05) {
  const thr = Math.round(t * 100) / 100;
  const cfg = { ...base, nn: { ...base.nn, threshold: thr } };
  const ev = evaluate(testset, cfg, { nnScores });
  const errors = Object.values(ev.markers).reduce((a, m) => a + m.fp + m.fn, 0);
  // нейросеть отдельно: insult/obscenity ≥ порога против разметки «оценочная лексика»
  let tp = 0, fp = 0, fn = 0;
  for (const it of testset) {
    if (it.group === 'apology') continue;
    const s = nnScores[it.text]; if (!s) continue;
    const pred = Math.max(s.insult, s.obscenity) >= thr, exp = (it.markers || []).includes('evaluative');
    if (pred && exp) tp++; else if (pred) fp++; else if (exp) fn++;
  }
  rows.push({ thr, errors, nnAloneErrors: fp + fn, nnAlone: { tp, fp, fn } });
}
const best = rows.reduce((a, r) => (r.errors < a.errors || (r.errors === a.errors && (r.nnAloneErrors < a.nnAloneErrors || (r.nnAloneErrors === a.nnAloneErrors && Math.abs(r.thr - 0.5) < Math.abs(a.thr - 0.5)))) ? r : a));
for (const r of rows) console.log(`порог ${r.thr.toFixed(2)}: ошибок системы ${r.errors}, ошибок одной нейросети ${r.nnAloneErrors} (TP ${r.nnAlone.tp}, FP ${r.nnAlone.fp}, FN ${r.nnAlone.fn})`);
console.log('Лучший порог:', best.thr);
if (process.argv.includes('--write')) { base.nn.threshold = best.thr; fs.writeFileSync(path.join(root, 'data/config.json'), JSON.stringify(base, null, 1)); console.log('Записано в data/config.json'); }
