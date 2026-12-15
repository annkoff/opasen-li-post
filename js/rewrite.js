// Автоисправление: безопасная версия текста пользователя.
// Правит только то, что нашёл анализатор, и после каждой правки проверяет текст заново.
// Все замены — в config.rewrite (редактируются в админке, вкладка «Исправления»).
import { analyze, tokSpan, ADJ_END, FUNC } from './analyzer.js?v=202612151136';

const L = 'а-яёa-z';
const bounded = (src) => new RegExp(`(?<![${L}])(?:${src})(?![${L}])`, 'giu');
const anchored = (src) => { try { return new RegExp(`^(?:${src})$`, 'iu'); } catch { return null; } };
const isUpper = (ch) => !!ch && ch !== ch.toLowerCase();
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// подлежащее для оценки-сказуемого: «ты (просто) дура», «блогеры — тупые»
const PRON = { 'ты': 'ty', 'вы': 'vy', 'он': 'sg', 'она': 'sg', 'оно': 'sg', 'они': 'pl' };
const FILLER = new Set(['все', 'же', 'просто', 'такой', 'такая', 'такие', 'такое', 'вообще', 'реально', 'и', 'конечно', 'полный', 'полная', 'полные', 'настоящий', 'настоящая', 'настоящие', 'круглый', 'круглая', 'круглые', 'совсем', 'абсолютно', 'редкостный', 'редкостная', 'редкостные', 'натуральный', 'натуральная', 'натуральные', 'законченный', 'законченная', 'законченные', 'самый', 'самая', 'самые', 'очень', 'слишком', 'жутко', 'ужасно', 'дико', 'это', 'ведь', 'еще', 'уже', 'тоже', 'прям', 'прямо']);
// перед этими словами междометие-мат — не междометие, а оскорбление («ты сука»)
const SUBJ = new Set(['ты', 'вы', 'он', 'она', 'они', 'эта', 'этот', 'эти', 'такая', 'такой', 'такие', 'какая', 'какой', 'какие', 'это', 'старая', 'тупая', 'та', 'тот', 'те']);
const PREP = new Set(['в', 'во', 'на', 'для', 'у', 'о', 'об', 'обо', 'про', 'с', 'со', 'к', 'ко', 'от', 'из', 'за', 'по', 'над', 'под', 'перед', 'при', 'без', 'до', 'между', 'среди', 'против', 'ради', 'как']);
const GREET = /(?:^|[^а-яё])(слушай|слушайте|послушай|послушайте|смотри|смотрите|эй|привет|здравствуйте|ну|да|нет|знаешь|знаете|поверь|поверьте|спасибо)$/i;

function compileRules(rw) {
  const list = (a) => (Array.isArray(a) ? a : []);
  const comp = (r, mk) => { try { return { ...r, rx: mk(r.re) }; } catch { return null; } };
  return {
    words: list(rw.words).map((r) => comp(r, anchored)).filter((r) => r && r.rx),
    phrases: list(rw.phrases).map((r) => comp(r, bounded)).filter(Boolean),
    quantifiers: list(rw.quantifiers).map((r) => comp(r, anchored)).filter((r) => r && r.rx),
    ironyDrop: list(rw.ironyDrop).map((r) => { try { return { ...r, rx: new RegExp(r.re, 'giu') }; } catch { return null; } }).filter(Boolean),
    predicate: rw.predicate || {},
    manual: rw.manual || {}
  };
}

/* ------------------------------------------------------------------ *
 * Применение правок к исходному тексту
 * ------------------------------------------------------------------ */
function sentStartAt(text, i) {
  let k = i - 1;
  while (k >= 0 && /[ \t]/.test(text[k])) k--;
  return k < 0 || /[.!?…\n]/.test(text[k]);
}

