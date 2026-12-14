/*!
 * Russian Snowball stemmer (Porter, snowballstem.org/algorithms/russian/stemmer.html)
 * Compact ES-module port for the «Опасен ли твой пост?» project.
 * Algorithm © Dr Martin Porter, BSD licence. Verified against the snowball-stemmers npm package.
 */
const VOWELS = 'аеиоуыэюя';
const isV = (c) => VOWELS.includes(c);

const PERF_1 = ['в', 'вши', 'вшись'];
const PERF_2 = ['ив', 'ивши', 'ившись', 'ыв', 'ывши', 'ывшись'];
const REFLEXIVE = ['ся', 'сь'];
const ADJECTIVE = ['ее', 'ие', 'ые', 'ое', 'ими', 'ыми', 'ей', 'ий', 'ый', 'ой', 'ем', 'им', 'ым', 'ом', 'его', 'ого', 'ему', 'ому', 'их', 'ых', 'ую', 'юю', 'ая', 'яя', 'ою', 'ею'];
const PART_1 = ['ем', 'нн', 'вш', 'ющ', 'щ'];
const PART_2 = ['ивш', 'ывш', 'ующ'];
const VERB_1 = ['ла', 'на', 'ете', 'йте', 'ли', 'й', 'л', 'ем', 'н', 'ло', 'но', 'ет', 'ют', 'ны', 'ть', 'ешь', 'нно'];
const VERB_2 = ['ила', 'ыла', 'ена', 'ейте', 'уйте', 'ите', 'или', 'ыли', 'ей', 'уй', 'ил', 'ыл', 'им', 'ым', 'ен', 'ило', 'ыло', 'ено', 'ят', 'ует', 'уют', 'ит', 'ыт', 'ены', 'ить', 'ыть', 'ишь', 'ую', 'ю'];
const NOUN = ['а', 'ев', 'ов', 'ие', 'ье', 'е', 'иями', 'ями', 'ами', 'еи', 'ии', 'и', 'ией', 'ей', 'ой', 'ий', 'й', 'иям', 'ям', 'ием', 'ем', 'ам', 'ом', 'о', 'у', 'ах', 'иях', 'ях', 'ы', 'ь', 'ию', 'ью', 'ю', 'ия', 'ья', 'я'];
const SUPERL = ['ейш', 'ейше'];
const DERIV = ['ост', 'ость'];

// Longest suffix from g1 (must be preceded by а/я) or g2 that lies inside [start, end).
// Snowball's among: the longest matching string wins; if its condition fails, the step fails.
function among(w, start, g1, g2) {
  let best = null;
  const fits = (s) => w.endsWith(s) && w.length - s.length >= start && (!best || s.length > best.s.length);
  for (const s of g1) if (fits(s)) best = { s, g: 1 };
  for (const s of g2 || []) if (fits(s)) best = { s, g: 2 };
  if (!best) return null;
  if (best.g === 1 && g2) {
    const p = w.length - best.s.length - 1;
    if (p < start || (w[p] !== 'а' && w[p] !== 'я')) return null;
  }
  return best.s.length;
}

export function stem(input) {
  let w = String(input).toLowerCase().replace(/ё/g, 'е');
  if (!/^[а-я]+$/.test(w)) return w;
  let rv = w.length, r1 = w.length, r2 = w.length;
  for (let i = 0; i < w.length; i++) if (isV(w[i])) { rv = i + 1; break; }
  for (let i = 1; i < w.length; i++) if (!isV(w[i]) && isV(w[i - 1])) { r1 = i + 1; break; }
  for (let i = r1 + 1; i < w.length; i++) if (!isV(w[i]) && isV(w[i - 1])) { r2 = i + 1; break; }
  if (rv >= w.length) return w;

  // Step 1
  let n = among(w, rv, PERF_1, PERF_2);
  if (n) {
    w = w.slice(0, -n);
  } else {
    n = among(w, rv, REFLEXIVE);
    if (n) w = w.slice(0, -n);
    n = among(w, rv, ADJECTIVE);
    if (n) {
      w = w.slice(0, -n);
      const p = among(w, rv, PART_1, PART_2);
      if (p) w = w.slice(0, -p);
    } else {
      n = among(w, rv, VERB_1, VERB_2);
      if (n) w = w.slice(0, -n);
      else {
        n = among(w, rv, NOUN);
        if (n) w = w.slice(0, -n);
      }
    }
  }
  // Step 2
  if (w.endsWith('и') && w.length - 1 >= rv) w = w.slice(0, -1);
  // Step 3
  n = among(w, Math.max(r2, rv), DERIV);
  if (n && w.length - n >= r2) w = w.slice(0, -n);
  // Step 4
  if (w.endsWith('нн') && w.length - 2 >= rv) {
    w = w.slice(0, -1);
  } else {
    n = among(w, rv, SUPERL);
    if (n) {
      w = w.slice(0, -n);
      if (w.endsWith('нн') && w.length - 2 >= rv) w = w.slice(0, -1);
    } else if (w.endsWith('ь') && w.length - 1 >= rv) {
      w = w.slice(0, -1);
    }
  }
  return w;
}

export default stem;
