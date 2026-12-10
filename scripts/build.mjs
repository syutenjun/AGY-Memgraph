import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle MCP server into a single zero-dep ESM file
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'mcp-server.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(distDir, 'mcp-server.mjs'),
  banner: {
    js: `import { createRequire as __memgraphCreateRequire } from 'node:module'; const require = __memgraphCreateRequire(import.meta.url);`,
  },
  logLevel: 'info',
});

// 2. Bundle lifecycle hook script & async distill worker into fast single ESM files
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'hook.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(distDir, 'hook.mjs'),
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'distill-worker.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(distDir, 'distill-worker.mjs'),
  logLevel: 'info',
});

// 3. Bundle browser MCP App UI + @modelcontextprotocol/ext-apps into single-file HTML
const uiBuild = await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'ui', 'app.mjs')],
  bundle: true,
  platform: 'browser',
  target: ['es2022', 'chrome110'],
  format: 'iife',
  write: false,
  minify: true,
  logLevel: 'info',
});

const bundledJs = uiBuild.outputFiles[0].text;
const rawCss = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'styles.css'), 'utf8');
const htmlTemplate = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'index.html'), 'utf8');

const safeJs = bundledJs.replace(/<\/script/gi, '<\\/script');
const finalHtml = htmlTemplate
  .replace('/* __MEMGRAPH_CSS__ */', () => rawCss)
  .replace('/* __MEMGRAPH_JS__ */', () => safeJs);

fs.writeFileSync(path.join(distDir, 'app.html'), finalHtml, 'utf8');

console.log(
  `[memgraph] Build complete: dist/mcp-server.mjs, dist/hook.mjs, dist/app.html (${(
    Buffer.byteLength(finalHtml, 'utf8') / 1024
  ).toFixed(1)} KiB)`
);