// удаление слова вместе с лишними запятыми и пробелами
function dropRange(text, s, e, mode) {
  let ls = s, re = e;
  while (ls > 0 && /[ \t]/.test(text[ls - 1])) ls--;
  while (re < text.length && /[ \t]/.test(text[re])) re++;
  const before = text[ls - 1], after = text[re];
  if (mode === 'raw') return { a: s, b: e, ins: '', capAt: false };
  if (ls === 0 || /[.!?…\n]/.test(before || '')) {
    // начало предложения: «Бля, опять дождь» → «Опять дождь»
    let b = re;
    if (after === ',' || after === '—' || after === '–' || (after === '-' && text[re + 1] === ' ')) { b = re + 1; while (/[ \t]/.test(text[b] || '')) b++; }
    return { a: s, b, ins: '', capAt: true };
  }
  if (before === ',' && after === ',') {
    // «это, блин, ужас» → «это ужас»; «Слушай, идиот, ты…» → «Слушай, ты…»
    const keep = mode === 'voc' && GREET.test(text.slice(0, ls - 1).toLowerCase());
    let b = re + 1;
    while (/[ \t]/.test(text[b] || '')) b++;
    return { a: ls - 1, b, ins: keep ? ', ' : ' ', capAt: false };
  }
  if (before === ',' && (after === undefined || /[.!?…\n)]/.test(after))) return { a: ls - 1, b: re, ins: '', capAt: false };
  if (after === undefined || /[.!?…\n),]/.test(after)) return { a: ls, b: e, ins: '', capAt: false };
  return { a: s, b: re, ins: '', capAt: false };
}

function applyEdits(text, edits) {
  let out = text;
  for (const ed of [...edits].sort((x, y) => y.start - x.start || y.end - x.end)) {
    if (ed.to === '') {
      const r = dropRange(out, ed.start, ed.end, ed.mode);
      let rest = out.slice(r.b);
      if (r.capAt) rest = rest.replace(/^([^а-яёa-z0-9]*)([а-яёa-z])/i, (m, p, ch) => p + ch.toUpperCase());
      out = out.slice(0, r.a) + r.ins + rest;
    } else {
      const src = out.slice(ed.start, ed.end);
      let to = ed.to;
      if (sentStartAt(out, ed.start) || isUpper(src[0])) to = cap(to);
      out = out.slice(0, ed.start) + to + out.slice(ed.end);
    }
  }
  return out;
}

