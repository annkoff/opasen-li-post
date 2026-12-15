// Интерфейс «Опасен ли твой пост?». Логика проверки — в analyzer.js и apology.js.
import { analyze, shareReport, MARKER_IDS } from './analyzer.js?v=202612151136';
import { checkApology } from './apology.js?v=202612151136';
import { rewrite } from './rewrite.js?v=202612151136';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватный режим или квота */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
};

let CFG = null;
const S = { text: '', context: '', ironyAnswer: null, manualIrony: false, maybeAnswers: {}, nn: null, result: null, nnState: 'idle', nnProgress: 0, pauseDismissed: false, shareWithText: false };

/* ---------------- Загрузка ---------------- */
async function loadConfig() {
  const res = await fetch('./data/config.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('config ' + res.status);
  return res.json();
}

function isDark() {
  const t = document.documentElement.dataset.theme;
  if (t === 'dark') return true;
  if (t === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}
const mk = (id) => CFG.markers.find((m) => m.id === id) || { id, name: id, short: id, color: '#eee', icon: '•' };
const mColor = (m) => (isDark() ? m.colorDark || m.color : m.color);

/* ---------------- Тема ---------------- */
function initTheme() {
  $('#themeBtn').addEventListener('click', () => {
    const next = isDark() ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('opasen-theme', next); } catch { /* ignore */ }
    rerenderAll();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', rerenderAll);
}
function rerenderAll() { if (S.result) renderResult(); renderCases(); }

/* ---------------- Навигация ---------------- */
const VIEWS = ['check', 'apology', 'cases', 'quiz', 'about'];
function route() {
  const v = (location.hash || '#check').slice(1).split('?')[0];
  const view = VIEWS.includes(v) ? v : 'check';
  for (const id of VIEWS) $('#view-' + id).hidden = id !== view;
  for (const a of $$('.tabs a')) { if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  const titles = { check: '', apology: 'Проверка извинения · ', cases: 'Кейсы · ', quiz: 'Тренажёр · ', about: 'О проекте · ' };
  document.title = titles[view] + (CFG?.texts?.siteTitle || 'Опасен ли твой пост?');
  hideTip();
}
function go(view) {
  if (location.hash !== '#' + view) location.hash = view;
  else route();
  window.scrollTo({ top: 0 });
}

/* ---------------- Нейросеть ---------------- */
let worker = null, reqId = 0;
const pending = new Map();
function nnEnabled() { return CFG.nn?.enabled !== false; }
function startWorker() {
  if (worker || !nnEnabled()) return;
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') { S.nnState = 'unsupported'; return; }
  try {
    worker = new Worker(new URL('./nn-worker.js?v=202612151136', import.meta.url), { type: 'module' });
  } catch { S.nnState = 'unsupported'; worker = null; return; }
  S.nnState = 'loading';
  worker.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === 'progress') { S.nnProgress = m.total ? m.loaded / m.total : 0; updateNNBlock(); }
    if (m.type === 'ready') { S.nnState = 'ready'; updateNNBlock(); }
    if (m.type === 'result') { const p = pending.get(m.id); pending.delete(m.id); p?.resolve(m.scores); }
    if (m.type === 'error') {
      const p = pending.get(m.id); pending.delete(m.id);
      console.warn('Нейросеть недоступна:', m.message);
      S.nnState = 'error'; S.nnError = m.message; p?.reject(new Error(m.message)); updateNNBlock();
    }
  };
  worker.onerror = (ev) => { console.warn('Нейросеть: ошибка воркера', ev.message || ''); S.nnState = 'error'; for (const p of pending.values()) p.reject(new Error('worker')); pending.clear(); updateNNBlock(); };
  worker.postMessage({ type: 'load' });
  // слишком медленно — не блокируем: правила уже работают
  setTimeout(() => { if (S.nnState === 'loading' && S.nnProgress === 0) { S.nnSlow = true; updateNNBlock(); } }, 20000);
}
function classify(text) {
  return new Promise((resolve, reject) => {
    if (!worker) return reject(new Error('no worker'));
    const id = ++reqId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ type: 'classify', id, text });
  });
}

/* ---------------- Проверка ---------------- */
function runCheck({ keepAnswers = false } = {}) {
  const text = $('#postText').value.trim();
  if (!text) { $('#postText').focus(); toast('Вставьте текст для проверки'); return; }
  const context = $('#ctxText').value.trim();
  if (!keepAnswers || text !== S.text) { S.ironyAnswer = null; S.maybeAnswers = {}; S.nn = null; S.pauseDismissed = false; }
  S.text = text; S.context = context;
  recompute();
  renderResult();
  saveHistory();
  $('#result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (nnEnabled()) {
    startWorker();
    if (worker && S.nnState !== 'error') {
      const t = text;
      S.nnBusy = true; updateNNBlock();
      classify(t).then((scores) => {
        if (t !== S.text) return;
        S.nn = scores; S.nnBusy = false; S.nnState = 'ready';
        recompute(); renderResult(); saveHistory();
      }).catch(() => { S.nnBusy = false; updateNNBlock(); });
    }
  }
}
function recompute() {
  S.result = analyze(S.text, CFG, { context: S.context, ironyAnswer: S.ironyAnswer, manualIrony: S.manualIrony, maybeAnswers: S.maybeAnswers, nn: S.nn });
}

