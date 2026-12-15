// Ставит метку версии (?v=…) на все свои скрипты и стили, чтобы браузер
// не смешивал старые и новые файлы из кэша. Запуск перед коммитом:
//   node tools/stamp-version.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const d = new Date();
const v = process.argv[2] || `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
const files = ['index.html', '404.html', 'admin/index.html', 'tests/index.html', 'js/app.js', 'js/admin.js', 'js/analyzer.js', 'js/apology.js', 'js/metrics.js', 'js/rewrite.js'];
// свои .js/.css (не vendor/transformers): import … from '…', src="…", href="…", new URL('…')
const rx = /((?:from\s+|src=|href=|new URL\()\s*['"])((?:\.{1,2}\/|\/opasen-li-post\/)(?:[\w./-]*\/)?(?!transformers)[\w.-]+\.(?:js|css))(?:\?v=[\w]+)?(['"])/g;
let n = 0;
for (const f of files) {
  const p = path.join(root, f);
  if (!fs.existsSync(p)) continue;
  const src = fs.readFileSync(p, 'utf8');
  const out = src.replace(rx, (m, a, url, b) => { if (url.includes('vendor/transformers')) return m; n++; return `${a}${url}?v=${v}${b}`; });
  if (out !== src) fs.writeFileSync(p, out);
}
console.log(`версия ${v}, обновлено ссылок: ${n}`);
