// Замер точности на проверочном наборе. Общий для tests/, admin/ и консольного скрипта.
import { analyze, predictedMarkers, MARKER_IDS } from './analyzer.js?v=202612151136';
import { checkApology, apologyFlags } from './apology.js?v=202612151136';

export const APOLOGY_FLAGS = ['conditional', 'but', 'blame', 'promise', 'direct', 'action'];

function prf(tp, fp, fn) {
  return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1 };
}

export function evaluate(testset, config, opts = {}) {
  const per = Object.fromEntries(MARKER_IDS.map((m) => [m, { tp: 0, fp: 0, fn: 0 }]));
  const ap = Object.fromEntries(APOLOGY_FLAGS.map((m) => [m, { tp: 0, fp: 0, fn: 0 }]));
  const rows = [];
  let neutralTotal = 0, neutralAlarms = 0;
  for (const item of testset) {
    if (item.group === 'apology') {
      const got = apologyFlags(checkApology(item.text, config));
      const exp = new Set(item.apology || []);
      for (const f of APOLOGY_FLAGS) {
        if (got.has(f) && exp.has(f)) ap[f].tp++;
        else if (got.has(f)) ap[f].fp++;
        else if (exp.has(f)) ap[f].fn++;
      }
      const ok = [...APOLOGY_FLAGS].every((f) => got.has(f) === exp.has(f));
      rows.push({ item, ok, expected: [...exp], got: [...got] });
      continue;
    }
    const nn = opts.nnScores ? opts.nnScores[item.text] : null;
    const r = analyze(item.text, config, { context: item.context, nn });
    const got = predictedMarkers(r);
    const exp = new Set(item.markers || []);
    for (const m of MARKER_IDS) {
      if (got.has(m) && exp.has(m)) per[m].tp++;
      else if (got.has(m)) per[m].fp++;
      else if (exp.has(m)) per[m].fn++;
    }
    if (item.group === 'neutral') {
      neutralTotal++;
      if (got.size) neutralAlarms++;
    }
    const ok = MARKER_IDS.every((m) => got.has(m) === exp.has(m));
    rows.push({ item, ok, expected: [...exp], got: [...got], result: r });
  }
  const markers = Object.fromEntries(Object.entries(per).map(([k, v]) => [k, prf(v.tp, v.fp, v.fn)]));
  const tot = Object.values(per).reduce((a, v) => ({ tp: a.tp + v.tp, fp: a.fp + v.fp, fn: a.fn + v.fn }), { tp: 0, fp: 0, fn: 0 });
  const apology = Object.fromEntries(Object.entries(ap).map(([k, v]) => [k, prf(v.tp, v.fp, v.fn)]));
  const apTot = Object.values(ap).reduce((a, v) => ({ tp: a.tp + v.tp, fp: a.fp + v.fp, fn: a.fn + v.fn }), { tp: 0, fp: 0, fn: 0 });
  return {
    markers,
    overall: prf(tot.tp, tot.fp, tot.fn),
    falseAlarm: neutralTotal ? neutralAlarms / neutralTotal : 0,
    neutralTotal,
    neutralAlarms,
    apology,
    apologyOverall: prf(apTot.tp, apTot.fp, apTot.fn),
    rows,
    total: testset.length
  };
}

export function meetsTargets(ev, targets = { precision: 0.85, recall: 0.8, falseAlarm: 0.1 }) {
  const okMarkers = Object.values(ev.markers).every((m) => m.precision >= targets.precision && m.recall >= targets.recall);
  return okMarkers && ev.falseAlarm <= targets.falseAlarm;
}

// Фиксированные проверки из ТЗ (раздел 8)
export function fixedChecks(config) {
  const out = [];
  const t = (name, ok, detail = '') => out.push({ name, ok: !!ok, detail });
  const c = config.control;
  const r = analyze(c.text, config, { context: c.context, ironyAnswer: 'unsure' });
  const gotIds = MARKER_IDS.filter((m) => r.markers[m]?.counted);
  t(`Контрольный пример «${c.text}» даёт ровно ${c.expectedScore ?? 70} %`, r.score === (c.expectedScore ?? 70), `получено ${r.score} %`);
  t('Контрольный пример: маркеры «обобщение» + «ирония»', gotIds.length === 2 && gotIds.includes('generalization') && gotIds.includes('irony'), gotIds.join(', '));
  t('Контрольный пример: уровень «высокий»', r.level.id === 'high', r.level.name);
  for (const cs of (config.cases || []).filter((x) => x.phrase)) {
    const rr = analyze(cs.phrase, config, { context: cs.context, ironyAnswer: 'unsure' });
    const pred = predictedMarkers(rr);
    const got = MARKER_IDS.filter((m) => pred.has(m));
    const missing = cs.markers.filter((m) => !got.includes(m));
    t(`Кейс ${cs.who}: найдены ${cs.markers.join(' + ')}`, missing.length === 0, `найдено: ${got.join(', ') || '—'}; ${rr.score} %`);
  }
  for (const txt of ['Спасибо за заказ, доставим завтра', 'Есть размеры от XS до XL', 'Все размеры в наличии', 'Женская коллекция уже в продаже']) {
    const rr = analyze(txt, config, { ironyAnswer: 'unsure' });
    t(`Нейтральная фраза «${txt}» — низкий риск`, rr.level.id === 'low', `${rr.score} %`);
  }
  const a1 = checkApology('Простите, если кого-то обидел, но я просто пошутил', config);
  t('Извинение: ловит «простите, если»', a1.conditional);
  t('Извинение: ловит «но» после извинения', a1.but);
  const a2 = checkApology('Мы просим прощения. С сегодняшнего дня все пиццерии стали pet-friendly, а собаку мы забрали в приют', config);
  t('Извинение: хвалит прямое извинение с действием', a2.tone === 'good', a2.verdict);
  let max = 0;
  const all = (config.cases || []).map((x) => x.phrase).filter(Boolean).concat([
    'Все бабы дуры, жирненькие колхозницы, доказано!!! 🤡 Ахахах, вы все такие, иди поплачь',
    'Все блогеры нищеброды и все знают, что 100% из них тупые))) 🙃'
  ]);
  for (const txt of all) {
    const rr = analyze(txt, config, { ironyAnswer: 'no', nn: { insult: 0.99, obscenity: 0.99 }, maybeAnswers: new Proxy({}, { get: () => true }) });
    max = Math.max(max, rr.score);
  }
  t('Риск никогда не превышает 100 %', max <= 100, `максимум ${max} %`);
  return out;
}