export function tidy(t) {
  return String(t)
    .replace(/[ \t]+([,.!?…;:])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/,(\s*,)+/g, ',')
    .replace(/([.!?…]),/g, '$1')
    .replace(/,(\s*)([.!?…])/g, '$2')
    .replace(/(^|\n)[ \t]*[,;:—–-][ \t]*/g, '$1')
    .replace(/(^|\n)[ \t]*[.!?,]+[ \t]*(?=\S)/g, '$1')
    .replace(/([.!?…])[ \t]+[.!?,]+(?=\s|$)/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ------------------------------------------------------------------ *
 * План правок по результатам анализа
 * ------------------------------------------------------------------ */
const LIVE = (f) => f.status === 'found' || f.status === 'confirmed' || f.status === 'maybe' || f.status === 'pending';

function planEdits(text, res, R, opts) {
  const { norm, tokens, sentences, personIdx } = res.internals;
  const edits = [];
  const manual = [];
  const orig = (i0, i1) => tokSpan(norm, tokens, i0, i1);
  const slice = (sp) => text.slice(sp.start, sp.end);
  const sentTokens = (s) => tokens.filter((t) => t.sent === s);
  const sentCount = new Set(tokens.map((t) => t.sent)).size;
  const push = (ed) => { edits.push({ ...ed, from: ed.from ?? text.slice(ed.start, ed.end) }); return true; };
  const between = (a, b) => text.slice(a, b);

  // 1. Устойчивые фразы
  for (const ph of R.phrases) {
    ph.rx.lastIndex = 0;
    let m;
    while ((m = ph.rx.exec(text))) {
      const s = m.index, e = s + m[0].length;
      if (!m[0].length) { ph.rx.lastIndex++; continue; }
      const hit = res.findings.some((f) => LIVE(f) && (!ph.marker || f.marker === ph.marker) && f.spans.some((sp) => sp.start < e && sp.end > s));
      if (hit) push({ start: s, end: e, to: ph.to, marker: ph.marker || 'evaluative', why: ph.why || 'устойчивая формула заменена', mode: 'phrase' });
    }
  }

  // 2. Оценочная лексика и мат
  for (const f of res.findings.filter((x) => x.marker === 'evaluative' && LIVE(x))) {
    if (f.source === 'nn' || f.i0 == null) { manual.push({ marker: 'evaluative', fragment: '', tip: 'Нейросеть заметила грубость, но не указала слово. Перечитайте текст.' }); continue; }
    const sp = orig(f.i0, f.i1);
    const s = f.sent;
    const prev = tokens[f.i0 - 1]?.sent === s ? tokens[f.i0 - 1] : null;
    const next = tokens[f.i1 + 1]?.sent === s ? tokens[f.i1 + 1] : null;
    const why = f.obscene ? (f.cat === 'мат' ? 'мат' : 'грубое слово') : `оценка «${f.word}»`;
    const strong = f.status === 'found' || f.status === 'confirmed';
    // 2а. словарь замен по слову
    if (f.i0 === f.i1) {
      const form = f.matched || tokens[f.i0].norm;
      const w = R.words.find((r) => r.rx.test(form) && (!r.prev || (anchored(r.prev)?.test(prev?.norm || '') ?? false)));
      if (w) {
        if (w.to !== '') { push({ start: sp.start, end: sp.end, to: w.to, marker: 'evaluative', why: `${why} → нейтральное слово`, mode: 'word' }); continue; }
        const isSubj = prev && SUBJ.has(prev.norm);
        if (!w.interj || !isSubj) { push({ start: sp.start, end: sp.end, to: '', marker: 'evaluative', why: `${why} убран${w.interj ? 'о междометие' : 'о'}`, mode: 'interj' }); continue; }
      }
    }
    // 2б. готовая нейтральная замена из словаря
    if (typeof f.alt === 'string' && f.alt) { push({ start: sp.start, end: sp.end, to: f.alt, marker: 'evaluative', why: `${why} → нейтральная замена`, mode: 'word' }); continue; }
    // 2в. оценочное прилагательное перед существительным: «тупые блогеры» → «блогеры»
    const tok = tokens[f.i1];
    if (next && ADJ_END.test(tok.norm) && !FUNC.has(next.norm) && /^[а-яa-z]/.test(next.norm) && /^[ \t]+$/.test(between(sp.end, orig(next.idx, next.idx).start))) {
      push({ start: sp.start, end: sp.end, to: '', marker: 'evaluative', why: `${why}: прилагательное убрано`, mode: 'adj' }); continue;
    }
    // 2г. обращение: «Слушай, идиот, …», «…, дура!»
    const leftCh = (() => { let k = sp.start - 1; while (k >= 0 && /[ \t]/.test(text[k])) k--; return k < 0 ? '' : text[k]; })();
    const rightCh = (() => { let k = sp.end; while (k < text.length && /[ \t]/.test(text[k])) k++; return k >= text.length ? '' : text[k]; })();
    const startOfSent = leftCh === '' || /[.!?…\n]/.test(leftCh);
    const endOfSent = rightCh === '' || /[.!?…\n]/.test(rightCh) || !/[а-яёa-z0-9,]/i.test(rightCh);
    if ((leftCh === ',' && (rightCh === ',' || endOfSent)) || (startOfSent && rightCh === ',')) {
      push({ start: sp.start, end: sp.end, to: '', marker: 'evaluative', why: `${why}: обращение убрано`, mode: 'voc' }); continue;
    }
    // 2д. оценка-сказуемое: «ты дура» → «ты ошибаешься»
    const table = R.predicate[f.cat];
    if (table && endOfSent || (table && rightCh === ',')) {
      let k = f.i0 - 1;
      while (k >= 0 && tokens[k].sent === s && FILLER.has(tokens[k].norm)) k--;
      const subj = k >= 0 && tokens[k].sent === s ? tokens[k] : null;
      if (subj) {
        let form = PRON[subj.norm];
        if (!form && personIdx.has(subj.idx) && !PREP.has(tokens[k - 1]?.sent === s ? tokens[k - 1].norm : '')) form = /(ы|и|е)$/.test(subj.norm) ? 'pl' : 'sg';
        const ss = orig(subj.idx, subj.idx);
        const gap = between(ss.end, sp.start);
        if (form && table[form] && /^[\sа-яёa-z—–-]*$/i.test(gap)) {
          push({ start: ss.end, end: sp.end, to: ' ' + table[form], from: gap + slice(sp), marker: 'evaluative', why: `${why}: оценка человека заменена описанием`, mode: 'pred' });
          continue;
        }
      }
    }
    // 2е. убрать предложение целиком, если в тексте есть другие
    if (strong && sentCount >= 2) {
      const st = sentTokens(s);
      const a = orig(st[0].idx, st[0].idx).start;
      let b = norm.map[Math.min(sentences[s].end, norm.text.length) - 1];
      b = b == null ? text.length : b + 1;
      // захватываем знаки после конца предложения («!!!», смайлы) и пробелы
      while (b < text.length && /[^\sа-яёa-z0-9]/i.test(text[b])) b++;
      while (b < text.length && /\s/.test(text[b])) b++;
      push({ start: a, end: b, to: '', marker: 'evaluative', why: R.manual.sentence || 'предложение с оскорблением убрано', mode: 'raw', sentence: true });
      continue;
    }
    manual.push({ marker: 'evaluative', fragment: f.obscene ? '' : f.word || slice(sp), tip: f.tip || R.manual.evaluative || '' });
  }

  // 3. Обобщения
  for (const f of res.findings.filter((x) => x.marker === 'generalization' && LIVE(x))) {
    let fixed = false;
    // «вы все», «они все» — убрать «все»
    const vyall = (i) => tokens[i]?.norm === 'все' && (['вы', 'они'].includes(tokens[i - 1]?.norm) || ['вы', 'они'].includes(tokens[i + 1]?.norm));
    if (f.type === 'vyall') {
      const t = tokens.find((x) => x.sent === f.sent && vyall(x.idx));
      if (t) { const sp = orig(t.idx, t.idx); fixed = push({ start: sp.start, end: sp.end, to: '', marker: 'generalization', why: '«все» убрано: оценка обращена ко всем сразу', mode: 'adj' }); }
    }
    if (f.type === 'quant' && f.q) {
      const [q0, q1] = f.q;
      if (vyall(q0)) { const sp = orig(q0, q0); fixed = push({ start: sp.start, end: sp.end, to: '', marker: 'generalization', why: '«все» убрано', mode: 'adj' }); }
      else if (tokens[q0].norm === 'никогда' && tokens[q0 + 1]?.norm === 'не') {
        const sp = orig(q0, q0 + 1); fixed = push({ start: sp.start, end: sp.end, to: 'не всегда', marker: 'generalization', why: 'квантор смягчён', mode: 'word' });
      } else {
        const sp = orig(q0, q1);
        // «каждый второй», «каждая третья»: квантор с числительным справа
        const sp2 = tokens[q1 + 1]?.sent === f.sent ? orig(q0, q1 + 1) : null;
        const tryRule = (range) => {
          const src = slice(range).toLowerCase().replace(/ё/g, 'е');
          for (const r of R.quantifiers) {
            const m = src.match(r.rx);
            if (!m) continue;
            const to = src.replace(r.rx, r.to.replace(/\$0/g, '$$&'));
            return push({ start: range.start, end: range.end, to, marker: 'generalization', why: to ? 'квантор смягчён' : 'обобщающее слово убрано', mode: to ? 'word' : 'adj' });
          }
          return false;
        };
        fixed = (sp2 && tryRule(sp2)) || tryRule(sp) || tryRule(orig(q0, q0));
      }
    }
    if (!fixed && f.type === 'evalgroup' && edits.some((e) => e.marker === 'evaluative' && res.findings.some((x) => x.marker === 'evaluative' && x.sent === f.sent && x.spans.some((sp) => sp.start < e.end && sp.end > e.start)))) fixed = true;
    if (!fixed && ['attr', 'evalgroup', 'start', 'fact'].includes(f.type) && f.g) {
      // «Женщины не умеют…» → «Некоторые женщины не умеют…» (только именительный падеж)
      const g = tokens[f.g[0]];
      const pr = tokens[f.g[0] - 1];
      if (/(ы|и|е)$/.test(tokens[f.g[1]].norm) && !(pr && pr.sent === g.sent && (PREP.has(pr.norm) || FUNC.has(pr.norm) && pr.norm !== 'и' && pr.norm !== 'а' && pr.norm !== 'но' && pr.norm !== 'ну' && pr.norm !== 'вот'))) {
        const sp = orig(g.idx, g.idx);
        const ch = text[sp.start];
        fixed = push({ start: sp.start, end: sp.start + 1, to: 'некоторые ' + ch.toLowerCase(), from: ch, marker: 'generalization', why: 'добавлено «некоторые»: речь не обо всей группе', mode: 'word' });
      }
    }
    if (!fixed && f.status !== 'maybe') manual.push({ marker: 'generalization', fragment: f.spans?.[0] ? slice(f.spans[0]) : '', tip: f.tip || R.manual.generalization || '' });
  }

  // 4. Ирония: убираем только знаки насмешки, сам текст оставляем
  const irony = res.findings.find((f) => f.marker === 'irony' && f.status !== 'dismissed');
  if (irony && opts.ironyAnswer !== 'yes') {
    let any = false;
    for (const r of R.ironyDrop) {
      r.rx.lastIndex = 0;
      let m;
      while ((m = r.rx.exec(text))) {
        if (!m[0].length) { r.rx.lastIndex++; continue; }
        const s = m.index, e = s + m[0].length;
        if (!irony.spans.some((sp) => sp.start < e && sp.end > s)) continue;
        any = push({ start: s, end: e, to: '', marker: 'irony', why: 'знак насмешки убран', mode: /^[^а-яёa-z]+$/i.test(m[0]) ? 'raw' : 'interj' }) || any;
      }
    }
    if (!any) manual.push({ marker: 'irony', fragment: irony.spans?.[0] ? slice(irony.spans[0]) : '', tip: R.manual.irony || '' });
  }

  // 5. Факт без доказательств, который не закрыт формулой
  for (const f of res.findings.filter((x) => x.marker === 'unproven' && LIVE(x))) {
    if (edits.some((e) => e.marker === 'unproven' && f.spans.some((sp) => sp.start < e.end && sp.end > e.start))) continue;
    manual.push({ marker: 'unproven', fragment: f.spans?.[0] ? slice(f.spans[0]) : '', tip: R.manual.unproven || '' });
  }

  // правки не должны пересекаться: оставляем первую по приоритету
  const accepted = [];
  for (const ed of edits) {
    const overlap = accepted.some((a) => (ed.start < a.end && ed.end > a.start) || (ed.start === ed.end && ed.start > a.start && ed.start < a.end) || (ed.start === a.start && ed.end === a.end));
    if (!overlap) accepted.push(ed);
  }
  return { edits: accepted, manual };
}

/* ------------------------------------------------------------------ *
 * Главная функция
 * ------------------------------------------------------------------ */
export function rewrite(text, config, opts = {}) {
  const rw = config.rewrite || {};
  const src = String(text || '');
  if (rw.enabled === false || !src.trim()) return { text: src, changes: [], manual: [], changed: false };
  const R = compileRules(rw);
  const aopts = { context: opts.context, ironyAnswer: opts.ironyAnswer, manualIrony: false };
  let cur = src;
  const changes = [];
  let manual = [];
  for (let pass = 0; pass < 4; pass++) {
    const res = analyze(cur, config, aopts);
    const plan = planEdits(cur, res, R, opts);
    manual = plan.manual;
    if (!plan.edits.length) break;
    const next = tidy(applyEdits(cur, plan.edits));
    if (!next.replace(/[^а-яёa-z0-9]/gi, '')) { manual.push({ marker: 'evaluative', fragment: '', tip: 'В тексте не осталось ничего, кроме оскорблений и грубости. Такой текст лучше не публиковать.' }); break; }
    for (const e of plan.edits) changes.push({ from: e.from.trim(), to: e.to.trim(), why: e.why, marker: e.marker, sentence: !!e.sentence });
    if (next === cur) break;
    cur = next;
  }
  if (isUpper(src.trim()[0]) && cur) cur = cap(cur);
  // если вычистить нечего или всё удалилось — оставляем исходный текст
  if (!cur.replace(/[^а-яёa-z0-9]/gi, '')) cur = src;
  const seen = new Set();
  manual = manual.filter((m) => { const k = m.marker + '|' + m.fragment; if (seen.has(k)) return false; seen.add(k); return true; });
  return { text: cur, changes, manual, changed: cur !== src };
}
