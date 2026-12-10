import fs from 'node:fs';
import { GraphStore } from './engine/graph-store.mjs';
import { InboxStore } from './engine/inbox-store.mjs';
import { distillConversationToInbox } from './engine/distiller.mjs';
import { resolveDataDir } from './engine/schema.mjs';

function getArg(name) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

async function main() {
  const dataDir = resolveDataDir(process.argv);
  if (!dataDir || !fs.existsSync(dataDir)) return;
  const transcriptPath = getArg('transcript');
  const conversationId = getArg('conversation-id');
  const workspace = getArg('workspace');
  const lastInput = process.env.MEMGRAPH_LAST_INPUT || '';

  const graphStore = new GraphStore(dataDir);
  const config = graphStore.loadConfig();
  if (!config.enabled || config.asyncDistill === false || config.inbox?.enabled === false) return;

  const inboxStore = new InboxStore(dataDir);
  await distillConversationToInbox(graphStore, inboxStore, {
    transcriptPath,
    conversationId,
    workspace,
    lastInput,
  });
}

main().catch(() => {
  // Background worker always fails silently
});
