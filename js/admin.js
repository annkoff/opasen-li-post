// Админ-панель: черновик в localStorage, публикация коммитом через GitHub API.
import { analyze, MARKER_IDS } from './analyzer.js?v=202612151136';
import { evaluate, meetsTargets, fixedChecks } from './metrics.js?v=202612151136';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (x) => JSON.parse(JSON.stringify(x));
const ls = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
};
const ss = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } },
  del(k) { try { sessionStorage.removeItem(k); } catch { /* ignore */ } }
};

const CFG_PATH = 'data/config.json';
const TS_PATH = 'data/testset.json';
const A = { token: null, repo: null, base: null, baseSha: null, baseTs: null, baseTsSha: null, draft: null, ts: null, tab: 'markers', dict: 'groups', filter: '' };

/* ---------------- GitHub API ---------------- */
async function gh(path, opts = {}) {
  const res = await fetch('https://api.github.com' + path, {
    ...opts,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(A.token ? { Authorization: 'Bearer ' + A.token } : {}), ...(opts.headers || {}) }
  });
  if (!res.ok) {
    let msg = res.status + '';
    try { msg += ': ' + (await res.json()).message; } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.status === 204 ? null : res.json();
}
const b64decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
function b64encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function getFile(path, ref) {
  const j = await gh(`/repos/${A.repo}/contents/${path}${ref ? '?ref=' + encodeURIComponent(ref) : ''}`);
  let text;
  if (j.content) text = b64decode(j.content);
  else text = await (await fetch(j.download_url, { cache: 'no-store' })).text(); // файлы > 1 МБ
  return { json: JSON.parse(text), sha: j.sha };
}
async function putFile(path, obj, sha, message) {
  return gh(`/repos/${A.repo}/contents/${path}`, { method: 'PUT', body: JSON.stringify({ message, content: b64encode(JSON.stringify(obj, null, 1) + '\n'), sha }) });
}

