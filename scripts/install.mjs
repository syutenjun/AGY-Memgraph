import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'memgraph');

const FILES_TO_COPY = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'README.md',
  'LICENSE',
  'dist/mcp-server.mjs',
  'dist/hook.mjs',
  'dist/distill-worker.mjs',
  'dist/app.html',
  'scripts/run-hook.cmd',
  'rules/AGENTS.md',
  'skills/memory-consolidate/SKILL.md',
  'assets/logo.svg',
];

fs.mkdirSync(targetDir, { recursive: true });

for (const rel of FILES_TO_COPY) {
  const src = path.join(rootDir, rel);
  const dst = path.join(targetDir, rel);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing build artifact: ${src}. Run "npm run build" first.`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

if (process.platform === 'win32') {
  fs.writeFileSync(path.join(targetDir, 'scripts', 'node-path.txt'), process.execPath, 'utf8');
  const hooksFile = path.join(targetDir, 'hooks.json');
  const raw = fs.readFileSync(hooksFile, 'utf8');
  fs.writeFileSync(hooksFile, raw.replace(/node dist\/hook\.mjs/g, 'scripts\\\\run-hook.cmd'), 'utf8');
}

console.log(`[memgraph] Installed plugin files to: ${targetDir}`);

// Try refreshing the MCP server via local Antigravity Language Server if running
const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387';
const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || '';

if (csrf) {
  try {
    const res = await fetch(
      `http://${lsAddr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': csrf,
        },
        body: JSON.stringify({ serverName: 'memgraph_memgraph' }),
      }
    );
    console.log(`[memgraph] RefreshMcpServers HTTP ${res.status}`);
  } catch (err) {
    console.log(`[memgraph] RefreshMcpServers skipped (${err.message})`);
  }
}