/* ---------------- Отрисовка результата ---------------- */
const STATUS_TXT = { found: 'Найдено', confirmed: 'Найдено', maybe: 'Возможно', pending: 'Ждёт ответа', none: 'Не найдено', dismissed: 'Не найдено' };
function renderResult() {
  const r = S.result;
  if (!r) return;
  const lv = r.level;
  const box = $('#result');
  const counted = MARKER_IDS.filter((id) => r.markers[id]?.counted);
  box.innerHTML = `
    ${ironyBlock(r)}
    <div class="grid-2">
      <div class="card gauge-card" aria-label="Оценка риска">
        <h2 class="sr-only">Оценка по маркерам</h2>
        ${gaugeSVG(r.score, lv.color)}
        <div class="score"><span id="scoreNum">${r.score}</span>&nbsp;%</div>
        <div class="level-badge" style="background:${esc(lv.color)}">${lv.id === 'high' ? '▲' : lv.id === 'mid' ? '■' : '●'} ${esc(lv.name)}</div>
        <p class="level-text">${esc(lv.text || '')}</p>
        <div class="legend" aria-hidden="true">${(CFG.levels || []).map((l) => `<span><i style="background:${esc(l.color)}"></i>${esc(l.name.replace(' риск', ''))} ${l.min}+</span>`).join('')}</div>
      </div>
      <div class="card nn-card" id="nnBlock"></div>
    </div>
    <div class="card" style="margin-top:16px">
      <h2>Ваш текст</h2>
      <div class="hl-text" id="hlText">${highlight(S.text, r)}</div>
      <p class="small muted" style="margin:10px 0 0">Наведите или нажмите на выделенный фрагмент, чтобы увидеть, что не так. Значки: ${CFG.markers.map((m) => `${m.icon} ${esc(m.short)}`).join(' · ')}.</p>
    </div>
    <h2 style="margin-top:24px">Маркеры риска</h2>
    <div class="markers">${CFG.markers.map((m) => markerCard(m, r)).join('')}</div>
    ${rewriteBlock(r)}
    ${saferBlock(r)}
    ${pauseBlock(r)}
    <div class="card" style="margin-top:16px">
      <div class="btns" style="margin-top:0">
        <button class="btn btn-ghost" id="shareBtn" type="button">📋 Скопировать итог</button>
        <label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="shareText" ${S.shareWithText ? 'checked' : ''}> Добавить текст поста</label>
      </div>
      <p class="small muted" style="margin:8px 0 0">В отчёт попадёт только итог: «${esc(shareReport(r, CFG).split('\n')[0])}». Сам текст — только если вы отметите галочку.</p>
    </div>
    <p class="disclaimer">${esc(CFG.texts.disclaimer)}</p>`;
  // анимация шкалы
  const bar = $('.gauge .bar', box);
  if (bar) { const L = 314.16; bar.style.strokeDashoffset = L; requestAnimationFrame(() => requestAnimationFrame(() => { bar.style.strokeDashoffset = L * (1 - r.score / 100); })); }
  countUp($('#scoreNum'), r.score);
  updateNNBlock();
  bindResult();
  if (counted.length === 0 && !r.ironyAsk) { /* всё спокойно */ }
}
function countUp(el, to) {
  if (!el) return;
  const t0 = performance.now(), from = 0;
  const step = (t) => { const k = Math.min(1, (t - t0) / 200); el.textContent = Math.round(from + (to - from) * k); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function gaugeSVG(score, color) {
  return `<svg class="gauge" viewBox="0 0 240 130" role="img" aria-label="Риск ${score} процентов">
    <path class="track" d="M20 115 A100 100 0 0 1 220 115" fill="none" stroke-width="20" stroke-linecap="round"/>
    <path class="bar" d="M20 115 A100 100 0 0 1 220 115" fill="none" stroke="${esc(color)}" stroke-width="20" stroke-linecap="round" stroke-dasharray="314.16" stroke-dashoffset="314.16"/>
  </svg>`;
}
function ironyBlock(r) {
  if (!r.ironyAsk) return '';
  const q = esc(CFG.texts.ironyQuestion);
  const labels = { yes: 'Да', no: 'Нет', unsure: 'Не уверен(а)' };
  if (S.ironyAnswer) {
    return `<div class="card soft" style="margin-bottom:16px"><b>🎭 ${q}</b><br>Ваш ответ: <b>${labels[S.ironyAnswer]}</b>. ${S.ironyAnswer === 'yes' ? 'Ирония не засчитана.' : 'Маркер «ирония без контекста» засчитан.'} <button class="btn btn-ghost btn-sm" data-irony="" type="button">Изменить ответ</button></div>`;
  }
  const signs = [...new Set((r.ironySigns || []).map((s) => s.label))];
  return `<div class="card question" style="margin-bottom:16px" role="group" aria-labelledby="ironyQ">
    <h2 id="ironyQ" style="font-size:20px">🎭 ${q}</h2>
    <p class="muted">${signs.length ? 'Похоже на шутку: ' + esc(signs.join(', ')) + '.' : 'Вы отметили, что в тексте есть шутка.'} Ирония по словам не определяется, поэтому решаете вы. Ответ «Нет» или «Не уверен(а)» засчитает маркер.</p>
    <div class="btns">
      <button class="btn btn-ghost" data-irony="yes" type="button">Да, поймёт</button>
      <button class="btn btn-ghost" data-irony="no" type="button">Нет</button>
      <button class="btn btn-ghost" data-irony="unsure" type="button">Не уверен(а)</button>
    </div></div>`;
}
const PRIORITY = { evaluative: 4, generalization: 3, unproven: 2, irony: 1 };
const LIVE = (f) => f.status !== 'dismissed' && f.status !== 'rejected';
function highlight(text, r) {
  const spans = [];
  for (const f of r.findings) {
    if (!LIVE(f)) continue;
    for (const sp of f.spans || []) if (sp.end > sp.start) spans.push({ ...sp, f });
  }
  if (!spans.length) return esc(text);
  const cuts = new Set([0, text.length]);
  for (const s of spans) { cuts.add(Math.max(0, s.start)); cuts.add(Math.min(text.length, s.end)); }
  const pts = [...cuts].sort((a, b) => a - b);
  let html = '';
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const seg = text.slice(a, b);
    const cover = spans.filter((s) => s.start <= a && s.end >= b);
    if (!cover.length) { html += esc(seg); continue; }
    cover.sort((x, y) => (rank(y.f) - rank(x.f)) || (PRIORITY[y.f.marker] - PRIORITY[x.f.marker]));
    const f = cover[0].f, m = mk(f.marker);
    const cls = f.status === 'maybe' ? 'maybe' : f.status === 'pending' ? 'pending' : '';
    const all = [...new Set(cover.map((c) => c.f.id))].join(' ');
    html += `<mark class="mk ${cls}" tabindex="0" role="button" data-ids="${esc(all)}" data-icon="${esc(m.icon)}" style="background:${esc(mColor(m))}" aria-label="${esc(seg)}: ${esc(m.name)}, ${esc(STATUS_TXT[f.status] || '')}">${esc(seg)}</mark>`;
  }
  return html;
}
function rank(f) { return f.status === 'found' || f.status === 'confirmed' ? 3 : f.status === 'pending' ? 2 : 1; }

function markerCard(m, r) {
  const st = r.markers[m.id] || { findings: [] };
  const live = st.findings.filter(LIVE);
  let status = 'none';
  if (st.counted) status = 'found';
  else if (live.some((f) => f.status === 'maybe')) status = 'maybe';
  else if (live.some((f) => f.status === 'pending')) status = 'pending';
  const color = mColor(m);
  const rules = live.map((f) => {
    let extra = '';
    if (f.status === 'maybe') extra = `<div class="maybe-q"><span>${esc(CFG.texts.maybeQuestion)}</span><button class="btn btn-ghost btn-sm" type="button" data-maybe="${esc(f.id)}" data-v="1">Да</button><button class="btn btn-ghost btn-sm" type="button" data-maybe="${esc(f.id)}" data-v="0">Нет</button></div>`;
    if (f.status === 'confirmed') extra = ' <span class="small muted">(вы подтвердили)</span>';
    if (f.source === 'nn') extra = ' <span class="small muted">🤖 найдено нейросетью</span>';
    return `<li>${esc(f.rule)}${f.tip ? `<br><span class="small">💡 ${esc(f.tip)}</span>` : ''}${extra}</li>`;
  }).join('');
  const off = status === 'none';
  return `<article class="mcard ${off ? 'off' : ''} ${status === 'maybe' ? 'maybe' : ''}" style="--mc:${esc(color)}" aria-label="${esc(m.name)}: ${STATUS_TXT[status]}">
    <h3><span aria-hidden="true">${esc(m.icon)}</span> ${esc(m.name)} <span class="status ${status}">${STATUS_TXT[status]}</span></h3>
    <div class="meta">Вес ${m.weight}</div>
    ${off ? '' : `<p style="margin:0">${esc(m.description)}</p>`}
    ${rules ? `<ul class="rules">${rules}</ul>` : ''}
    ${off ? (m.id === 'irony' && !r.ironyAsk ? `<p class="small muted" style="margin:0">Признаков шутки не видно. Если она есть, нажмите «Тут есть шутка».</p>` : '') : `<div class="advice"><b>Как переписать:</b> ${esc(m.advice)}</div>`}
  </article>`;
}
const MK_RU = { generalization: 'обобщение', irony: 'ирония', evaluative: 'оценка', unproven: 'факт' };
function rewriteBlock(r) {
  const anyRisk = r.findings.some((f) => f.status !== 'dismissed' && f.status !== 'rejected');
  if (!anyRisk) return '';
  const rw = rewrite(S.text, CFG, { context: S.context, ironyAnswer: S.ironyAnswer });
  S.rewrite = rw;
  if (!rw.changed && !rw.manual.length) return '';
  const after = rw.changed ? analyze(rw.text, CFG, { context: S.context, ironyAnswer: S.ironyAnswer }) : null;
  const changes = rw.changes.filter((c) => c.from || c.to);
  return `<div class="card rewrite" style="margin-top:16px">
    <h2>✍️ ${esc(CFG.texts.rewriteTitle || 'Безопасная версия')}</h2>
    ${rw.changed ? `<p class="small muted" style="margin-top:0">${esc(CFG.texts.rewriteNote || '')}</p>
    <label class="sr-only" for="rwText">Безопасная версия текста</label>
    <textarea id="rwText" class="rw-text" rows="${Math.min(10, Math.max(3, Math.ceil(rw.text.length / 60)))}">${esc(rw.text)}</textarea>
    <p class="rw-score">Риск: <b>${r.score} %</b> → <b style="color:${esc(after.level.color)}">${after.score} %</b> · ${esc(after.level.name.toLowerCase())}</p>
    ${changes.length ? `<details class="rw-changes"><summary>Что изменено (${changes.length})</summary><ul>${changes.map((c) => `<li>${c.from ? `<span class="from">${c.marker === 'evaluative' && /мат|груб/.test(c.why) ? '***' : esc(c.from)}</span>` : ''}<span class="arrow">→</span>${c.to ? `<span class="to">${esc(c.to)}</span>` : '<span class="muted">убрано</span>'} <span class="small muted">— ${esc(c.why)}</span></li>`).join('')}</ul></details>` : ''}
    <div class="btns"><button class="btn btn-primary" id="rwCheck" type="button">Проверить этот вариант</button><button class="btn btn-ghost" id="rwCopy" type="button">📋 Скопировать</button></div>` : '<p class="muted" style="margin-top:0">Автоматически исправить без потери смысла не получилось.</p>'}
    ${rw.manual.length ? `<div class="rw-manual"><b>Перепишите сами:</b><ul>${rw.manual.map((m) => `<li>${m.fragment ? `«${esc(m.fragment)}» <span class="muted">(${MK_RU[m.marker] || ''})</span> — ` : ''}${esc(m.tip)}</li>`).join('')}</ul></div>` : ''}
  </div>`;
}
function saferBlock(r) {
  const reps = r.replacements || [];
  const control = (CFG.control && S.text.trim() === CFG.control.text) ? `<li><b>Совет:</b> ${esc(CFG.control.advice)}</li>` : '';
  if (!reps.length && !control) return '';
  return `<div class="card safer" style="margin-top:16px"><h2>Как сказать безопаснее</h2><ul>${control}${reps.map((x) => `<li><span class="from">${esc(x.from)}</span><span class="arrow">→</span>${x.to.length ? x.to.map((t) => `<span class="to">${esc(t)}</span>`).join(' <span class="muted">или</span> ') : `<span>${esc(x.note)}</span>`}</li>`).join('')}</ul></div>`;
}
function pauseBlock(r) {
  if (r.level.id !== 'high' || S.pauseDismissed) return '';
  return `<div class="card pause" style="margin-top:16px"><p class="big">${esc(CFG.texts.pauseQuestion)}</p><p>Перечитайте текст глазами человека, который не знает ни вас, ни контекста, и увидит только скриншот.</p>
    <div class="btns" style="justify-content:center"><button class="btn btn-primary" id="rewriteBtn" type="button">Переписать</button><button class="btn btn-ghost" id="pauseOk" type="button">Я подумал(а), оставлю так</button></div></div>`;
}

const CLASS_RU = { insult: 'оскорбление', obscenity: 'мат', threat: 'угроза', dangerous: 'может навредить репутации' };
function updateNNBlock() {
  const el = $('#nnBlock');
  if (!el) return;
  const head = `<h2>🤖 Что видит нейросеть</h2>`;
  if (!nnEnabled()) { el.innerHTML = head + `<p class="muted">Нейросеть отключена в настройках. Проверка работает по правилам.</p>`; return; }
  if (S.nnState === 'unsupported' || S.nnState === 'error') {
    el.innerHTML = head + `<p>Нейросеть сейчас недоступна${S.nnState === 'unsupported' ? ' в этом браузере' : ''}. Проверка по маркерам работает без неё.</p><p class="small muted">Обычно помогает свежая версия браузера или более быстрый интернет.</p>`;
    return;
  }
  const nn = S.nn;
  if (!nn) {
    const pct = Math.round(S.nnProgress * 100);
    const loading = S.nnState === 'loading';
    el.innerHTML = head + (loading
      ? `<p>Загружаю нейросеть, это один раз (около 12 МБ модели и движок)…</p><div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Загрузка нейросети"><span style="width:${pct}%"></span></div><p class="small muted">${pct ? pct + ' %' : 'Подготовка…'} ${S.nnSlow ? 'Интернет медленный: результат по маркерам уже выше, нейросеть догрузится позже.' : ''}</p>`
      : `<p>${S.nnBusy ? 'Анализирую текст…' : 'Нейросеть готова.'}</p>`);
    return;
  }
  const tox = Math.round(nn.toxicity * 100);
  const cls = ['insult', 'obscenity', 'threat', 'dangerous'].sort((a, b) => nn[b] - nn[a]);
  const top = cls[0];
  const r = S.result;
  const thr = Number(CFG.nn.lowNoteBelow ?? 0.5);
  const showNote = r && r.score > 0 && nn.toxicity < thr;
  el.innerHTML = head + `
    <div class="nn-pct">${tox}&nbsp;%</div>
    <p class="small muted" style="margin:0">вероятность, что текст прочитают как грубый</p>
    <p style="margin:8px 0 0">Самый вероятный класс: <b>${nn[top] >= 0.5 ? esc(CLASS_RU[top]) : 'грубости не видно'}</b></p>
    <div class="nn-bars">${cls.map((c) => `<div class="nn-bar"><span>${esc(CLASS_RU[c])}</span><span class="b"><span style="width:${Math.round(nn[c] * 100)}%"></span></span><span>${Math.round(nn[c] * 100)}%</span></div>`).join('')}</div>
    ${showNote ? `<div class="note">${esc(CFG.texts.nnLowNote)}</div>` : ''}
    <p class="small muted" style="margin:10px 0 0">Процент — вероятность по модели rubert-tiny-toxicity, а не «степень вины». Модель работает у вас в браузере.</p>`;
}

/* ---------------- Подсказки ---------------- */
let tipFor = null;
function showTip(markEl) {
  const ids = (markEl.dataset.ids || '').split(' ');
  const fs = S.result.findings.filter((f) => ids.includes(f.id));
  if (!fs.length) return;
  const html = fs.map((f) => {
    const m = mk(f.marker);
    return `<div><b>${esc(m.icon)} ${esc(m.name)}</b> · ${STATUS_TXT[f.status] || ''}<br>${esc(m.description)}<span class="rule">Сработало правило: ${esc(f.rule)}</span>${f.tip ? `<span class="rule">💡 ${esc(f.tip)}</span>` : ''}</div>`;
  }).join('<hr style="border:none;border-top:1px solid var(--border);margin:8px 0">');
  const layer = $('#tipLayer');
  layer.innerHTML = `<div class="tip" role="tooltip" id="tip">${html}</div>`;
  const tip = $('#tip');
  const rc = markEl.getBoundingClientRect();
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let left = rc.left + window.scrollX + rc.width / 2 - tw / 2;
  left = Math.max(12 + window.scrollX, Math.min(left, window.scrollX + document.documentElement.clientWidth - tw - 12));
  let top = rc.bottom + window.scrollY + 8;
  if (rc.bottom + th + 16 > window.innerHeight && rc.top > th + 16) top = rc.top + window.scrollY - th - 8;
  tip.style.left = left + 'px'; tip.style.top = top + 'px';
  markEl.setAttribute('aria-describedby', 'tip');
  tipFor = markEl;
}
function hideTip() { $('#tipLayer') && ($('#tipLayer').innerHTML = ''); tipFor?.removeAttribute('aria-describedby'); tipFor = null; }

function bindResult() {
  const box = $('#result');
  for (const b of $$('[data-irony]', box)) b.addEventListener('click', () => {
    S.ironyAnswer = b.dataset.irony || null;
    recompute(); renderResult(); saveHistory();
    if (!S.ironyAnswer) $('[data-irony="yes"]', box)?.focus();
  });
  for (const b of $$('[data-maybe]', box)) b.addEventListener('click', () => {
    S.maybeAnswers[b.dataset.maybe] = b.dataset.v === '1';
    recompute(); renderResult(); saveHistory();
  });
  for (const m of $$('mark.mk', box)) {
    m.addEventListener('mouseenter', () => showTip(m));
    m.addEventListener('mouseleave', hideTip);
    m.addEventListener('focus', () => showTip(m));
    m.addEventListener('blur', hideTip);
    m.addEventListener('click', (e) => { e.stopPropagation(); tipFor === m ? hideTip() : showTip(m); });
    m.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showTip(m); } });
  }
  $('#shareBtn')?.addEventListener('click', () => copyText(shareReport(S.result, CFG, S.shareWithText ? S.text : '')));
  $('#shareText')?.addEventListener('change', (e) => { S.shareWithText = e.target.checked; });
  $('#rwCheck')?.addEventListener('click', () => { $('#postText').value = $('#rwText').value; updateCount(); runCheck(); });
  $('#rwCopy')?.addEventListener('click', () => copyText($('#rwText').value, 'Текст скопирован'));
  $('#rewriteBtn')?.addEventListener('click', () => { const el = $('#rwText') || $('.rewrite'); if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.focus?.(); } });
  $('#pauseOk')?.addEventListener('click', () => { S.pauseDismissed = true; renderResult(); });
}
document.addEventListener('click', (e) => { if (tipFor && !e.target.closest('mark.mk') && !e.target.closest('.tip')) hideTip(); });
window.addEventListener('resize', hideTip);

