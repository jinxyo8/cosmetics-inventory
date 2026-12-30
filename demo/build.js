// Builds the static demo into demo/dist: npm ci --prefix demo && node demo/build.js
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const at = (p) => fileURLToPath(new URL(p, root));
const dist = 'demo/dist';
rmSync(at(dist), { recursive: true, force: true });
mkdirSync(at(`${dist}/demo`), { recursive: true });
cpSync(at('public'), at(dist), { recursive: true });
for (const f of ['catalog', 'csv', 'db', 'inventory', 'purchases', 'repayments', 'reports', 'returns', 'routes', 'sales', 'util']) cpSync(at(`src/${f}.js`), at(`${dist}/src/${f}.js`));
for (const f of ['demo.js', 'demo.css', 'seed.js', 'sqlite.js']) cpSync(at(`demo/${f}`), at(`${dist}/demo/${f}`));
for (const f of ['sql-wasm.js', 'sql-wasm.wasm']) cpSync(at(`demo/node_modules/sql.js/dist/${f}`), at(`${dist}/demo/${f}`));

const swap = (html, from, to) => {
  if (!html.includes(from)) throw new Error(`index.html no longer contains ${from}`);
  return html.replace(from, to);
};
let html = readFileSync(at('public/index.html'), 'utf8');
html = swap(html, '</head>', `<link rel="stylesheet" href="demo/demo.css">
<script type="importmap">{ "imports": { "node:sqlite": "./demo/sqlite.js" } }</script>
<script src="demo/sql-wasm.js"></script>
</head>`);
html = swap(html, '<div id="app">', '<div id="demo"><span>示範版：虛構資料，只存在這個瀏覽器</span><button type="button" id="demo-reset">重設資料</button></div>\n<div id="app">');
html = swap(html, 'src="main.js"', 'src="demo/demo.js"');
writeFileSync(at(`${dist}/index.html`), html);
console.log(`Demo written to ${dist}`);
