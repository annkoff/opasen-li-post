// Проверка извинения: что в кейсах не сработало и что сработало. Чистые функции.
import { normalize } from './analyzer.js?v=202612151136';

const cache = new WeakMap();
function compiled(config) {
  if (cache.has(config)) return cache.get(config);
  const mk = (list) => (list || []).map((e) => { try { return { e, re: new RegExp(e.re, 'gu') }; } catch { return null; } }).filter(Boolean);
  const c = { bad: mk(config.apology?.bad), good: mk(config.apology?.good) };
  cache.set(config, c);
  return c;
}

const APOLOGY_WORD = /(извин|прост(и|ите)|прошу прощения|приношу извинения|приносим извинения|сожале|мне жаль)/u;
const BUT_WORD = /(^|[^а-я])(но|однако|хотя|просто|при этом)([^а-я]|$)/u;

export function checkApology(text, config) {
  const C = compiled(config);
  const norm = normalize(text);
  const nt = norm.text;
  const span = (s, e) => ({ start: norm.map[s] ?? 0, end: (norm.map[Math.max(s, e - 1)] ?? 0) + 1 });
  const hits = (list) => {
    const out = [];
    for (const { e, re } of list) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(nt))) {
        let s = m.index;
        while (s < m.index + m[0].length - 1 && /[\s.,!?]/.test(nt[s])) s++;
        out.push({ ...e, span: span(s, m.index + m[0].length) });
        if (!m[0].length) re.lastIndex++;
      }
    }
    // одна находка на тип+метку
    const seen = new Set();
    return out.filter((h) => { const k = h.type + h.label; if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const bad = hits(C.bad);
  const good = hits(C.good);

  // «но» после извинения: в том же предложении или в следующем
  const sentences = nt.split(/(?<=[.!?…])\s+/);
  let offset = 0, sawApology = false;
  for (const s of sentences) {
    const start = nt.indexOf(s, offset);
    offset = start + s.length;
    const ap = APOLOGY_WORD.exec(s);
    const searchFrom = ap ? ap.index + ap[0].length : 0;
    if (ap || sawApology) {
      const rest = s.slice(searchFrom);
      const b = BUT_WORD.exec(rest);
      if (b && !bad.some((x) => x.type === 'but')) {
        const bs = start + searchFrom + b.index + b[1].length;
        bad.push({ type: 'but', label: `«${b[2]}» после извинения`, span: span(bs, bs + b[2].length) });
      }
    }
    sawApology = !!ap;
  }

  const has = (t) => bad.some((b) => b.type === t);
  const direct = good.some((g) => g.type === 'direct');
  const action = good.some((g) => g.type === 'action');
  const conditional = has('conditional');
  const but = has('but');
  const blame = has('blame');
  const template = has('template');
  // обещание без действия считается только если действия нет
  const promiseOnly = has('promise') && !action;
  const issues = bad.filter((b) => b.type !== 'promise' || promiseOnly);

  let verdict, tone, strategy;
  if (blame) { verdict = 'Это похоже на спор, а не на извинение. В кейсах спор не помог ни разу.'; tone = 'bad'; strategy = 'argue'; }
  else if (conditional || but) { verdict = 'Извинение с оговоркой. В кейсах такие извинения не принимали.'; tone = 'bad'; strategy = 'conditional'; }
  else if (direct && action) { verdict = 'Сильное извинение: прямое, без оговорок и с конкретным действием. Так кризис смягчали.'; tone = 'good'; strategy = 'action'; }
  else if (direct && !action) { verdict = 'Извинение прямое, но нет действия. Добавьте, что вы уже сделали или делаете с сегодняшнего дня.'; tone = 'mid'; strategy = 'action'; }
  else if (action) { verdict = 'Есть действие, но нет прямого извинения. Добавьте «прошу прощения» без «если» и «но».'; tone = 'mid'; strategy = 'action'; }
  else if (template || promiseOnly) { verdict = 'Звучит как шаблон или пустое обещание. Нужны прямое извинение и конкретное действие.'; tone = 'bad'; strategy = null; }
  else { verdict = 'Прямого извинения здесь не видно.'; tone = 'mid'; strategy = null; }

  return { verdict, tone, strategy, direct, action, conditional, but, blame, template, promiseOnly, issues, good };
}

// Флаги для проверочного набора
export function apologyFlags(res) {
  const f = new Set();
  if (res.conditional) f.add('conditional');
  if (res.but) f.add('but');
  if (res.blame) f.add('blame');
  if (res.promiseOnly) f.add('promise');
  if (res.direct) f.add('direct');
  if (res.action) f.add('action');
  return f;
}
