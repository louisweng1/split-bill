// 替兩個網頁的程式與樣式加上版本號（檔案內容的雜湊），避免瀏覽器混用新舊檔案。
// 改完任何 .js 或 .css 後執行 npm run stamp；npm test 會檢查有沒有漏掉。
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const PAGES = { 'index.html': 'app.js', 'admin.html': 'admin.js' };

export function stamped(page) {
  const files = readdirSync(root).filter(f => /\.(js|css)$/.test(f)).sort();
  const hash = createHash('sha256');
  for (const f of files) hash.update(f).update(readFileSync(new URL(f, root)));
  const v = hash.digest('hex').slice(0, 10);
  const imports = Object.fromEntries(files.filter(f => f.endsWith('.js')).map(f => ['./' + f, `./${f}?v=${v}`]));
  return readFileSync(new URL(page, root), 'utf8')
    .replace(/href="style\.css[^"]*"/, `href="style.css?v=${v}"`)
    .replace(/<script type="importmap">.*?<\/script>/s, `<script type="importmap">${JSON.stringify({ imports })}</script>`)
    .replace(/<script type="module" src="[^"]*">/, `<script type="module" src="${PAGES[page]}?v=${v}">`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const page of Object.keys(PAGES)) writeFileSync(new URL(page, root), stamped(page));
}
