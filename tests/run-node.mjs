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
// автоисправление: эталонные варианты и снижение риска
const { rewrite } = await import(pathToFileURL(path.join(root, 'js/rewrite.js')).href);
const { analyze } = await import(pathToFileURL(path.join(root, 'js/analyzer.js')).href);
const GOLD = [
  ['Все блогеры тупые', 'Некоторые блогеры ошибаются'], ['Вы все тупые!', 'Вы ошибаетесь!'], ['Ну ты и дура.', 'Ну ты ошибаешься.'],
  ['Слушай, идиот, ты не прав.', 'Слушай, ты не прав.'], ['Женщины не умеют водить.', 'Некоторые женщины не умеют водить.'],
  ['Это пиздец, ребята', 'Это кошмар, ребята'], ['Бля, опять дождь', 'Опять дождь'], ['Х*йня какая-то', 'Ерунда какая-то'],
  ['Научно доказано, что мужчины умнее.', 'Мне кажется, что мужчины умнее.'], ['Женщины всегда опаздывают', 'Женщины иногда опаздывают'],
  ['Мужики никогда не слушают', 'Мужики не всегда слушают'], ['Большинство женщин хочет богатого мужа', 'Часть женщин хочет богатого мужа'],
  ['Ебаный дождь снова пошёл', 'Дождь снова пошёл'], ['Ты охуел?', 'Ты с ума сошёл?'], ['Отличный сервис. Вы все уроды и чурки!', 'Отличный сервис.'],
  ['Иди закупайся в детский отдел ❤', 'Подскажем подходящий размер — напишите, пожалуйста, ваши параметры'],
  ['Каждая вторая девушка мечтает о принце', 'Не каждая девушка мечтает о принце']
];
for (const [src, want] of GOLD) {
  const got = rewrite(src, config, { ironyAnswer: 'no' }).text;
  const ok = got === want; if (!ok) failed++;
  console.log(`${ok ? '✔' : '✘'} Исправление «${src}» → «${got}»${ok ? '' : ' (ожидалось «' + want + '»)'}`);
}
let worse = 0, lowered = 0, dangerous = 0;
for (const it of testset.filter((x) => x.group === 'danger' || x.group === 'case' || x.group === 'control')) {
  const b = analyze(it.text, config, { context: it.context, ironyAnswer: 'no' }).score;
  const rw = rewrite(it.text, config, { context: it.context, ironyAnswer: 'no' });
  const a = analyze(rw.text, config, { context: it.context, ironyAnswer: 'no' }).score;
  dangerous++; if (a > b) worse++; if (a < b) lowered++;
}
console.log(`${worse ? '✘' : '✔'} Автоисправление снижает риск: ${lowered} из ${dangerous} опасных фраз, хуже не стало ни разу${worse ? ' — НЕТ, хуже: ' + worse : ''}`);
if (worse) failed++;
process.exit(failed || !meetsTargets(ev, config.targets) ? 1 : 0);
