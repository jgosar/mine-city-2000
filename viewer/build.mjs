// Bundles the page, its styles and the worker into one file, dist/viewer.html, that works from file://.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const bundle = async (entry, define = {}) => {
  const result = await build({
    entryPoints: [path.join(root, 'src', entry)],
    bundle: true, minify: true, write: false, format: 'iife', target: 'es2022', charset: 'utf8', define,
  });
  return result.outputFiles[0].text;
};

const worker = await bundle('worker.ts');
const page = await bundle('main.ts', { WORKER_SOURCE: JSON.stringify(worker) });
const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
// "</script" inside a string literal would end the inline script early.
const script = page.replaceAll('</script', '<\\/script');
const html = fs.readFileSync(path.join(root, 'src/index.html'), 'utf8')
  .replace('/*STYLE*/', () => css)
  .replace('/*SCRIPT*/', () => script);
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/viewer.html'), html);
console.log(`dist/viewer.html ${(html.length / 1024).toFixed(0)} KB`);