/* ---------------- История ---------------- */
const HKEY = 'opasen-history';
function saveHistory() {
  const r = S.result;
  if (!r) return;
  let h = store.get(HKEY, []);
  if (!Array.isArray(h)) h = [];
  h = h.filter((x) => x.t !== S.text);
  h.unshift({ t: S.text.slice(0, 1000), c: S.context.slice(0, 500), s: r.score, lv: r.level.id, m: MARKER_IDS.filter((id) => r.markers[id]?.counted).map((id) => mk(id).short), d: Date.now() });
  store.set(HKEY, h.slice(0, 20));
  renderHistory();
}
function renderHistory() {
  const h = store.get(HKEY, []);
  const el = $('#historyList');
  if (!Array.isArray(h) || !h.length) { el.innerHTML = '<p class="muted small" style="margin:10px 0 0">Пока пусто.</p>'; return; }
  const color = (lv) => (CFG.levels.find((l) => l.id === lv) || {}).color || '#ccc';
  el.innerHTML = `<ul>${h.map((x, i) => `<li><span class="dot" style="background:${esc(color(x.lv))}" aria-hidden="true"></span><span class="h-text" title="${esc(x.t)}">${esc(x.t)}</span><b>${x.s} %</b><button class="btn btn-ghost btn-sm" data-hist="${i}" type="button" aria-label="Открыть проверку: ${esc(x.t.slice(0, 40))}">Открыть</button></li>`).join('')}</ul>
    <div class="btns"><button class="btn btn-ghost btn-sm" id="histClear" type="button">Очистить историю</button></div>`;
  for (const b of $$('[data-hist]', el)) b.addEventListener('click', () => {
    const x = h[+b.dataset.hist];
    $('#postText').value = x.t; $('#ctxText').value = x.c || ''; if (x.c) $('#ctxBox').open = true;
    updateCount(); runCheck();
  });
  $('#histClear').addEventListener('click', () => { store.del(HKEY); renderHistory(); toast('История очищена'); });
}

