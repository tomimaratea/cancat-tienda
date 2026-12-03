// Empaqueta la app completa para correr en el navegador (demo navegable, sin servidor).
// Uso: node scripts/build-demo.mjs  ->  dist/demo/index.html
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const shim = (f) => join(root, 'src/browser/shims', f);
const wasm = readFileSync(join(root, 'node_modules/sql.js/dist/sql-wasm.wasm')).toString('base64');

const out = await build({
  entryPoints: [join(root, 'src/browser/main.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  loader: { '.sql': 'text' },
  alias: {
    'node:sqlite': shim('sqlite.ts'),
    'node:fs': shim('fs.ts'),
    'node:path': shim('path.ts'),
    'node:url': shim('path.ts'),
    'node:crypto': shim('crypto.ts'),
    express: shim('express.ts'),
    fs: shim('empty.ts'),
    path: shim('empty.ts'),
    crypto: shim('empty.ts'),
  },
  define: { __WASM_BASE64__: JSON.stringify(wasm), 'import.meta.url': '"file:///app/db/index.js"', 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const shell = readFileSync(join(root, 'src/browser/shell.html'), 'utf8');
mkdirSync(join(root, 'dist/demo'), { recursive: true });
writeFileSync(join(root, 'dist/demo/index.html'), shell.replace('/*APP_JS*/', () => js));
console.log('dist/demo/index.html', Math.round(readFileSync(join(root, 'dist/demo/index.html')).length / 1024), 'KB');