/* ---------------- Вход ---------------- */
async function guessRepo() {
  try {
    const c = await (await fetch('../data/config.json', { cache: 'no-cache' })).json();
    const m = /github\.com\/([^/]+\/[^/#?]+)/.exec(c.texts?.repoUrl || '');
    if (m) return m[1];
  } catch { /* ignore */ }
  const host = location.hostname.endsWith('github.io') ? location.hostname.split('.')[0] : '';
  return host ? `${host}/${location.pathname.split('/')[1]}` : '';
}
async function login(offline) {
  const msg = $('#loginMsg');
  A.repo = $('#repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
  A.token = offline ? null : $('#token').value.trim() || ss.get('opasen-token');
  try {
    if (!offline) {
      if (!A.token) { msg.textContent = 'Вставьте токен.'; return; }
      msg.textContent = 'Проверяю доступ…';
      const repo = await gh(`/repos/${A.repo}`);
      if (repo.permissions && !repo.permissions.push) throw new Error('у токена нет права записи (Contents: Read and write)');
      const c = await getFile(CFG_PATH);
      A.base = c.json; A.baseSha = c.sha;
      try { const t = await getFile(TS_PATH); A.baseTs = t.json; A.baseTsSha = t.sha; } catch { A.baseTs = []; }
      ss.set('opasen-token', A.token); ss.set('opasen-repo', A.repo);
    } else {
      A.base = await (await fetch('../data/config.json', { cache: 'no-cache' })).json();
      A.baseTs = await (await fetch('../data/testset.json', { cache: 'no-cache' })).json();
    }
  } catch (e) {
    msg.textContent = 'Не получилось: ' + e.message + '. Проверьте имя репозитория и права токена.';
    A.token = null;
    return;
  }
  A.draft = ls.get('opasen-admin-draft') || clone(A.base);
  A.ts = ls.get('opasen-admin-testset') || clone(A.baseTs);
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#token').value = '';
  renderTabs();
  render();
}
function logout() { ss.del('opasen-token'); A.token = null; location.reload(); }

/* ---------------- Черновик ---------------- */
let saveT;
function touch() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    ls.set('opasen-admin-draft', A.draft);
    ls.set('opasen-admin-testset', A.ts);
    status();
  }, 250);
}
const changed = () => JSON.stringify(A.draft) !== JSON.stringify(A.base) || JSON.stringify(A.ts) !== JSON.stringify(A.baseTs);
function status() {
  $('#statusLine').innerHTML = `${A.token ? `Репозиторий <b>${esc(A.repo)}</b>` : '<b>Без входа</b>: публикация недоступна, черновик и тесты работают'} · ${changed() ? '<span class="badge-bad">есть неопубликованные изменения</span>' : '<span class="badge-ok">черновик совпадает с сайтом</span>'}`;
  $('#publishBtn').disabled = !A.token;
}
// путь вида "markers.0.weight"
function getP(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
function setP(obj, path, val) { const ks = path.split('.'); const last = ks.pop(); const o = ks.reduce((x, k) => (x[k] ??= {}), obj); o[last] = val; }

/* ---------------- Проверка JSON ---------------- */
function validate(cfg) {
  const errs = [];
  if (!Array.isArray(cfg.markers) || !cfg.markers.length) errs.push('нет маркеров');
  for (const m of cfg.markers || []) {
    if (!m.name) errs.push(`у маркера ${m.id} нет названия`);
    if (!m.color || !/^#[0-9a-f]{3,8}$/i.test(m.color)) errs.push(`у маркера «${m.name || m.id}» нет цвета или он не в формате #RRGGBB`);
    const w = Number(m.weight);
    if (!(w >= 0 && w <= 100)) errs.push(`вес маркера «${m.name}» должен быть от 0 до 100`);
    for (const r of m.rx || []) { try { new RegExp(r, 'u'); } catch { errs.push(`ошибка в регулярке маркера «${m.name}»: ${r}`); } }
  }
  const mins = (cfg.levels || []).map((l) => Number(l.min));
  if (!mins.length || mins[0] !== 0) errs.push('первый уровень должен начинаться с 0');
  for (let i = 1; i < mins.length; i++) if (!(mins[i] > mins[i - 1])) errs.push('пороги уровней должны идти по возрастанию');
  if (mins.some((x) => x > 100)) errs.push('порог уровня больше 100');
  const thr = Number(cfg.nn?.threshold);
  if (!(thr >= 0 && thr <= 1)) errs.push('порог нейросети должен быть от 0 до 1');
  const d = cfg.dict || {};
  for (const key of ['attribution', 'obscene', 'obsceneMasks', 'irony', 'unproven']) for (const e of d[key] || []) if (e.re) { try { new RegExp(e.re, 'u'); } catch { errs.push(`ошибка в регулярке (${key}): ${e.re}`); } }
  for (const key of ['words', 'phrases', 'quantifiers', 'ironyDrop']) for (const e of cfg.rewrite?.[key] || []) { try { new RegExp(e.re, 'u'); if (e.prev) new RegExp(e.prev, 'u'); } catch { errs.push(`ошибка в регулярке исправлений (${key}): ${e.re}`); } }
  for (const key of ['bad', 'good']) for (const e of cfg.apology?.[key] || []) { try { new RegExp(e.re, 'u'); } catch { errs.push(`ошибка в регулярке извинений: ${e.re}`); } }
  return errs;
}

/* ---------------- Публикация ---------------- */
async function publish() {
  const errs = validate(A.draft);
  if (errs.length) { alert('Нельзя опубликовать:\n• ' + errs.join('\n• ')); return; }
  const ev = evaluate(A.ts, A.draft);
  const targets = A.draft.targets || { precision: 0.85, recall: 0.8, falseAlarm: 0.1 };
  if (!meetsTargets(ev, targets) && !confirm(`Внимание: точность упала ниже цели (точность ≥ ${targets.precision}, полнота ≥ ${targets.recall}, ложные тревоги ≤ ${targets.falseAlarm * 100} %). Сейчас: точность ${pc(ev.overall.precision)}, полнота ${pc(ev.overall.recall)}, ложные тревоги ${pc(ev.falseAlarm)}.\n\nВсё равно опубликовать?`)) return;
  const fails = fixedChecks(A.draft).filter((c) => !c.ok);
  if (fails.length && !confirm('Не проходят обязательные проверки:\n• ' + fails.map((f) => f.name).join('\n• ') + '\n\nВсё равно опубликовать?')) return;
  const note = prompt('Коротко: что изменили? (пойдёт в сообщение коммита)', 'обновлены настройки анализатора');
  if (note === null) return;
  const btn = $('#publishBtn');
  btn.disabled = true; btn.textContent = 'Публикую…';
  try {
    const cur = await getFile(CFG_PATH);
    if (cur.sha !== A.baseSha && !confirm('Файл настроек изменился в репозитории после того, как вы открыли админку. Перезаписать его вашим черновиком?')) throw new Error('отменено');
    if (JSON.stringify(A.draft) !== JSON.stringify(cur.json)) {
      const r = await putFile(CFG_PATH, A.draft, cur.sha, `Админка: ${note}`);
      A.baseSha = r.content.sha;
    }
    if (JSON.stringify(A.ts) !== JSON.stringify(A.baseTs)) {
      let sha = A.baseTsSha;
      try { sha = (await getFile(TS_PATH)).sha; } catch { /* новый файл */ }
      const r = await putFile(TS_PATH, A.ts, sha, `Админка: проверочный набор — ${note}`);
      A.baseTsSha = r.content.sha;
    }
    A.base = clone(A.draft); A.baseTs = clone(A.ts);
    ls.del('opasen-admin-draft'); ls.del('opasen-admin-testset');
    status();
    alert('Сохранено. Сайт обновится через 1–2 минуты.');
  } catch (e) {
    if (e.message !== 'отменено') alert('Ошибка публикации: ' + e.message);
  } finally {
    btn.disabled = !A.token; btn.textContent = 'Опубликовать';
  }
}
const pc = (x) => (x * 100).toFixed(1) + ' %';

/* ---------------- Вкладки ---------------- */
const TABS = [
  ['markers', 'Маркеры'], ['dicts', 'Словари'], ['levels', 'Уровни риска'], ['nn', 'Нейросеть'], ['replacements', 'Замены'], ['rewrite', 'Исправления'], ['apology', 'Извинения'],
  ['cases', 'Кейсы'], ['quiz', 'Тренажёр'], ['texts', 'Тексты'], ['testset', 'Исключения и набор'], ['accuracy', 'Точность'], ['sandbox', 'Тестовая зона'], ['history', 'История версий']
];
function renderTabs() {
  $('#tabs').innerHTML = TABS.map(([id, t]) => `<button role="tab" type="button" data-tab="${id}" aria-selected="${A.tab === id}">${t}</button>`).join('');
  for (const b of $$('#tabs button')) b.addEventListener('click', () => { A.tab = b.dataset.tab; A.filter = ''; renderTabs(); render(); });
}
function render() {
  status();
  const p = $('#panel');
  const fn = { markers: tMarkers, dicts: tDicts, levels: tLevels, nn: tNN, replacements: tReplacements, rewrite: tRewrite, apology: tApology, cases: tCases, quiz: tQuiz, texts: tTexts, testset: tTestset, accuracy: tAccuracy, sandbox: tSandbox, history: tHistory }[A.tab];
  p.innerHTML = '';
  fn(p);
}

/* Поля, привязанные к пути в черновике */
function field(label, path, type = 'text', opts = {}) {
  const v = getP(A.draft, path);
  const id = 'f-' + path.replace(/\W/g, '_');
  let input;
  if (type === 'textarea') input = `<textarea id="${id}" data-path="${esc(path)}" data-type="${type}" rows="${opts.rows || 3}">${esc(opts.lines ? (v || []).join(opts.sep || '\n') : v)}</textarea>`;
  else if (type === 'checkbox') input = `<label><input type="checkbox" id="${id}" data-path="${esc(path)}" data-type="checkbox" ${v ? 'checked' : ''}> ${esc(opts.hint || '')}</label>`;
  else if (type === 'color') input = `<div style="display:flex;gap:8px"><input type="color" value="${esc(v || '#ffffff')}" data-path="${esc(path)}" data-type="text" style="width:56px;height:44px;padding:2px"><input type="text" id="${id}" value="${esc(v)}" data-path="${esc(path)}" data-type="text"></div>`;
  else input = `<input type="${type === 'number' ? 'number' : 'text'}" id="${id}" ${opts.step ? `step="${opts.step}"` : ''} value="${esc(v)}" data-path="${esc(path)}" data-type="${type}" ${opts.lines ? 'data-lines="1"' : ''}>`;
  return `<div class="row"><label for="${id}">${esc(label)}</label><div>${input}${opts.help ? `<div class="mini">${esc(opts.help)}</div>` : ''}</div></div>`;
}
function bindFields(root, onChange) {
  for (const el of $$('[data-path]', root)) {
    el.addEventListener(el.type === 'checkbox' || el.type === 'color' ? 'change' : 'input', () => {
      let v;
      if (el.dataset.type === 'checkbox') v = el.checked;
      else if (el.dataset.type === 'number') v = el.value === '' ? '' : Number(el.value);
      else if (el.dataset.type === 'textarea' && el.dataset.lines !== undefined) v = el.value.split('\n').map((x) => x.trim()).filter(Boolean);
      else v = el.value;
      setP(A.draft, el.dataset.path, v);
      // синхронизируем пары color/text
      for (const twin of $$(`[data-path="${CSS.escape(el.dataset.path)}"]`, root)) if (twin !== el && twin.dataset.type !== 'checkbox') twin.value = v;
      touch();
      onChange?.();
    });
  }
}

/* Универсальный редактор списка объектов */
function listEditor(root, { title, help, get, set, columns, bulk, move, newItem, filterable = true }) {
  const host = document.createElement('div');
  root.appendChild(host);
  const draw = () => {
    const arr = get() || [];
    const q = A.filter.toLowerCase();
    const idx = arr.map((x, i) => i).filter((i) => !q || JSON.stringify(arr[i]).toLowerCase().includes(q));
    const shown = idx.slice(0, 150);
    host.innerHTML = `${title ? `<h3>${esc(title)} <span class="mini">(${arr.length})</span></h3>` : ''}${help ? `<p class="mini">${help}</p>` : ''}
      ${filterable ? `<input type="text" class="flt" placeholder="Поиск по списку…" value="${esc(A.filter)}" style="margin-bottom:8px" aria-label="Поиск по списку">` : ''}
      <div class="ed-wrap"><table class="ed"><thead><tr>${columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}<th></th></tr></thead><tbody>
      ${shown.map((i) => `<tr data-i="${i}">${columns.map((c) => `<td>${cell(c, arr[i], i)}</td>`).join('')}<td style="white-space:nowrap">${move ? `<button class="btn btn-ghost btn-sm" data-up="${i}" type="button" aria-label="Выше">↑</button><button class="btn btn-ghost btn-sm" data-down="${i}" type="button" aria-label="Ниже">↓</button>` : ''}<button class="btn btn-ghost btn-sm" data-del="${i}" type="button" aria-label="Удалить">✕</button></td></tr>`).join('')}
      </tbody></table></div>
      ${idx.length > shown.length ? `<p class="mini">Показаны первые ${shown.length} из ${idx.length}. Уточните поиск.</p>` : ''}
      <div class="btns"><button class="btn btn-ghost btn-sm add" type="button">+ Добавить</button></div>
      ${bulk ? `<details style="margin-top:10px"><summary class="small"><b>Массово вставить списком</b></summary><p class="mini">${esc(bulk.help)}</p><textarea class="bulk" rows="5"></textarea><div class="btns"><button class="btn btn-ghost btn-sm bulk-add" type="button">Добавить строки</button></div></details>` : ''}`;
    $('.flt', host)?.addEventListener('input', (e) => { A.filter = e.target.value; const pos = e.target.selectionStart; draw(); const f = $('.flt', host); f.focus(); f.setSelectionRange(pos, pos); });
    for (const el of $$('[data-k]', host)) {
      el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', () => {
        const i = +el.closest('tr').dataset.i;
        const col = columns.find((c) => c.key === el.dataset.k);
        const arr2 = get();
        let v = el.value;
        if (col.type === 'checkbox') v = el.checked;
        if (col.type === 'number') v = Number(v);
        if (col.type === 'list') v = el.value.split(col.sep || '\n').map((x) => x.trim()).filter(Boolean);
        if (col.type === 'markers') v = $$(`[data-k="${col.key}"]`, el.closest('td')).filter((x) => x.checked).map((x) => x.value);
        if (typeof arr2[i] === 'string') arr2[i] = v; else if (v === '' || v === false) delete arr2[i][col.key]; else arr2[i][col.key] = v;
        set(arr2); touch();
      });
    }
    for (const b of $$('[data-del]', host)) b.addEventListener('click', () => { const a = get(); a.splice(+b.dataset.del, 1); set(a); touch(); draw(); });
    for (const b of $$('[data-up]', host)) b.addEventListener('click', () => { const a = get(), i = +b.dataset.up; if (i > 0) [a[i - 1], a[i]] = [a[i], a[i - 1]]; set(a); touch(); draw(); });
    for (const b of $$('[data-down]', host)) b.addEventListener('click', () => { const a = get(), i = +b.dataset.down; if (i < a.length - 1) [a[i + 1], a[i]] = [a[i], a[i + 1]]; set(a); touch(); draw(); });
    $('.add', host).addEventListener('click', () => { const a = get() || []; a.unshift(newItem()); set(a); A.filter = ''; touch(); draw(); $('tbody input, tbody textarea', host)?.focus(); });
    $('.bulk-add', host)?.addEventListener('click', () => {
      const lines = $('.bulk', host).value.split('\n').map((x) => x.trim()).filter(Boolean);
      const a = get() || [];
      for (const l of lines) a.unshift(bulk.parse(l));
      set(a); touch(); draw();
    });
  };
  draw();
}
function cell(c, item, i) {
  const v = typeof item === 'string' ? item : item?.[c.key];
  if (c.type === 'checkbox') return `<input type="checkbox" data-k="${c.key}" ${v ? 'checked' : ''} aria-label="${esc(c.label)}">`;
  if (c.type === 'select') return `<select data-k="${c.key}" aria-label="${esc(c.label)}">${c.options.map((o) => `<option value="${esc(o[0])}" ${String(v ?? '') === String(o[0]) ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`;
  if (c.type === 'textarea') return `<textarea data-k="${c.key}" aria-label="${esc(c.label)}">${esc(v)}</textarea>`;
  if (c.type === 'list') return `<textarea data-k="${c.key}" aria-label="${esc(c.label)}">${esc((v || []).join(c.sep || '\n'))}</textarea>`;
  if (c.type === 'markers') return `<div style="display:grid;gap:2px">${A.draft.markers.map((m) => `<label class="mini"><input type="checkbox" data-k="${c.key}" value="${m.id}" ${(v || []).includes(m.id) ? 'checked' : ''}> ${esc(m.short)}</label>`).join('')}</div>`;
  return `<input type="${c.type === 'number' ? 'number' : 'text'}" data-k="${c.key}" value="${esc(v)}" aria-label="${esc(c.label)}" ${c.width ? `style="min-width:${c.width}px"` : ''}>`;
}
const dictRef = (key) => ({ get: () => A.draft.dict[key], set: (v) => { A.draft.dict[key] = v; } });

/* ---------------- 1. Маркеры ---------------- */
function tMarkers(p) {
  p.innerHTML = `<h2>Маркеры</h2><p class="mini">Вес — сколько процентов риска добавляет маркер. Цвет подсветки — пастельный (светлая тема) и насыщенный (тёмная тема). Словари маркеров — на вкладке «Словари».</p>` +
    A.draft.markers.map((m, i) => `<div class="marker-block"><h3>${esc(m.icon)} ${esc(m.name)} <span class="mini">(id: ${esc(m.id)})</span></h3>
      ${field('Название', `markers.${i}.name`)}${field('Коротко', `markers.${i}.short`)}${field('Вес (0–100)', `markers.${i}.weight`, 'number')}
      ${field('Цвет (светлая тема)', `markers.${i}.color`, 'color')}${field('Цвет (тёмная тема)', `markers.${i}.colorDark`, 'color')}${field('Значок', `markers.${i}.icon`)}
      ${field('Что не так', `markers.${i}.description`, 'textarea')}${field('Совет, как переписать', `markers.${i}.advice`, 'textarea')}
      <div class="row"><label for="rx${i}">Регулярные выражения (для продвинутых)</label><div><textarea id="rx${i}" data-path="markers.${i}.rx" data-type="textarea" data-lines rows="2">${esc((m.rx || []).join('\n'))}</textarea><div class="mini">По одному на строку. Ищутся в нормализованном тексте (строчные буквы, ё→е). Совпадение сразу засчитывает маркер.</div></div></div>
    </div>`).join('');
  bindFields(p);
}

/* ---------------- 2. Словари ---------------- */
const DICTS = {
  groups: { name: 'Группы людей (обобщение)', cols: [['w', 'Слово или формы', 'text', 220], ['cat', 'Категория'], ['sens', 'Чувствительная', 'checkbox']], help: 'Обобщение засчитывается, только когда группа стоит рядом с квантором («все», «всегда», «типичный») или ей приписано свойство. Чувствительные категории проверяются строже.' },
  groupPhrases: { name: 'Фразы-насмешки над группой', cols: [['w', 'Фраза'], ['cat', 'Категория'], ['label', 'Пояснение'], ['tip', 'Совет', 'textarea']], help: 'Сами по себе засчитывают обобщение: «детский отдел» в ответ невысокой покупательнице.' },
  quantifiers: { name: 'Кванторы', cols: [['w', 'Слово или фраза'], ['kind', 'Тип', 'select', 0, [['pre', 'перед группой (все, каждый)'], ['adv', 'наречие (всегда, вечно)']]]] },
  attribution: { name: 'Шаблоны приписывания (регулярки)', cols: [['re', 'Регулярное выражение', 'textarea'], ['label', 'Пояснение']] },
  attributionVerbs: { name: 'Глаголы приписывания («не умеют…»)', plain: true },
  evaluative: { name: 'Оценочная лексика', cols: [['w', 'Слово или формы', 'text', 200], ['cat', 'Категория'], ['kind', 'Когда засчитывать', 'select', 0, [['always', 'всегда (про человека)'], ['ctx', 'только рядом с человеком'], ['gray', 'серая зона → «Возможно»']]], ['tip', 'Совет', 'textarea']] },
  obscene: { name: 'Мат и грубая лексика (регулярки по одному слову, слова в интерфейсе не показываются)', cols: [['re', 'Регулярное выражение', 'textarea'], ['cat', 'Категория (мат / грубая лексика)'], ['label', 'Пояснение']], help: 'Регулярка проверяется на каждом слове после нормализации: нижний регистр, ё→е, латиница и цифры-двойники заменены, звёздочки раскрыты. ^ и $ — начало и конец слова.' },
  obsceneMasks: { name: 'Мат под звёздочками («п***ц»)', cols: [['re', 'Регулярка по слову со звёздочками', 'textarea'], ['form', 'Какое слово скрыто'], ['cat', 'Категория']], help: 'Для масок с тремя и больше звёздочками. Слово с одной-двумя звёздочками раскрывается автоматически.' },
  hedges: { name: 'Оговорки («некоторые», «часть») — снимают обобщение', cols: [['w', 'Слово или фраза']] },
  irony: { name: 'Признаки иронии (регулярки)', cols: [['re', 'Регулярное выражение', 'textarea'], ['strength', 'Сила', 'select', 0, [['strong', 'сильный — вопрос сразу'], ['weak', 'слабый — нужен второй признак']]], ['label', 'Как назвать']] },
  unproven: { name: 'Формулы «факт без доказательств»', cols: [['w', 'Фраза'], ['re', 'или регулярка'], ['numeric', 'Про цифры', 'checkbox'], ['label', 'Пояснение']] },
  sourceWords: { name: 'Слова-источники (снимают «факт без доказательств»)', plain: true },
  productWords: { name: 'Слова про товар и доставку (цифры рядом не про людей)', plain: true },
  neutralizers: { name: 'Нейтрализаторы (промо, благодарность — обобщение не засчитывается)', plain: true },
  condemnation: { name: 'Слова осуждения (цитата внутри осуждения → «Возможно»)', plain: true },
  negations: { name: 'Отрицания', plain: true },
  personWords: { name: 'Слова-люди и местоимения (контекст для оценочных слов)', plain: true }
};
function tDicts(p) {
  p.innerHTML = `<h2>Словари</h2>
    <p class="mini">Синтаксис слова: <code>женщина|женщин</code> — формы через «|», <code>блогер*</code> — всё, что начинается с «блогер», <code>=все</code> — точная форма без приведения к основе. Фразы пишутся через пробел. Слова приводятся к основе русским стеммером Snowball, поэтому «блогеры», «блогерам» ловятся одной записью.</p>
    <div class="row"><label for="dictSel">Словарь</label><select id="dictSel">${Object.entries(DICTS).map(([k, d]) => `<option value="${k}" ${A.dict === k ? 'selected' : ''}>${esc(d.name)} (${(A.draft.dict[k] || []).length})</option>`).join('')}</select></div>`;
  $('#dictSel', p).addEventListener('change', (e) => { A.dict = e.target.value; A.filter = ''; render(); });
  const d = DICTS[A.dict];
  const cols = d.plain ? [{ key: 'v', label: 'Значение' }] : d.cols.map(([key, label, type, width, options]) => ({ key, label, type, width, options }));
  if (d.plain) {
    const ref = dictRef(A.dict);
    listEditor(p, { title: d.name, help: d.help, get: ref.get, set: ref.set, columns: cols, newItem: () => '', bulk: { help: 'По одному значению на строку.', parse: (l) => l } });
  } else {
    listEditor(p, {
      title: d.name, help: d.help, ...dictRef(A.dict), columns: cols,
      newItem: () => (cols[0].key === 're' ? { re: '' } : { w: '' }),
      bulk: { help: cols[0].key === 're' ? 'По одной регулярке на строку.' : 'По одной записи на строку. Можно указать категорию через «;»: «жирдяй; внешность».', parse: (l) => { const [a, b] = l.split(';').map((x) => x.trim()); const o = { [cols[0].key]: a }; if (b) o.cat = b; if (A.dict === 'evaluative') o.kind = 'always'; return o; } }
    });
  }
}

/* ---------------- 3. Уровни ---------------- */
function tLevels(p) {
  p.innerHTML = `<h2>Пороги уровней риска</h2><p class="mini">«С какого %» — нижняя граница уровня. Пороги должны идти по возрастанию, первый — 0.</p>` +
    A.draft.levels.map((l, i) => `<div class="marker-block">${field('Название', `levels.${i}.name`)}${field('С какого %', `levels.${i}.min`, 'number')}${field('Цвет', `levels.${i}.color`, 'color')}${field('Текст под шкалой', `levels.${i}.text`, 'textarea')}</div>`).join('');
  bindFields(p);
}
/* ---------------- 4. Нейросеть ---------------- */
function tNN(p) {
  p.innerHTML = `<h2>Нейросеть</h2>
    ${field('Включена', 'nn.enabled', 'checkbox', { hint: 'показывать блок «Что видит нейросеть»' })}
    ${field('Порог (0–1)', 'nn.threshold', 'number', { step: '0.05', help: 'Если insult или obscenity ≥ порога, а словарь оценочной лексики ничего не нашёл, маркер засчитывается с пометкой «найдено нейросетью». Подобран на проверочном наборе (tests/tune-nn.mjs).' })}
    ${field('Засчитывать оценочную лексику', 'nn.countEvaluative', 'checkbox', { hint: 'по сигналу нейросети' })}
    ${field('Пояснение «нейросеть не видит», если ниже', 'nn.lowNoteBelow', 'number', { step: '0.05' })}`;
  bindFields(p);
}
/* ---------------- 5. Замены ---------------- */
function tReplacements(p) {
  p.innerHTML = '<h2>Словарь замен «Как сказать безопаснее»</h2>';
  listEditor(p, {
    get: () => A.draft.replacements, set: (v) => { A.draft.replacements = v; },
    columns: [{ key: 'from', label: 'Что найдено (слово или фраза)' }, { key: 'to', label: 'Варианты замены (по одному на строку)', type: 'list' }, { key: 'note', label: 'Пояснение' }],
    newItem: () => ({ from: '', to: [] }),
    bulk: { help: 'Строка вида «все женщины => некоторые женщины; мои знакомые».', parse: (l) => { const [a, b = ''] = l.split('=>'); return { from: a.trim(), to: b.split(';').map((x) => x.trim()).filter(Boolean) }; } }
  });
}
/* ---------------- 5б. Исправления ---------------- */
function tRewrite(p) {
  if (!A.draft.rewrite) A.draft.rewrite = { enabled: true, words: [], phrases: [], quantifiers: [], ironyDrop: [], predicate: {}, manual: {} };
  const rw = A.draft.rewrite;
  for (const k of ['words', 'phrases', 'quantifiers', 'ironyDrop']) if (!Array.isArray(rw[k])) rw[k] = [];
  if (!rw.manual) rw.manual = {};
  if (!rw.predicate) rw.predicate = {};
  p.innerHTML = '<h2>Автоисправление «Безопасная версия»</h2><p class="mini">Сайт правит только то, что нашёл анализатор, и после каждой правки перепроверяет текст. Пустая замена — убрать слово (лишние запятые уберутся сами). Проверить правила можно во вкладке «Тестовая зона».</p>' +
    field('Включено', 'rewrite.enabled', 'checkbox', { hint: 'показывать карточку «Безопасная версия»' });
  bindFields(p);
  const grid = (title, key, columns, help, newItem) => listEditor(p, { title, help, get: () => rw[key], set: (v) => { rw[key] = v; }, columns, newItem, filterable: true });
  grid('Замены слов (мат, грубость)', 'words', [{ key: 're', label: 'Слово (регулярка: ^…$)', type: 'textarea' }, { key: 'to', label: 'Чем заменить (пусто — убрать)' }, { key: 'prev', label: 'Только после слова (регулярка)' }, { key: 'interj', label: 'Междометие', type: 'checkbox' }], 'Проверяется нормализованное слово: «Х*йня» → «хуйня». «Междометие» — не убирать после «ты», «эта» и т. п. (там это оскорбление).', () => ({ re: '', to: '' }));
  grid('Готовые замены фраз', 'phrases', [{ key: 're', label: 'Фраза (регулярка)', type: 'textarea' }, { key: 'to', label: 'Чем заменить' }, { key: 'marker', label: 'Маркер', type: 'select', options: [['', 'любой'], ['generalization', 'обобщение'], ['irony', 'ирония'], ['evaluative', 'оценка'], ['unproven', 'факт']] }], 'Срабатывает, только если фраза пересекается с находкой этого маркера.', () => ({ re: '', to: '', marker: 'unproven' }));
  grid('Кванторы', 'quantifiers', [{ key: 're', label: 'Квантор (регулярка)', type: 'textarea' }, { key: 'to', label: 'Чем заменить ($0 — само слово)' }], '«все» → «некоторые», «каждый» → «не $0». Пусто — убрать слово.', () => ({ re: '', to: '' }));
  grid('Знаки шутки, которые можно убрать', 'ironyDrop', [{ key: 're', label: 'Регулярка', type: 'textarea' }], 'Скобки, «ахаха», насмешливые смайлы, «ну да, конечно».', () => ({ re: '' }));
  const forms = [['ty', 'ты …'], ['vy', 'вы …'], ['sg', 'он/она …'], ['pl', 'они …']];
  const cats = Object.keys(rw.predicate || {});
  const box = document.createElement('div');
  box.innerHTML = '<h3>Оценка-сказуемое → описание поступка</h3><p class="mini">«Ты дура» → «ты ошибаешься». По категории оценочного слова; пустая категория не исправляется автоматически. Формат: категория; ты-форма; вы-форма; он/она; они — по одной категории на строку.</p>' +
    `<textarea id="rwPred" rows="6" style="width:100%">${esc(cats.map((k) => [k, ...forms.map(([f]) => rw.predicate[k][f] || '')].join('; ')).join('\n'))}</textarea>`;
  p.appendChild(box);
  $('#rwPred', box).addEventListener('change', (e) => {
    const out = {};
    for (const line of e.target.value.split('\n')) { const [k, ty, vy, sg, pl] = line.split(';').map((x) => (x || '').trim()); if (k) out[k] = { ty, vy, sg, pl }; }
    rw.predicate = out; touch();
  });
  const mbox = document.createElement('div');
  mbox.innerHTML = '<h3>Подсказки «Перепишите сами»</h3>' + ['generalization', 'irony', 'evaluative', 'unproven', 'sentence'].map((k) => field({ generalization: 'Обобщение', irony: 'Ирония', evaluative: 'Оценка', unproven: 'Факт без доказательств', sentence: 'Удалённое предложение' }[k], `rewrite.manual.${k}`, 'textarea')).join('');
  p.appendChild(mbox);
  bindFields(mbox);
}
/* ---------------- 6. Извинения ---------------- */
function tApology(p) {
  p.innerHTML = '<h2>Проверка извинений</h2><p class="mini">Типы стоп-фраз: conditional — «если», but — «но», blame — перекладывание вины, promise — обещание без действия, template — шаблон. Плюсы: direct — прямое извинение, action — действие.</p>';
  const types = (arr) => arr.map((t) => [t, t]);
  listEditor(p, { title: 'Стоп-фразы', get: () => A.draft.apology.bad, set: (v) => { A.draft.apology.bad = v; }, columns: [{ key: 're', label: 'Регулярное выражение', type: 'textarea' }, { key: 'type', label: 'Тип', type: 'select', options: types(['conditional', 'but', 'blame', 'promise', 'template']) }, { key: 'label', label: 'Как показать' }], newItem: () => ({ re: '', type: 'blame', label: '' }), filterable: false });
  listEditor(p, { title: 'Фразы-плюсы', get: () => A.draft.apology.good, set: (v) => { A.draft.apology.good = v; }, columns: [{ key: 're', label: 'Регулярное выражение', type: 'textarea' }, { key: 'type', label: 'Тип', type: 'select', options: types(['direct', 'action']) }, { key: 'label', label: 'Как показать' }], newItem: () => ({ re: '', type: 'direct', label: '' }), filterable: false });
  listEditor(p, { title: 'Четыре стратегии', get: () => A.draft.apology.strategies, set: (v) => { A.draft.apology.strategies = v; }, columns: [{ key: 'title', label: 'Название' }, { key: 'result', label: 'Итог' }, { key: 'text', label: 'Текст', type: 'textarea' }, { key: 'example', label: 'Кейсы' }, { key: 'verdict', label: 'Оценка', type: 'select', options: [['bad', 'не помогает'], ['good', 'помогает']] }], newItem: () => ({ id: 's' + Date.now(), title: '', verdict: 'bad' }), filterable: false, move: true });
}
/* ---------------- 7. Кейсы ---------------- */
function tCases(p) {
  p.innerHTML = '<h2>Кейсы</h2><p class="mini">Порядок меняется стрелками. «Пересказ» — показать пометку «не дословная цитата».</p>';
  const strat = [['', '—'], ...(A.draft.apology.strategies || []).map((s) => [s.id, s.title])];
  listEditor(p, {
    get: () => A.draft.cases, set: (v) => { A.draft.cases = v; }, move: true, filterable: false,
    columns: [{ key: 'year', label: 'Год', width: 70 }, { key: 'who', label: 'Кто' }, { key: 'phrase', label: 'Фраза', type: 'textarea' }, { key: 'paraphrase', label: 'Пересказ', type: 'checkbox' }, { key: 'context', label: 'Контекст', type: 'textarea' }, { key: 'markers', label: 'Маркеры', type: 'markers' }, { key: 'response', label: 'Как отвечали', type: 'textarea' }, { key: 'strategy', label: 'Стратегия', type: 'select', options: strat }, { key: 'outcome', label: 'Чем кончилось', type: 'textarea' }],
    newItem: () => ({ id: 'case' + Date.now(), year: '', who: '', phrase: '', markers: [] })
  });
}
/* ---------------- 8. Тренажёр ---------------- */
function tQuiz(p) {
  p.innerHTML = '<h2>Тренажёр «Найди маркер»</h2>';
  listEditor(p, { get: () => A.draft.quiz, set: (v) => { A.draft.quiz = v; }, move: true, filterable: false, columns: [{ key: 'text', label: 'Фраза', type: 'textarea' }, { key: 'markers', label: 'Правильные маркеры', type: 'markers' }, { key: 'explain', label: 'Объяснение', type: 'textarea' }], newItem: () => ({ text: '', markers: [], explain: '' }) });
}
/* ---------------- 9. Тексты ---------------- */
function tTexts(p) {
  const t = 'texts.';
  p.innerHTML = `<h2>Тексты страниц</h2>
    ${field('Заголовок', t + 'siteTitle')}${field('Подзаголовок', t + 'subtitle')}${field('Про приватность', t + 'privacyNote', 'textarea')}${field('Строка внизу результата', t + 'disclaimer', 'textarea')}
    ${field('Вопрос об иронии', t + 'ironyQuestion')}${field('Вопрос «Возможно»', t + 'maybeQuestion')}${field('Пояснение «нейросеть не видит»', t + 'nnLowNote', 'textarea')}${field('Пауза перед отправкой', t + 'pauseQuestion')}
    ${field('Подвал', t + 'footer', 'textarea')}${field('Заголовок «О проекте»', t + 'aboutTitle')}
    <div class="row"><label for="aboutTa">«О проекте»</label><div><textarea id="aboutTa" rows="14">${esc((A.draft.texts.about || []).join('\n\n'))}</textarea><div class="mini">Абзацы разделяйте пустой строкой.</div></div></div>
    ${field('Ссылка на репозиторий', t + 'repoUrl')}
    <h3>Контрольный пример</h3>${field('Текст', 'control.text')}${field('Контекст', 'control.context', 'textarea')}${field('Ожидаемый риск, %', 'control.expectedScore', 'number')}${field('Совет', 'control.advice', 'textarea')}`;
  bindFields(p);
  $('#aboutTa', p).addEventListener('input', (e) => { A.draft.texts.about = e.target.value.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean); touch(); });
}
/* ---------------- 10. Исключения и проверочный набор ---------------- */
function tTestset(p) {
  p.innerHTML = '<h2>Белый список исключений</h2><p class="mini">Устойчивые сочетания, где оценочного слова нет: «жирный шрифт», «тупой нож».</p>';
  listEditor(p, { ...dictRef('whitelist'), columns: [{ key: 'w', label: 'Сочетание' }, { key: 'note', label: 'Заметка' }], newItem: () => ({ w: '' }), bulk: { help: 'По одному сочетанию на строку.', parse: (l) => ({ w: l }) } });
  const h = document.createElement('div');
  h.innerHTML = '<h2 style="margin-top:24px">Проверочный набор фраз</h2><p class="mini">Добавляйте фразы с правильными маркерами: на них считается точность. Группа «neutral» — нейтральные (для доли ложных тревог), «apology» — извинения (флаги через запятую: conditional, but, blame, promise, direct, action).</p>';
  p.appendChild(h);
  listEditor(p, {
    get: () => A.ts, set: (v) => { A.ts = v; },
    columns: [{ key: 'text', label: 'Фраза', type: 'textarea' }, { key: 'group', label: 'Группа', type: 'select', options: [['danger', 'опасная'], ['neutral', 'нейтральная'], ['case', 'кейс'], ['control', 'контрольная'], ['apology', 'извинение']] }, { key: 'markers', label: 'Маркеры', type: 'markers' }, { key: 'apology', label: 'Флаги извинения', type: 'list', sep: ',' }],
    newItem: () => ({ id: 'adm-' + Date.now(), group: 'danger', text: '', markers: [] })
  });
}
/* ---------------- 11. Точность ---------------- */
function tAccuracy(p) {
  const tg = A.draft.targets || { precision: 0.85, recall: 0.8, falseAlarm: 0.1 };
  p.innerHTML = `<h2>Точность</h2><p class="mini">Прогоняет проверочный набор (${A.ts.length} фраз) на опубликованных настройках и на черновике. Цель: точность ≥ ${tg.precision}, полнота ≥ ${tg.recall}, ложных тревог ≤ ${tg.falseAlarm * 100} %.</p>
    <div class="btns"><button class="btn btn-primary" id="recalc" type="button">Пересчитать</button></div><div id="accOut" aria-live="polite"></div>`;
  $('#recalc', p).addEventListener('click', () => {
    const before = evaluate(A.ts, A.base), after = evaluate(A.ts, A.draft);
    const mark = (a, b, better = 'up') => { const d = b - a; if (Math.abs(d) < 1e-9) return ''; const good = better === 'up' ? d > 0 : d < 0; return ` <span class="${good ? 'badge-ok' : 'badge-bad'}">${d > 0 ? '▲' : '▼'}</span>`; };
    const name = Object.fromEntries(A.draft.markers.map((m) => [m.id, m.name]));
    const okAfter = meetsTargets(after, tg);
    $('#accOut', p).innerHTML = `<table class="cmp" style="margin-top:14px"><thead><tr><th>Маркер</th><th>Точность: было → стало</th><th>Полнота: было → стало</th></tr></thead><tbody>
      ${MARKER_IDS.map((id) => `<tr><td>${esc(name[id] || id)}</td><td>${pc(before.markers[id].precision)} → <b>${pc(after.markers[id].precision)}</b>${mark(before.markers[id].precision, after.markers[id].precision)}</td><td>${pc(before.markers[id].recall)} → <b>${pc(after.markers[id].recall)}</b>${mark(before.markers[id].recall, after.markers[id].recall)}</td></tr>`).join('')}
      <tr><td><b>Всего</b></td><td>${pc(before.overall.precision)} → <b>${pc(after.overall.precision)}</b></td><td>${pc(before.overall.recall)} → <b>${pc(after.overall.recall)}</b></td></tr>
      <tr><td>Ложные тревоги на нейтральных</td><td colspan="2">${pc(before.falseAlarm)} → <b>${pc(after.falseAlarm)}</b>${mark(before.falseAlarm, after.falseAlarm, 'down')}</td></tr></tbody></table>
      <p class="${okAfter ? 'badge-ok' : 'badge-bad'}" style="margin-top:12px">${okAfter ? '✓ Черновик достигает цели' : '✕ Черновик ниже цели — «Опубликовать» предупредит об этом'}</p>
      <details><summary>Ошибки черновика (${after.rows.filter((r) => !r.ok).length})</summary><ul class="small">${after.rows.filter((r) => !r.ok).map((r) => `<li>«${esc(r.item.text)}» — ожидалось: ${esc(r.expected.join(', ') || '—')}; получено: ${esc(r.got.join(', ') || '—')}</li>`).join('')}</ul></details>`;
  });
}
/* ---------------- 12. Тестовая зона ---------------- */
function tSandbox(p) {
  p.innerHTML = `<h2>Тестовая зона</h2><p class="mini">Анализатор работает на черновике настроек, до публикации.</p>
    <label class="lbl" for="sbText">Текст</label><textarea id="sbText" rows="4" placeholder="Введите фразу…"></textarea>
    <div class="row" style="margin-top:8px"><label for="sbIrony">Ответ про шутку</label><select id="sbIrony"><option value="">нет ответа</option><option value="unsure">не уверен(а)</option><option value="no">нет</option><option value="yes">да</option></select></div>
    <div id="sbOut" aria-live="polite"></div>
    <h3 style="margin-top:22px">Кейсы и контрольный пример: как было / как стало</h3><div id="sbCases"></div>`;
  const run = () => {
    const t = $('#sbText', p).value;
    if (!t.trim()) { $('#sbOut', p).innerHTML = ''; return; }
    const r = analyze(t, A.draft, { ironyAnswer: $('#sbIrony', p).value || null });
    $('#sbOut', p).innerHTML = `<p style="margin-top:10px"><b>${r.score} %</b> · ${esc(r.level.name)}${r.ironyAsk && !$('#sbIrony', p).value ? ' · <i>сайт задаст вопрос про шутку</i>' : ''}</p><ul class="small">${r.findings.map((f) => `<li><b>${esc(f.marker)}</b> [${esc(f.status)}]: ${esc(f.rule)}</li>`).join('') || '<li>ничего не найдено</li>'}</ul>`;
  };
  $('#sbText', p).addEventListener('input', run);
  $('#sbIrony', p).addEventListener('change', run);
  const items = [{ who: 'Контрольный пример', phrase: A.draft.control.text, context: A.draft.control.context, markers: ['generalization', 'irony'] }, ...A.draft.cases];
  const sc = (cfg, it) => { const r = analyze(it.phrase, cfg, { context: it.context, ironyAnswer: 'unsure' }); return { score: r.score, m: MARKER_IDS.filter((id) => r.markers[id]?.counted) }; };
  $('#sbCases', p).innerHTML = `<table class="cmp"><thead><tr><th>Кейс</th><th>Было</th><th>Стало</th><th>Ожидаемые маркеры</th></tr></thead><tbody>${items.map((it) => {
    const a = sc(A.base, it), b = sc(A.draft, it);
    const ok = (it.markers || []).every((m) => b.m.includes(m));
    const diff = a.score !== b.score || a.m.join() !== b.m.join();
    return `<tr><td>${esc(it.who)}</td><td>${a.score} % (${a.m.length})</td><td><b>${b.score} %</b> (${b.m.length}) ${diff ? '<span class="badge-bad">изменилось</span>' : ''}</td><td class="${ok ? 'badge-ok' : 'badge-bad'}">${ok ? '✓' : '✕'} ${esc((it.markers || []).join(', '))}</td></tr>`;
  }).join('')}</tbody></table><p class="mini">Ирония считается подтверждённой ответом «Не уверен(а)».</p>`;
}
/* ---------------- 13. История версий ---------------- */
async function tHistory(p) {
  if (!A.token) { p.innerHTML = '<h2>История версий</h2><p>Нужен вход с токеном.</p>'; return; }
  p.innerHTML = '<h2>История версий</h2><p>Загружаю…</p>';
  try {
    const commits = await gh(`/repos/${A.repo}/commits?path=${encodeURIComponent(CFG_PATH)}&per_page=20`);
    p.innerHTML = `<h2>История версий</h2><p class="mini">Последние изменения файла настроек. «Откатить» загружает выбранную версию в черновик; затем нажмите «Опубликовать».</p>
      <table class="cmp"><thead><tr><th>Когда</th><th>Что</th><th>Автор</th><th></th></tr></thead><tbody>${commits.map((c) => `<tr><td>${esc(new Date(c.commit.author.date).toLocaleString('ru-RU'))}</td><td>${esc(c.commit.message.split('\n')[0])}</td><td>${esc(c.commit.author.name)}</td><td><button class="btn btn-ghost btn-sm" data-sha="${esc(c.sha)}" type="button">Откатить к этой версии</button></td></tr>`).join('')}</tbody></table>`;
    for (const b of $$('[data-sha]', p)) b.addEventListener('click', async () => {
      if (!confirm('Загрузить эту версию в черновик? Текущий черновик будет заменён.')) return;
      try { A.draft = (await getFile(CFG_PATH, b.dataset.sha)).json; touch(); alert('Версия загружена в черновик. Проверьте её и нажмите «Опубликовать».'); render(); } catch (e) { alert('Ошибка: ' + e.message); }
    });
  } catch (e) { p.innerHTML = `<h2>История версий</h2><p>Не удалось загрузить: ${esc(e.message)}</p>`; }
}

/* ---------------- Экспорт / импорт / сброс ---------------- */
function exportCfg() {
  const blob = new Blob([JSON.stringify(A.draft, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'config.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function importCfg(e) {
  const f = e.target.files[0]; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    const errs = validate(j);
    if (errs.length && !confirm('В файле есть проблемы:\n• ' + errs.join('\n• ') + '\n\nВсё равно загрузить в черновик?')) return;
    A.draft = j; touch(); render(); alert('Файл загружен в черновик.');
  } catch (err) { alert('Это не JSON: ' + err.message); }
  e.target.value = '';
}
function resetDraft() {
  if (!confirm('Сбросить черновик к опубликованной версии?')) return;
  A.draft = clone(A.base); A.ts = clone(A.baseTs); ls.del('opasen-admin-draft'); ls.del('opasen-admin-testset'); render();
}

/* ---------------- Старт ---------------- */
(async function init() {
  $('#repo').value = ss.get('opasen-repo') || await guessRepo();
  $('#loginBtn').addEventListener('click', () => login(false));
  $('#token').addEventListener('keydown', (e) => { if (e.key === 'Enter') login(false); });
  $('#offlineBtn').addEventListener('click', () => login(true));
  $('#publishBtn').addEventListener('click', publish);
  $('#exportBtn').addEventListener('click', exportCfg);
  $('#importFile').addEventListener('change', importCfg);
  $('#resetBtn').addEventListener('click', resetDraft);
  $('#logoutBtn').addEventListener('click', logout);
  if (ss.get('opasen-token')) login(false);
})();