/* ---------------- Утилиты ---------------- */
async function copyText(t, msg = 'Итог скопирован') {
  try { await navigator.clipboard.writeText(t); toast(msg); return; } catch { /* fallback */ }
  const ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); toast(msg); } catch { toast('Не удалось скопировать'); }
  ta.remove();
}
let toastT;
function toast(msg) {
  let el = $('.toast');
  if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 2200);
}
function updateCount() { $('#postCount').textContent = `${$('#postText').value.length} / 5000`; }

/* ---------------- Извинения ---------------- */
function renderStrategies(current) {
  $('#strategies').innerHTML = (CFG.apology.strategies || []).map((s) => `<article class="strategy ${s.verdict === 'good' ? 'good' : ''} ${s.id === current ? 'current' : ''}">
    <h3>${s.verdict === 'good' ? '✅' : '⛔'} ${esc(s.title)}</h3><p class="res">${esc(s.result)}</p><p>${esc(s.text)}</p><p class="small muted" style="margin:0">Кейсы: ${esc(s.example)}</p>
    ${s.id === current ? '<p class="small" style="margin:8px 0 0"><b>← ваш черновик ближе всего к этой стратегии</b></p>' : ''}</article>`).join('');
}
function runApology() {
  const text = $('#apologyText').value.trim();
  if (!text) { $('#apologyText').focus(); toast('Вставьте черновик извинения'); return; }
  const r = checkApology(text, CFG);
  const issues = r.issues.map((i) => `<li class="bad">${esc(i.label)} <span class="muted small">— «${esc(text.slice(i.span.start, i.span.end))}»</span></li>`).join('');
  const goods = r.good.map((g) => `<li class="good">${esc(g.label)} <span class="muted small">— «${esc(text.slice(g.span.start, g.span.end))}»</span></li>`).join('');
  const missing = [];
  if (!r.direct) missing.push('<li class="bad">Нет прямого «прошу прощения» без оговорок</li>');
  if (!r.action) missing.push('<li class="bad">Нет конкретного действия («мы сделали…», «с сегодняшнего дня…»)</li>');
  $('#apologyResult').innerHTML = `<div class="card"><div class="verdict ${r.tone}">${esc(r.verdict)}</div>
    <ul class="checklist">${issues}${goods}${missing.join('')}</ul>
    <p class="small muted" style="margin:12px 0 0">Что сработало в кейсах: прямое извинение без «если» и «но» плюс действие, которое можно проверить.</p></div>`;
  renderStrategies(r.strategy);
}

