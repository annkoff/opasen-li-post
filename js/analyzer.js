// Анализатор «Опасен ли твой пост?» — чистые функции, без DOM.
// Все словари, веса и пороги приходят из data/config.json.
import { stem } from '../vendor/snowball-ru.js?v=202612151136';

export const MARKER_IDS = ['generalization', 'irony', 'evaluative', 'unproven'];

/* ------------------------------------------------------------------ *
 * 1. Нормализация с картой позиций (норм. индекс → индекс в оригинале)
 * ------------------------------------------------------------------ */
const LAT2CYR = { a: 'а', o: 'о', e: 'е', p: 'р', c: 'с', x: 'х', y: 'у', k: 'к', m: 'м', t: 'т', h: 'н', b: 'в' };
const DIG2CYR = { '0': 'о', '3': 'з', '@': 'а', '6': 'б', '4': 'ч' };
const CYR = /[а-я]/;
const LAT = /[a-z]/;
const isLetter = (c) => CYR.test(c) || LAT.test(c);
const ALPHABET = 'абвгдежзийклмнопрстуфхцчшщъыьэюя';

export function normalize(text) {
  const src = String(text || '');
  // шаг 1: нижний регистр, ё→е (символ в символ)
  let chars = [];
  for (let i = 0; i < src.length; i++) {
    let c = src[i].toLowerCase();
    if (c === 'ё') c = 'е';
    if (c === ' ' || c === '\t' || c === '\r') c = ' ';
    if (c === '“' || c === '”' || c === '„') c = '"';
    // «х#йня», «бл$ть»: знак между буквами — это маска, как звёздочка
    if ((c === '#' || c === '$' || c === '%') && /[а-яёa-z*]/i.test(src[i - 1] || '') && /[а-яёa-z#$%*]/i.test(src[i + 1] || '')) c = '*';
    chars.push({ c, i });
  }
  // шаг 2: латиница-двойник и цифры-двойники в смешанных словах
  let k = 0;
  while (k < chars.length) {
    if (!/[а-яa-z0-9@]/.test(chars[k].c)) { k++; continue; }
    let j = k;
    while (j < chars.length && /[а-яa-z0-9@*]/.test(chars[j].c)) j++;
    const word = chars.slice(k, j).map((x) => x.c).join('');
    const hasCyr = CYR.test(word);
    if (hasCyr && (LAT.test(word) || /[03@64]/.test(word)) && !/^\d+$/.test(word)) {
      for (let t = k; t < j; t++) {
        const c = chars[t].c;
        if (LAT2CYR[c]) chars[t].c = LAT2CYR[c];
        else if (DIG2CYR[c] && /[а-яa-z]/.test(chars[t - 1]?.c || '') ) chars[t].c = DIG2CYR[c];
      }
    }
    k = j;
  }
  // шаг 3: раскрыть «т у п ы е», «т.у.п.ы.е», «т-у-п-ы-е»
  const out = [];
  for (let p = 0; p < chars.length; p++) {
    const c = chars[p].c;
    if (CYR.test(c) && !CYR.test(chars[p - 1]?.c || '') && /[ .\-_]/.test(chars[p + 1]?.c || '') && CYR.test(chars[p + 2]?.c || '')) {
      const sep = chars[p + 1].c;
      let q = p, letters = [chars[p]];
      while (chars[q + 1]?.c === sep && CYR.test(chars[q + 2]?.c || '') && !CYR.test(chars[q + 3]?.c || '')) {
        letters.push(chars[q + 2]);
        q += 2;
      }
      const need = sep === ' ' ? 4 : 3;
      if (letters.length >= need) {
        out.push(...letters);
        p = q;
        continue;
      }
    }
    out.push(chars[p]);
  }
  // шаг 4: сжать растянутые буквы (3+ одинаковых → 1) и лишние пробелы
  const res = [];
  for (let p = 0; p < out.length; p++) {
    const c = out[p].c;
    if (isLetter(c) && out[p + 1]?.c === c && out[p + 2]?.c === c) {
      res.push(out[p]);
      while (out[p + 1]?.c === c) p++;
      continue;
    }
    if (c === ' ' && (res.length === 0 || res[res.length - 1].c === ' ' || res[res.length - 1].c === '\n')) continue;
    res.push(out[p]);
  }
  return { text: res.map((x) => x.c).join(''), map: res.map((x) => x.i), source: src };
}

/* ------------------------------------------------------------------ *
 * 2. Токены и предложения
 * ------------------------------------------------------------------ */
function expandStars(norm) {
  // «т*пые» → перебор букв на месте звёздочек (до 2 звёздочек)
  const stars = (norm.match(/\*/g) || []).length;
  if (!stars || stars > 2) return [norm.replace(/\*/g, '')];
  let variants = [norm];
  for (let s = 0; s < stars; s++) {
    const next = [];
    for (const v of variants) for (const ch of ALPHABET) next.push(v.replace('*', ch));
    variants = next;
  }
  return variants;
}

export function tokenize(normText) {
  const tokens = [];
  const sentences = [];
  let sent = 0, sentStart = 0;
  const re = /[а-яa-z0-9]+(?:\*+[а-яa-z0-9]*)*|[.!?…;\n]+/g;
  let m;
  while ((m = re.exec(normText))) {
    const w = m[0];
    if (/^[.!?…;\n]+$/.test(w)) {
      // «т.д.» и цифры через точку не рвут предложение
      if (w === '.' && /\d/.test(normText[m.index - 1] || '') && /\d/.test(normText[m.index + 1] || '')) continue;
      sentences.push({ start: sentStart, end: m.index + w.length });
      sentStart = m.index + w.length;
      sent++;
      continue;
    }
    const alts = w.includes('*') ? expandStars(w).map((n) => ({ norm: n, stem: stem(n) })) : [{ norm: w, stem: stem(w) }];
    // опечатка с удвоенной буквой: «дурры» → «дуры»
    const single = alts[0].norm.replace(/([а-я])\1/g, '$1');
    if (single !== alts[0].norm && single.length >= 3) alts.push({ norm: single, stem: stem(single) });
    tokens.push({ idx: tokens.length, norm: alts[0].norm, stem: alts[0].stem, alts, ns: m.index, ne: m.index + w.length, sent, masked: w.includes('*'), raw: w });
  }
  sentences.push({ start: sentStart, end: normText.length });
  return { tokens, sentences };
}

/* ------------------------------------------------------------------ *
 * 3. Компиляция словарей: «слово|форма», «префикс*», «=точная форма», фразы
 * ------------------------------------------------------------------ */
// «лёгкая основа»: слово без конечных гласных; страхует от расхождений стеммера (душнила → душн, душнилы → душнил)
export function light(w) { return w.length >= 5 ? w.replace(/[аяоеиыуюйь]+$/, '') : null; }
function compileWord(word) {
  if (word.startsWith('=')) return { t: 'exact', v: word.slice(1) };
  if (word.endsWith('*')) return { t: 'prefix', v: word.slice(0, -1) };
  return { t: 'stem', v: stem(word), l: light(word) };
}
function compileW(w) {
  const pats = [];
  for (const alt of String(w).toLowerCase().replace(/ё/g, 'е').split('|')) {
    const words = alt.trim().split(/[\s,]+/).filter(Boolean);
    if (!words.length) continue;
    // «=» относится к каждому слову фразы, если стоит в начале
    const exactAll = words[0].startsWith('=') && words.length > 1;
    pats.push(words.map((x, i) => compileWord(exactAll && i > 0 && !x.startsWith('=') ? '=' + x : x)));
  }
  return pats;
}
function tokMatch(tok, m) {
  for (const a of tok.alts) {
    if (m.t === 'exact' && a.norm === m.v) return true;
    if (m.t === 'prefix' && a.norm.startsWith(m.v)) return true;
    if (m.t === 'stem' && (a.stem === m.v || (a.norm === m.v && m.v.length > 0))) return true;
    if (m.t === 'stem' && m.l && m.l.length >= 5 && light(a.norm) === m.l) return true;
    // длинные основы: «инфоцыган» ловит «инфоцыгане», «блогер» — «блогерша»
    if (m.t === 'stem' && m.v.length >= 6 && a.stem.startsWith(m.v) && a.stem.length - m.v.length <= 3) return true;
  }
  return false;
}
function compileList(list) {
  return (list || []).map((entry) => {
    const e = typeof entry === 'string' ? { w: entry } : entry;
    let re = null;
    if (e.re) { try { re = new RegExp(e.re, 'gu'); } catch { re = null; } }
    return { e, pats: e.w ? compileW(e.w) : [], re };
  });
}

const cache = new WeakMap();
export function compile(config) {
  if (cache.has(config)) return cache.get(config);
  const d = config.dict || {};
  const c = {
    groups: compileList(d.groups),
    groupPhrases: compileList(d.groupPhrases),
    quantifiers: compileList(d.quantifiers),
    attribution: compileList(d.attribution),
    attrVerbs: compileList((d.attributionVerbs || []).map((w) => ({ w }))),
    person: compileList(d.personWords),
    evaluative: compileList(d.evaluative),
    obscene: compileList(d.obscene),
    obsceneMasks: compileList(d.obsceneMasks),
    whitelist: compileList(d.whitelist),
    irony: compileList(d.irony),
    unproven: compileList(d.unproven),
    source: compileList(d.sourceWords),
    product: compileList(d.productWords),
    neutral: compileList(d.neutralizers),
    condemn: compileList(d.condemnation),
    negations: compileList(d.negations),
    hedges: compileList(d.hedges),
    replacements: compileList((config.replacements || []).map((r) => ({ ...r, w: r.from }))),
    markerRx: (config.markers || []).map((mk) => ({ id: mk.id, list: compileList((mk.rx || []).map((re) => ({ re }))) })),
    markers: Object.fromEntries((config.markers || []).map((mk) => [mk.id, mk]))
  };
  cache.set(config, c);
  return c;
}

// все вхождения словаря в токены (фразы — внутри одного предложения)
function findHits(tokens, list) {
  const hits = [];
  for (const item of list) {
    for (const pat of item.pats) {
      for (let i = 0; i + pat.length <= tokens.length; i++) {
        let ok = true;
        for (let k = 0; k < pat.length; k++) {
          const t = tokens[i + k];
          if (t.sent !== tokens[i].sent || !tokMatch(t, pat[k])) { ok = false; break; }
        }
        if (ok) hits.push({ entry: item.e, i0: i, i1: i + pat.length - 1, sent: tokens[i].sent });
      }
    }
  }
  return hits;
}
// регулярки по нормализованному тексту
function findRegex(normText, list) {
  const hits = [];
  for (const item of list) {
    if (!item.re) continue;
    item.re.lastIndex = 0;
    let m;
    while ((m = item.re.exec(normText))) {
      let s = m.index, e = m.index + m[0].length;
      // отрезаем ведущий разделитель (группа «(^|[^а-я])»)
      while (s < e && /[\s.,!?…;:()«»"'—–-]/.test(normText[s]) && e - s > 1) s++;
      if (e > s) hits.push({ entry: item.e, ns: s, ne: e });
      if (m[0].length === 0) item.re.lastIndex++;
    }
  }
  return hits;
}
// мат: регулярки проверяются на каждом слове целиком (^…$) и на всех раскрытиях звёздочек;
// маски вроде «п***ц» (больше двух звёздочек) — отдельным списком obsceneMasks по слову со звёздочками
export function obsceneHit(tok, C) {
  for (const a of tok.alts) {
    for (const item of C.obscene) {
      if (!item.re) continue;
      item.re.lastIndex = 0;
      if (item.re.test(a.norm)) return { entry: item.e, form: a.norm };
    }
  }
  if (tok.masked && tok.raw) {
    for (const item of C.obsceneMasks) {
      if (!item.re) continue;
      item.re.lastIndex = 0;
      if (item.re.test(tok.raw)) return { entry: item.e, form: item.e.form || tok.raw, mask: true };
    }
  }
  return null;
}
function sentOf(sentences, ns) {
  for (let i = 0; i < sentences.length; i++) if (ns < sentences[i].end) return i;
  return sentences.length - 1;
}
const inSent = (hits, s) => hits.some((h) => h.sent === s);
const covers = (hits, i) => hits.some((h) => h.i0 <= i && i <= h.i1);

/* ------------------------------------------------------------------ *
 * 4. Анализ
 * ------------------------------------------------------------------ */
export const ADJ_END = /(ые|ие|ая|яя|ой|ый|ий|ое|ее|их|ых|ым|им|ую|юю|ими|ыми)$/;
const PLURAL_END = /(ы|и|ые|ие|ам|ям|ами|ями|ах|ях|ов|ев|ей|ых|их|ым|им|ек|ок|ин|ан|ян|ен|ер)$/;
export const FUNC = new Set(['тут', 'там', 'все', 'уже', 'не', 'и', 'а', 'но', 'же', 'ли', 'бы', 'вообще', 'просто', 'совсем', 'очень', 'такие', 'такой', 'такая', 'как', 'ну', 'вот', 'еще', 'опять', 'снова', 'прямо', 'реально', 'конечно', 'это', 'то', 'для', 'по', 'в', 'на', 'у', 'с', 'со', 'до', 'от', 'из', 'за', 'к', 'о', 'об', 'что', 'чем', 'было', 'были', 'был', 'была', 'есть', 'будет', 'стали', 'стал', 'стала', 'слишком', 'пиздец']);

export function spanOrig(norm, ns, ne) {
  const s = norm.map[ns] ?? 0;
  const e = (norm.map[Math.max(ns, ne - 1)] ?? s) + 1;
  return { start: s, end: e };
}
export function tokSpan(norm, tokens, i0, i1) { return spanOrig(norm, tokens[i0].ns, tokens[i1].ne); }
function tokText(norm, tokens, i0, i1) { const sp = tokSpan(norm, tokens, i0, i1); return norm.source.slice(sp.start, sp.end); }
const firstForm = (w) => String(w || '').split('|')[0].replace(/^=/, '').replace(/\*$/, '');

export function analyze(text, config, opts = {}) {
  const C = compile(config);
  const norm = normalize(text);
  const nt = norm.text;
  const { tokens, sentences } = tokenize(nt);
  const findings = [];
  let fid = 0;
  const add = (f) => { f.id = f.id || `${f.marker}-${fid++}`; findings.push(f); return f; };

  const groupHits = findHits(tokens, C.groups);
  const groupPhraseHits = findHits(tokens, C.groupPhrases);
  const qHits = findHits(tokens, C.quantifiers);
  const personHits = findHits(tokens, C.person);
  const evalHits = findHits(tokens, C.evaluative);
  const whiteHits = findHits(tokens, C.whitelist);
  const neutralHits = findHits(tokens, C.neutral);
  const condemnHits = findHits(tokens, C.condemn);
  const negHits = findHits(tokens, C.negations);
  const sourceHits = findHits(tokens, C.source);
  const productHits = findHits(tokens, C.product);
  const attrVerbHits = findHits(tokens, C.attrVerbs);
  // источник засчитывается и по регулярке (ссылки)
  const hasLink = /https?:\/\/|www\.|t\.me\//.test(nt);

  // кавычки: «…», "…" не длиннее 60 символов
  const quotes = [];
  { const qre = /«([^»\n]{1,60})»|"([^"\n]{1,60})"/g; let m; while ((m = qre.exec(nt))) quotes.push({ ns: m.index, ne: m.index + m[0].length, inner: (m[1] || m[2] || '').trim() }); }
  const inQuotes = (t) => quotes.some((q) => t.ns > q.ns && t.ne < q.ne);

  const isPersonTok = (i) => covers(personHits, i) || covers(groupHits, i);
  const sentHasPerson = (s) => inSent(personHits, s) || inSent(groupHits, s);

  /* ---------- Оценочная лексика ---------- */
  const evalFound = [];
  const seenEval = new Set();
  for (const h of [...evalHits].sort((a, b) => (b.i1 - b.i0) - (a.i1 - a.i0) || a.i0 - b.i0)) {
    const key = h.i0 + ':' + h.i1;
    if (seenEval.has(key)) continue;
    if (evalFound.some((o) => o.i0 <= h.i1 && o.i1 >= h.i0)) continue;
    // если та же позиция покрыта более длинной фразой — берём длинную
    if (evalHits.some((o) => o !== h && o.i0 <= h.i0 && o.i1 >= h.i1 && (o.i1 - o.i0) > (h.i1 - h.i0))) continue;
    seenEval.add(key);
    if (whiteHits.some((w) => w.i0 <= h.i1 && w.i1 >= h.i0)) continue;
    const kind = h.entry.kind || 'always';
    const s = h.sent;
    let personCtx = false;
    for (let k = Math.max(0, h.i0 - 3); k <= Math.min(tokens.length - 1, h.i1 + 3); k++) {
      if (k >= h.i0 && k <= h.i1) continue;
      if (tokens[k].sent === s && isPersonTok(k)) personCtx = true;
    }
    let status = null;
    if (kind === 'always') status = 'found';
    else if (kind === 'ctx') {
      if (personCtx) status = 'found';
      else {
        const nx = tokens[h.i1 + 1];
        const nextIsThing = nx && nx.sent === s && !FUNC.has(nx.norm) && !isPersonTok(nx.idx) && !/^\d/.test(nx.norm);
        if (nextIsThing) status = null; // определяет предмет: «толстый свитер»
        else if (sentHasPerson(s)) status = 'found';
        else status = 'maybe';
      }
    } else if (kind === 'gray') {
      status = personCtx || sentHasPerson(s) ? 'maybe' : null;
    }
    if (!status) continue;
    const reasons = [];
    // отрицание прямо перед словом
    const prev = [tokens[h.i0 - 1], tokens[h.i0 - 2]].filter((t) => t && t.sent === s);
    if (prev.some((t) => covers(negHits, t.idx))) { status = 'maybe'; reasons.push('стоит с отрицанием'); }
    if (inQuotes(tokens[h.i0]) && inSent(condemnHits, s)) { status = 'maybe'; reasons.push('слово в кавычках внутри осуждения'); }
    if (kind === 'gray') reasons.push('слово из серой зоны');
    const word = tokText(norm, tokens, h.i0, h.i1);
    const rule = `оценочное слово «${word}» (${h.entry.cat})` + (kind === 'ctx' && personCtx ? ' рядом с человеком' : '') + (reasons.length ? ` — ${reasons.join(', ')}` : '');
    evalFound.push(h);
    add({ marker: 'evaluative', status, spans: [tokSpan(norm, tokens, h.i0, h.i1)], rule, tip: h.entry.tip || config.dict?.evaluativeCatTips?.[h.entry.cat] || '', alt: h.entry.alt, cat: h.entry.cat, sent: s, i0: h.i0, i1: h.i1, word });
  }
  // мат и грубая лексика — проверка каждого слова (и всех вариантов под звёздочками); слово в подсказке не выводим
  for (const t of tokens) {
    if (evalFound.some((h) => h.i0 <= t.idx && t.idx <= h.i1)) continue;
    const hit = obsceneHit(t, C);
    if (!hit) continue;
    const cat = hit.entry.cat || 'мат';
    add({ marker: 'evaluative', status: 'found', spans: [tokSpan(norm, tokens, t.idx, t.idx)], rule: cat === 'мат' ? 'обсценная лексика (мат)' + (t.masked || hit.mask ? ', даже под звёздочками' : '') : 'грубая лексика', tip: config.dict?.evaluativeCatTips?.[cat] || config.dict?.evaluativeCatTips?.['мат'] || '', sent: t.sent, obscene: true, cat, matched: hit.form, i0: t.idx, i1: t.idx });
  }

  /* ---------- Обобщение о группе ---------- */
  const genFound = new Set();
  const pushGen = (status, spans, rule, tip, sent, key, type, extra) => {
    if (key && genFound.has(key)) return;
    if (key) genFound.add(key);
    add({ marker: 'generalization', status, spans, rule, tip: tip || '', sent, type: type || '', ...(extra || {}) });
  };
  // «не все», «не каждый», «не всегда» — это уже не обобщение
  const negated = (q) => tokens[q.i0 - 1]?.norm === 'не' && tokens[q.i0 - 1].sent === q.sent;
  const qLive = qHits.filter((q) => !negated(q));
  const hedgeHits = findHits(tokens, C.hedges);
  // «некоторые блогеры», «часть женщин», «мои знакомые мужчины»
  const hedged = (g) => hedgeHits.some((h) => h.sent === g.sent && h.i1 < g.i0 && g.i0 - h.i1 <= 3);
  const gapOk = (from, to) => {
    // запятая или тире между квантором и группой рвут связь: «Ой, всё, феминистки…»
    if (from > 0 && to < tokens.length && /[,—–:;()]/.test(nt.slice(tokens[from - 1].ne, tokens[to].ns))) return false;
    for (let k = from; k < to; k++) {
      const t = tokens[k];
      if (FUNC.has(t.norm) || ADJ_END.test(t.norm) || ['эти', 'этих', 'наши', 'ваши', 'мои', 'твои', 'их', 'эта', 'этот', 'эту', 'наш', 'ваш', 'современные', 'нынешние', 'местные'].includes(t.norm)) continue;
      return false;
    }
    return true;
  };
  for (const g of groupHits) {
    // вложенные совпадения: оставляем самое длинное
    if (groupHits.some((o) => o !== g && o.i0 <= g.i0 && o.i1 >= g.i1 && (o.i1 - o.i0) > (g.i1 - g.i0))) continue;
    const s = g.sent;
    const sens = !!g.entry.sens;
    const neutral = !sens && inSent(neutralHits, s);
    const gName = tokText(norm, tokens, g.i0, g.i1);
    const plural = PLURAL_END.test(tokens[g.i1].norm) || sens;
    const key = 'g' + g.i0;
    if (neutral) continue;
    // квантор перед группой: «все блогеры», «каждая девушка», «типичная москвичка»
    let done = false;
    if (hedged(g)) continue;
    for (const q of qLive) {
      if (q.sent !== s) continue;
      const qText = tokText(norm, tokens, q.i0, q.i1);
      const kind = q.entry.kind;
      if (kind === 'pre' && q.i1 < g.i0 && (g.i0 - q.i1 - 1) <= (sens ? 4 : 2) && gapOk(q.i1 + 1, g.i0)) {
        pushGen('found', [tokSpan(norm, tokens, q.i0, q.i1), tokSpan(norm, tokens, g.i0, g.i1)], `группа «${gName}» + квантор «${qText}»`, '', s, key, 'quant', { q: [q.i0, q.i1], g: [g.i0, g.i1] }); done = true; break;
      }
      // «блогеры все такие», «женщины всегда…», «мужики вечно…»
      if (q.i0 > g.i1 && (q.i0 - g.i1 - 1) <= (kind === 'adv' ? 3 : 1) && plural && (kind === 'adv' || q.i0 - g.i1 === 1)) {
        pushGen('found', [tokSpan(norm, tokens, g.i0, g.i1), tokSpan(norm, tokens, q.i0, q.i1)], `группа «${gName}» + квантор «${qText}»`, '', s, key, 'quant', { q: [q.i0, q.i1], g: [g.i0, g.i1] }); done = true; break;
      }
      if (sens && kind && Math.abs(q.i0 - g.i0) <= 6) {
        pushGen('found', [tokSpan(norm, tokens, q.i0, q.i1), tokSpan(norm, tokens, g.i0, g.i1)], `чувствительная группа «${gName}» + квантор «${qText}»`, '', s, key, 'quant', { q: [q.i0, q.i1], g: [g.i0, g.i1] }); done = true; break;
      }
    }
    if (done) continue;
    // приписывание свойства: «женщины не умеют…»
    if (plural) {
      for (const v of attrVerbHits) {
        if (v.sent !== s || v.i0 <= g.i1 || v.i0 - g.i1 > 4) continue;
        const between = tokens.slice(g.i1 + 1, v.i0).map((t) => t.norm);
        if (between.includes('не') || between.includes('только') || between.includes('лишь')) {
          pushGen('found', [tokSpan(norm, tokens, g.i0, v.i1)], `группе «${gName}» приписано свойство («${tokText(norm, tokens, g.i1 + 1, v.i1)}»)`, '', s, key, 'attr', { g: [g.i0, g.i1] }); done = true; break;
        }
      }
      if (done) continue;
      // группа + оценка в одном предложении: «девушки тяжелее 55 кг — жирненькие»
      const ev = findings.find((f) => f.marker === 'evaluative' && f.sent === s && f.status === 'found' && !f.obscene);
      if (ev && ev.i0 !== g.i0 && (sens || /(ы|и|е)$/.test(tokens[g.i1].norm))) {
        pushGen('found', [tokSpan(norm, tokens, g.i0, g.i1), ...ev.spans], `оценка «${ev.word}» приписана группе «${gName}»`, '', s, key, 'evalgroup', { g: [g.i0, g.i1] }); continue;
      }
      // «Девушки — …», «Блогеры — это …» в начале предложения
      const sentText = nt.slice(sentences[s].start, sentences[s].end);
      const gFirst = tokens.findIndex((t) => t.sent === s);
      if (g.i0 - gFirst <= 1 && /\s[—–-]\s|\sэто\s/.test(sentText) && (inSent(attrVerbHits, s) || findings.some((f) => f.marker === 'evaluative' && f.sent === s))) {
        pushGen('maybe', [tokSpan(norm, tokens, g.i0, g.i1)], `утверждение обо всей группе «${gName}»`, '', s, key, 'start', { g: [g.i0, g.i1] });
      }
    }
  }
  // «вы все тупые», «все толстухи…»: квантор или «вы все» рядом с оценкой человека
  for (const f of findings.filter((x) => x.marker === 'evaluative' && x.status === 'found' && !x.obscene && x.i0 != null)) {
    const s = f.sent;
    const sentText = nt.slice(sentences[s].start, sentences[s].end);
    if (/(^|[^а-я])((вы|они) все|все (вы|они))([^а-я]|$)/.test(sentText)) {
      pushGen('found', [...f.spans], `оценка «${f.word}» обращена ко всем сразу («вы все»)`, '', s, 'pv' + s, 'vyall'); continue;
    }
    const q = qLive.find((h) => h.sent === s && h.entry.kind === 'pre' && h.i1 < f.i0 && f.i0 - h.i1 <= 2 && gapOk(h.i1 + 1, f.i0));
    if (q) pushGen('found', [tokSpan(norm, tokens, q.i0, q.i1), ...f.spans], `квантор «${tokText(norm, tokens, q.i0, q.i1)}» + ярлык «${f.word}»`, '', s, 'qe' + f.i0, 'quant', { q: [q.i0, q.i1] });
  }
  // фразы-насмешки, указывающие на группу («детский отдел»)
  for (const h of groupPhraseHits) {
    pushGen('found', [tokSpan(norm, tokens, h.i0, h.i1)], h.entry.label || `насмешка над группой (${h.entry.cat})`, h.entry.tip, h.sent, 'p' + h.i0, 'phrase');
  }
  // шаблоны приписывания: «такие, как вы», «кто …, тот …», «поют они как …»
  for (const h of findRegex(nt, C.attribution)) {
    const s = sentOf(sentences, h.ns);
    pushGen('found', [spanOrig(norm, h.ns, h.ne)], `шаблон: ${h.entry.label || 'приписывание свойства группе'}`, h.entry.tip, s, 'a' + h.ns, 'template');
  }
  // контекст «На что вы отвечаете?»: группа в вопросе + колкость в ответе
  if (opts.context) {
    const cn = normalize(opts.context);
    const ct = tokenize(cn.text);
    const cg = findHits(ct.tokens, C.groups).concat(findHits(ct.tokens, C.groupPhrases));
    const second = tokens.some((t) => ['ты', 'вы', 'вам', 'тебе', 'тебя', 'вас', 'твой', 'ваш', 'иди', 'идите', 'сходи'].includes(t.norm));
    const irStrong = findRegex(nt, C.irony).some((h) => h.entry.strength === 'strong');
    if (cg.length && (second || !groupHits.length) && !findings.some((f) => f.marker === 'generalization') && (findings.some((f) => f.marker === 'evaluative') || irStrong)) {
      const gname = cn.source.slice(cn.map[ct.tokens[cg[0].i0].ns], cn.map[ct.tokens[cg[0].i1].ne - 1] + 1);
      pushGen('maybe', [], `ответ человеку из группы «${gname}» (из контекста) с оценкой`, '', 0, 'ctx', 'ctx');
    }
  }

  /* ---------- Ирония ---------- */
  const ironySigns = [];
  const irHits = findRegex(nt, C.irony).sort((a, b) => (b.ne - b.ns) - (a.ne - a.ns));
  const taken = [];
  for (const h of irHits) {
    if (taken.some((t) => t.ns <= h.ns && t.ne >= h.ne)) continue;
    taken.push(h);
    ironySigns.push({ label: h.entry.label, strength: h.entry.strength || 'weak', span: spanOrig(norm, h.ns, h.ne) });
  }
  // насмешливые кавычки вокруг одного слова
  for (const q of quotes) if (/^[а-яa-z-]+$/.test(q.inner) && !inSent(condemnHits, sentOf(sentences, q.ns))) ironySigns.push({ label: `насмешливые кавычки «${q.inner}»`, strength: 'weak', span: spanOrig(norm, q.ns, q.ne) });
  const strong = ironySigns.filter((x) => x.strength === 'strong').length;
  const weak = ironySigns.length - strong;
  const otherRisk = findings.some((f) => f.marker === 'generalization' || f.marker === 'evaluative');
  const ironyAsk = !!opts.manualIrony || strong > 0 || weak >= 2 || (weak >= 1 && otherRisk);
  const ironyAnswer = opts.ironyAnswer || null;
  if (ironyAsk) {
    const counted = ironyAnswer === 'no' || ironyAnswer === 'unsure';
    add({
      id: 'irony', marker: 'irony', status: counted ? 'found' : ironyAnswer === 'yes' ? 'dismissed' : 'pending',
      spans: ironySigns.map((x) => x.span),
      rule: ironySigns.length ? 'признаки шутки: ' + [...new Set(ironySigns.map((x) => x.label))].join(', ') : 'вы отметили, что тут есть шутка',
      tip: '', sent: 0
    });
  }

  /* ---------- Факт без доказательств ---------- */
  const unHits = findHits(tokens, C.unproven);
  const seenUn = new Set();
  for (const h of unHits) {
    if (unHits.some((o) => o !== h && o.i0 <= h.i0 && o.i1 >= h.i1 && (o.i1 - o.i0) > (h.i1 - h.i0))) continue;
    if (inSent(sourceHits, h.sent) || hasLink) continue;
    if (/\?/.test(nt.slice(sentences[h.sent].start, sentences[h.sent].end))) continue;
    if (h.entry.numeric && inSent(productHits, h.sent) && !inSent(groupHits, h.sent)) continue;
    if (seenUn.has(h.sent + ':' + h.i0)) continue;
    seenUn.add(h.sent + ':' + h.i0);
    add({ marker: 'unproven', status: 'found', spans: [tokSpan(norm, tokens, h.i0, h.i1)], rule: `категоричная формула «${tokText(norm, tokens, h.i0, h.i1)}» без источника`, tip: '', sent: h.sent, type: 'formula' });
  }
  for (const h of findRegex(nt, C.unproven)) add({ marker: 'unproven', status: 'found', spans: [spanOrig(norm, h.ns, h.ne)], rule: h.entry.label || 'категоричное утверждение без источника', sent: sentOf(sentences, h.ns) });
  // цифры и проценты о людях без источника
  for (let s = 0; s < sentences.length; s++) {
    const nums = tokens.filter((t) => t.sent === s && /^\d/.test(t.norm));
    if (!nums.length) continue;
    if (!(inSent(groupHits, s) || personHits.some((p) => p.sent === s && ['люди', 'людей', 'человек'].some((w) => tokens[p.i0].norm.startsWith(w.slice(0, 4)))))) continue;
    if (inSent(productHits, s) || inSent(sourceHits, s) || inSent(neutralHits, s) || hasLink) continue;
    if (findings.some((f) => f.marker === 'unproven' && f.sent === s)) continue;
    const n = nums[0];
    let i1 = n.idx;
    if (tokens[i1 + 1] && tokens[i1 + 1].sent === s && /^(кг|процент|процентов|%|из)$/.test(tokens[i1 + 1].norm)) i1++;
    add({ marker: 'unproven', status: 'found', spans: [tokSpan(norm, tokens, n.idx, i1)], rule: 'цифра о людях без источника', tip: '', sent: s, type: 'number' });
  }

  // утверждение о группе как о факте: «доказано, что женщины…»
  for (const f of findings.filter((x) => x.marker === 'unproven')) {
    const g = groupHits.find((h) => h.sent === f.sent && (PLURAL_END.test(tokens[h.i1].norm) || h.entry.sens));
    if (!g || hedged(g) || (!g.entry.sens && inSent(neutralHits, f.sent))) continue;
    pushGen('found', [tokSpan(norm, tokens, g.i0, g.i1)], `свойство группы «${tokText(norm, tokens, g.i0, g.i1)}» подано как факт`, '', f.sent, 'g' + g.i0, 'fact', { g: [g.i0, g.i1] });
  }

  /* ---------- Продвинутые регулярки из админки ---------- */
  for (const mk of C.markerRx) for (const h of findRegex(nt, mk.list)) add({ marker: mk.id, status: 'found', spans: [spanOrig(norm, h.ns, h.ne)], rule: 'правило из админки: ' + (h.entry.re || ''), sent: sentOf(sentences, h.ns) });

  /* ---------- Нейросеть ---------- */
  const nnCfg = config.nn || {};
  const nn = opts.nn || null;
  if (nn && nnCfg.enabled !== false && nnCfg.countEvaluative) {
    const thr = Number(nnCfg.threshold ?? 0.5);
    const hasEval = findings.some((f) => f.marker === 'evaluative' && f.status === 'found');
    if (!hasEval && (Number(nn.insult || 0) >= thr || Number(nn.obscenity || 0) >= thr)) {
      const cls = Number(nn.insult || 0) >= Number(nn.obscenity || 0) ? 'оскорбление' : 'мат';
      add({ id: 'evaluative-nn', marker: 'evaluative', status: 'found', source: 'nn', spans: [], rule: `найдено нейросетью: ${cls}, ${Math.round(Math.max(nn.insult || 0, nn.obscenity || 0) * 100)} %`, tip: '' });
    }
  }

  /* ---------- Ответы «Да/Нет» на «Возможно» ---------- */
  const answers = opts.maybeAnswers || {};
  for (const f of findings) if (f.status === 'maybe' && answers[f.id] === true) f.status = 'confirmed';
  for (const f of findings) if (f.status === 'maybe' && answers[f.id] === false) f.status = 'rejected';

  const res = summarize(findings, config, { norm, tokens, sentences, ironySigns, ironyAsk, ironyAnswer, C, nn });
  // для автоисправления: токены и предложения (в JSON не попадают)
  Object.defineProperty(res, 'internals', { value: { norm, tokens, sentences, C, personIdx: new Set(tokens.filter((t) => covers(personHits, t.idx) || covers(groupHits, t.idx)).map((t) => t.idx)) }, enumerable: false });
  return res;
}

function summarize(findings, config, ctx) {
  const markers = {};
  let score = 0;
  for (const mk of config.markers || []) {
    const fs = findings.filter((f) => f.marker === mk.id);
    const counted = fs.some((f) => f.status === 'found' || f.status === 'confirmed');
    const maybe = !counted && fs.some((f) => f.status === 'maybe');
    const pending = fs.some((f) => f.status === 'pending');
    markers[mk.id] = { counted, maybe, pending, findings: fs, weight: Number(mk.weight) || 0 };
    if (counted) score += Number(mk.weight) || 0;
  }
  score = Math.max(0, Math.min(100, score));
  const level = levelFor(score, config);

  // «Как сказать безопаснее»
  const reps = [];
  const seen = new Set();
  for (const h of findHits(ctx.tokens, ctx.C.replacements)) {
    const key = h.entry.from;
    if (seen.has(key)) continue;
    // предлагаем замену только там, где есть находка
    const sp = tokSpan(ctx.norm, ctx.tokens, h.i0, h.i1);
    const related = findings.some((f) => (f.status !== 'dismissed' && f.status !== 'rejected') && f.spans.some((s) => s.start < sp.end && s.end > sp.start));
    if (!related) continue;
    seen.add(key);
    reps.push({ from: ctx.norm.source.slice(sp.start, sp.end), to: h.entry.to || [], note: h.entry.note || '' });
  }
  for (const f of findings) {
    if (f.marker !== 'evaluative' || !f.word || f.status === 'rejected') continue;
    if (reps.some((r) => r.from.toLowerCase() === f.word.toLowerCase())) continue;
    if (f.tip) reps.push({ from: f.word, to: [], note: f.tip });
  }
  return { score, level, markers, findings, ironySigns: ctx.ironySigns, ironyAsk: ctx.ironyAsk, ironyAnswer: ctx.ironyAnswer, replacements: reps, normalized: ctx.norm.text, nn: ctx.nn };
}

export function levelFor(score, config) {
  const levels = [...(config.levels || [])].sort((a, b) => a.min - b.min);
  let lv = levels[0] || { id: 'low', name: 'Низкий риск', min: 0 };
  for (const l of levels) if (score >= l.min) lv = l;
  return lv;
}

// Набор маркеров, которые «сработали» для замера точности:
// найдено или «Возможно» (считаем строго, как тревогу) + ирония, если сайт задал вопрос.
export function predictedMarkers(result) {
  const out = new Set();
  for (const [id, m] of Object.entries(result.markers)) {
    if (id === 'irony') { if (result.ironyAsk) out.add(id); continue; }
    if (m.counted || m.maybe) out.add(id);
  }
  return out;
}

// Итог для «Поделиться»: без текста поста
export function shareReport(result, config, withText) {
  const names = (config.markers || []).filter((mk) => result.markers[mk.id]?.counted).map((mk) => mk.short || mk.name);
  let s = `Риск ${result.score} %, ${String(result.level.name || '').toLowerCase().replace(' риск', '')}. Маркеры: ${names.length ? names.join(', ') : 'не найдены'}.`;
  if (withText) s += `\nТекст: «${withText}»`;
  return s + '\nПроверено на сайте «Опасен ли твой пост?»';
}