/* ---------------- Кейсы ---------------- */
let caseFilter = 'all';
// источник кейса: «Название | https://…»
function srcLink(x) {
  const [t, u] = typeof x === 'string' ? (x.includes('|') ? x.split('|').map((v) => v.trim()) : [x.trim(), x.trim()]) : [x.title, x.url];
  if (!/^https?:\/\//i.test(u || '')) return '';
  return `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(t || u)}</a>`;
}
function renderCases() {
  if (!CFG) return;
  const f = $('#caseFilters');
  f.innerHTML = [`<button class="btn btn-ghost btn-sm" type="button" data-f="all" aria-pressed="${caseFilter === 'all'}">Все</button>`]
    .concat(CFG.markers.map((m) => `<button class="btn btn-ghost btn-sm" type="button" data-f="${m.id}" aria-pressed="${caseFilter === m.id}">${esc(m.icon)} ${esc(m.short)}</button>`)).join('');
  for (const b of $$('[data-f]', f)) b.addEventListener('click', () => { caseFilter = b.dataset.f; renderCases(); });
  const strat = Object.fromEntries((CFG.apology.strategies || []).map((s) => [s.id, s.title]));
  const list = CFG.cases.filter((c) => caseFilter === 'all' || c.markers.includes(caseFilter));
  $('#caseList').innerHTML = list.map((c) => `<article class="card case">
    <div class="year">${esc(c.year)}</div><h3>${esc(c.who)}</h3>
    ${c.what ? `<p class="what">${esc(c.what)}</p>` : ''}
    ${c.phrase ? `<blockquote>«${esc(c.phrase)}»${c.paraphrase ? '<br><span class="small muted">пересказ, не дословная цитата</span>' : ''}</blockquote>` : ''}
    <div class="chips">${c.markers.map((id) => { const m = mk(id); return `<span class="chip" style="--mc:${esc(mColor(m))}">${esc(m.icon)} ${esc(m.short)}</span>`; }).join('') || '<span class="small muted">кейс про ответ, а не про фразу</span>'}</div>
    <dl><dt>Как отвечали</dt><dd>${esc(c.response)}${c.strategy && strat[c.strategy] ? ` <span class="muted">(${esc(strat[c.strategy])})</span>` : ''}</dd><dt>Чем кончилось</dt><dd>${esc(c.outcome)}</dd></dl>
    ${(c.sources || []).length ? `<p class="small sources">Источники: ${c.sources.map(srcLink).filter(Boolean).join(', ')}</p>` : ''}
    ${c.phrase ? `<button class="btn btn-ghost btn-sm" type="button" data-case="${esc(c.id)}">Проверить эту фразу</button>` : ''}</article>`).join('') || '<p class="muted">Кейсов с этим маркером нет.</p>';
  for (const b of $$('[data-case]')) b.addEventListener('click', () => {
    const c = CFG.cases.find((x) => x.id === b.dataset.case);
    $('#postText').value = c.phrase; $('#ctxText').value = c.context || ''; $('#ctxBox').open = !!c.context;
    updateCount(); go('check'); runCheck();
  });
}

/* ---------------- Тренажёр ---------------- */
const Q = { i: 0, score: 0, checked: false };
function renderQuiz() {
  const box = $('#quizBox');
  const qs = CFG.quiz || [];
  if (Q.i >= qs.length) {
    box.innerHTML = `<h2>Готово!</h2><p style="font-size:20px">Правильно: <b>${Q.score} из ${qs.length}</b></p><p class="muted">${Q.score >= qs.length - 1 ? 'Отлично: вы видите маркеры как исследователь.' : Q.score >= qs.length / 2 ? 'Хороший результат. Обратите внимание на фразы, где ошиблись.' : 'Маркеры легко пропустить. Загляните в раздел «Кейсы».'}</p><div class="btns"><button class="btn btn-primary" id="quizAgain" type="button">Пройти ещё раз</button></div>`;
    $('#quizAgain').addEventListener('click', () => { Q.i = 0; Q.score = 0; Q.checked = false; renderQuiz(); });
    return;
  }
  const q = qs[Q.i];
  box.innerHTML = `<p class="quiz-progress">Фраза ${Q.i + 1} из ${qs.length} · правильно: ${Q.score}</p>
    <blockquote style="font-size:20px;margin:6px 0 10px;font-weight:700">«${esc(q.text)}»</blockquote>
    <fieldset style="border:none;padding:0;margin:0"><legend class="small muted">Какие маркеры здесь есть?</legend>
    <div class="quiz-opts">${CFG.markers.map((m) => `<label class="quiz-opt" data-m="${m.id}"><input type="checkbox" value="${m.id}"> <span aria-hidden="true">${esc(m.icon)}</span> ${esc(m.name)}</label>`).join('')}</div></fieldset>
    <div id="quizFeedback" aria-live="polite"></div>
    <div class="btns"><button class="btn btn-primary" id="quizCheck" type="button">Проверить</button></div>`;
  $('#quizCheck').addEventListener('click', () => {
    if (!Q.checked) {
      const sel = $$('input:checked', box).map((x) => x.value);
      const right = new Set(q.markers);
      const ok = sel.length === right.size && sel.every((x) => right.has(x));
      if (ok) Q.score++;
      for (const l of $$('.quiz-opt', box)) {
        const id = l.dataset.m, picked = sel.includes(id);
        if (right.has(id)) l.classList.add('right'); else if (picked) l.classList.add('wrong');
        l.querySelector('input').disabled = true;
      }
      $('#quizFeedback').innerHTML = `<div class="verdict ${ok ? 'good' : 'bad'}" style="font-size:16px">${ok ? '✓ Верно!' : '✕ Не совсем.'} ${right.size ? 'Правильно: ' + q.markers.map((id) => mk(id).short).join(', ') + '.' : 'Маркеров нет.'}</div><p style="margin-top:10px">${esc(q.explain)}</p>`;
      Q.checked = true;
      $('#quizCheck').textContent = Q.i + 1 < qs.length ? 'Дальше' : 'Итог';
      $('#quizCheck').focus();
    } else { Q.i++; Q.checked = false; renderQuiz(); }
  });
}

/* ---------------- О проекте ---------------- */
function renderAbout() {
  const t = CFG.texts;
  $('#aboutBox').innerHTML = (t.about || []).map((p) => `<p>${esc(p)}</p>`).join('') + `
    <h2 style="margin-top:18px">Маркеры и веса</h2>
    <div style="overflow-x:auto"><table class="weights"><thead><tr><th>Маркер</th><th>Вес</th></tr></thead><tbody>
    ${CFG.markers.map((m) => `<tr><td>${esc(m.icon)} ${esc(m.name)}</td><td><b>${m.weight}</b></td></tr>`).join('')}</tbody></table></div>
    <p>Уровни: ${CFG.levels.map((l) => `${esc(l.name.toLowerCase())} — от ${l.min} %`).join(', ')}.</p>
    <p><a href="${esc(t.repoUrl)}">Исходный код и методика на GitHub</a></p>`;
}

/* ---------------- Старт ---------------- */
async function init() {
  initTheme();
  $('#postText').addEventListener('keydown', (e) => { if (!CFG && (e.ctrlKey || e.metaKey) && e.key === 'Enter') S.pendingCheck = true; });
  try { CFG = await loadConfig(); } catch (e) {
    $('#result').innerHTML = `<div class="card"><p>Не удалось загрузить настройки анализатора. Проверьте интернет и обновите страницу (Ctrl+Shift+R).</p></div>`;
    window.__opasenReady = true;
    return;
  }
  for (const el of $$('[data-text]')) { const v = CFG.texts[el.dataset.text]; if (typeof v === 'string') el.textContent = v; }
  $('#repoLink').href = CFG.texts.repoUrl;
  window.addEventListener('hashchange', route);
  route();
  const ta = $('#postText');
  ta.addEventListener('input', () => { updateCount(); });
  ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCheck(); } });
  $('#ctxText').addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runCheck(); } });
  $('#checkBtn').addEventListener('click', () => runCheck());
  $('#exampleBtn').addEventListener('click', () => {
    ta.value = CFG.control.text; $('#ctxText').value = CFG.control.context || ''; $('#ctxBox').open = true; updateCount(); runCheck();
  });
  $('#jokeBtn').addEventListener('click', (e) => {
    S.manualIrony = !S.manualIrony; e.currentTarget.setAttribute('aria-pressed', String(S.manualIrony));
    if (S.text && $('#postText').value.trim() === S.text) { recompute(); renderResult(); }
  });
  $('#apologyBtn').addEventListener('click', runApology);
  $('#apologyText').addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); runApology(); } });
  $('#apologyExample').addEventListener('click', () => { $('#apologyText').value = 'Простите, если кого-то обидел. Но это была просто шутка, у каждого своё мнение.'; runApology(); });
  $('#apologyExample2').addEventListener('click', () => { $('#apologyText').value = 'Прошу прощения: моя шутка была оскорбительной, и я был неправ. Мы уже связались с покупательницей, а с сегодняшнего дня все ответы в соцсетях проверяет второй человек.'; runApology(); });
  renderStrategies(null);
  renderCases();
  renderQuiz();
  renderAbout();
  renderHistory();
  updateCount();
  const cb = $('#checkBtn'); cb.disabled = false; cb.textContent = 'Проверить';
  window.__opasenReady = true;
  // если человек ввёл текст и нажал Ctrl+Enter до загрузки — проверяем сразу
  if (S.pendingCheck) runCheck();
}
init();
