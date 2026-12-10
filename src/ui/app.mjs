import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const SVG_NS = 'http://www.w3.org/2000/svg';

const HUB_SPECS = [
  { id: 'workflow', label: '工作流', x: 8, y: -148, angle: -Math.PI / 2, color: 'var(--mg-cat-workflow)' },
  { id: 'user', label: '用户', x: -136, y: -12, angle: Math.PI, color: 'var(--mg-cat-user)' },
  { id: 'project', label: '项目', x: 138, y: 12, angle: 0, color: 'var(--mg-cat-project)' },
  { id: 'correction', label: '纠正', x: -8, y: 148, angle: Math.PI / 2, color: 'var(--mg-cat-correction)' },
];

const HUB_BY_ID = Object.fromEntries(HUB_SPECS.map((h) => [h.id, h]));

const RELATION_LABELS = {
  relates_to: '关联',
  uses: '使用',
  prefers: '偏好',
  belongs_to: '属于',
  depends_on: '依赖',
  overrides: '覆盖纠正',
  derived_from: '衍生自',
  fixes: '修正',
};

// Runtime UI state
const ui = {
  state: {
    config: {
      enabled: true,
      autoInject: true,
      autoCapture: true,
      maxInjectNodes: 6,
      maxHops: 2,
      minScore: 0.14,
      inbox: {
        enabled: true,
        routeAutoCapture: true,
        routeBootstrap: true,
        detectConflictsOnWrite: true,
        maxPending: 30,
      },
      nativeSync: {
        enabled: true,
        syncGlobalRules: true,
        syncProjectRules: true,
        importNativeMarkdown: true,
      },
      embedding: { enabled: false, provider: 'ollama', baseUrl: 'http://localhost:11434', model: 'nomic-embed-text', apiKey: '' },
      llm: { enabled: false, provider: 'ollama', baseUrl: 'http://localhost:11434', model: 'qwen2.5:7b', apiKey: '' },
    },
    counts: { workflow: 0, user: 0, project: 0, correction: 0 },
    scopeCounts: { global: 0, project: 0 },
    projectCounts: {},
    sync: {
      lastSyncAt: null,
      globalManagedPath: '',
      globalSynced: false,
      activeManagedFiles: [],
      projects: [],
    },
    totalActive: 0,
    totalEdges: 0,
    pendingCount: 0,
    conflictPendingCount: 0,
    pendingNodes: [],
    dataDir: '',
    nodes: [],
    edges: [],
  },
  activeConflicts: new Map(), // nodeId -> conflicts[] from recent manual writes
  viewMode: 'graph', // 'graph' | 'list'
  scopeFilter: 'all', // 'all' | 'global' | 'project'
  selectedProjectPath: '', // '' means all projects when scopeFilter === 'project'
  inputScope: 'global', // 'global' | 'project'
  visibleCategories: new Set(['workflow', 'user', 'project', 'correction']),
  edgeMode: 'focus', // 'focus' (clean default) | 'all' | 'hidden'
  themePref: 'auto', // 'auto' | 'dark' | 'light'
  hostTheme: 'dark',
  listCategory: 'all',
  listQuery: '',
  focusedCategory: null,
  selectedNodeId: null,
  hoveredNodeId: null,
  selectedInputCategory: 'auto',
  searchMode: false,
  searchResult: null, // { query, matchedIds: Set, scores: {}, edgeIds: Set }
  nodePositions: new Map(), // id -> { x, y, manual }
  camera: { x: 0, y: 0, scale: 1 },
  capabilities: {},
  workspace: '',
  connected: false,
};

// DOM references
const el = {
  stage: document.getElementById('graph-stage'),
  dotGrid: document.getElementById('dot-grid'),
  svg: document.getElementById('graph-svg'),
  viewport: document.getElementById('viewport'),
  layerHubLinks: document.getElementById('layer-hub-links'),
  layerSemanticEdges: document.getElementById('layer-semantic-edges'),
  layerMemoryNodes: document.getElementById('layer-memory-nodes'),
  layerHubs: document.getElementById('layer-hubs'),
  layerCore: document.getElementById('layer-core'),
  emptyHint: document.getElementById('empty-hint'),
  listStage: document.getElementById('list-stage'),
  listCards: document.getElementById('list-cards'),
  listSearchInput: document.getElementById('list-search-input'),
  btnBack: document.getElementById('btn-back'),
  btnInfo: document.getElementById('btn-info'),
  infoPopover: document.getElementById('info-popover'),
  btnViewToggle: document.getElementById('btn-view-toggle'),
  btnThemeToggle: document.getElementById('btn-theme-toggle'),
  iconThemeMoon: document.getElementById('icon-theme-moon'),
  iconThemeSun: document.getElementById('icon-theme-sun'),
  btnSettings: document.getElementById('btn-settings'),
  scopeSwitcher: document.getElementById('scope-switcher'),
  scopeCountAll: document.getElementById('scope-count-all'),
  scopeCountGlobal: document.getElementById('scope-count-global'),
  scopeCountProject: document.getElementById('scope-count-project'),
  projectFilterSelect: document.getElementById('project-filter-select'),
  btnInbox: document.getElementById('btn-inbox'),
  inboxBadge: document.getElementById('inbox-badge'),
  inboxDrawer: document.getElementById('inbox-drawer'),
  inboxDrawerCount: document.getElementById('inbox-drawer-count'),
  btnDistillNow: document.getElementById('btn-distill-now'),
  btnCloseInbox: document.getElementById('btn-close-inbox'),
  inboxToolbar: document.getElementById('inbox-toolbar'),
  btnInboxApproveSafe: document.getElementById('btn-inbox-approve-safe'),
  btnInboxDismissAll: document.getElementById('btn-inbox-dismiss-all'),
  inboxList: document.getElementById('inbox-list'),
  btnSyncNow: document.getElementById('btn-sync-now'),
  syncLabel: document.getElementById('sync-label'),
  btnToggleEnabled: document.getElementById('btn-toggle-enabled'),
  statusLabel: document.getElementById('status-label'),
  searchBadge: document.getElementById('search-status-badge'),
  searchStatusText: document.getElementById('search-status-text'),
  btnClearSearch: document.getElementById('btn-clear-search'),
  zoomControls: document.getElementById('zoom-controls'),
  filterBar: document.getElementById('graph-filter-bar'),
  colorFilterGroup: document.getElementById('color-filter-group'),
  btnEdgeMode: document.getElementById('btn-edge-mode'),
  edgeModeLabel: document.getElementById('edge-mode-label'),
  btnResetFilters: document.getElementById('btn-reset-filters'),
  btnZoomIn: document.getElementById('btn-zoom-in'),
  btnZoomOut: document.getElementById('btn-zoom-out'),
  btnZoomFit: document.getElementById('btn-zoom-fit'),
  quickForm: document.getElementById('quick-form'),
  quickInput: document.getElementById('quick-input'),
  btnCatMenu: document.getElementById('btn-cat-menu'),
  btnInputScope: document.getElementById('btn-input-scope'),
  catPicker: document.getElementById('category-picker'),
  selectedCatBadge: document.getElementById('selected-cat-badge'),
  btnModeSearch: document.getElementById('btn-mode-search'),
  btnSubmit: document.getElementById('btn-submit'),
  drawer: document.getElementById('detail-drawer'),
  drawerCatDot: document.getElementById('drawer-cat-dot'),
  drawerHeading: document.getElementById('drawer-heading'),
  btnToggleEdit: document.getElementById('btn-toggle-edit'),
  btnCloseDrawer: document.getElementById('btn-close-drawer'),
  drawerReadBody: document.getElementById('drawer-read-body'),
  drawerConflictBanner: document.getElementById('drawer-conflict-banner'),
  drawerEditBody: document.getElementById('drawer-edit-body'),
  readBadges: document.getElementById('read-badges'),
  readTitle: document.getElementById('read-title'),
  readContent: document.getElementById('read-content'),
  readEntitiesWrap: document.getElementById('read-entities-wrap'),
  readEntities: document.getElementById('read-entities'),
  editTitle: document.getElementById('edit-title'),
  editCategory: document.getElementById('edit-category'),
  editImportance: document.getElementById('edit-importance'),
  editContent: document.getElementById('edit-content'),
  editEntities: document.getElementById('edit-entities'),
  editScope: document.getElementById('edit-scope'),
  editProjectSelect: document.getElementById('edit-project-select'),
  editWorkspace: document.getElementById('edit-workspace'),
  drawerSyncPath: document.getElementById('drawer-sync-path'),
  drawerEdgesList: document.getElementById('drawer-edges-list-read'),
  edgeRelationSelect: document.getElementById('edge-relation-select'),
  edgeTargetSelect: document.getElementById('edge-target-select'),
  btnAddEdge: document.getElementById('btn-add-edge'),
  drawerMeta: document.getElementById('drawer-meta'),
  btnAttachContext: document.getElementById('btn-attach-context'),
  btnSendChat: document.getElementById('btn-send-chat'),
  btnDeleteNode: document.getElementById('btn-delete-node'),
  btnCancelEdit: document.getElementById('btn-cancel-edit'),
  btnSaveNode: document.getElementById('btn-save-node'),
  btnOpenEdit: document.getElementById('btn-open-edit'),
  tooltip: document.getElementById('node-tooltip'),
  tooltipBadge: document.getElementById('tooltip-badge'),
  tooltipScope: document.getElementById('tooltip-scope'),
  tooltipTitle: document.getElementById('tooltip-title'),
  tooltipBody: document.getElementById('tooltip-body'),
  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  btnCancelSettings: document.getElementById('btn-cancel-settings'),
  btnSaveSettings: document.getElementById('btn-save-settings'),
  cfgSyncEnabled: document.getElementById('cfg-sync-enabled'),
  cfgSyncGlobal: document.getElementById('cfg-sync-global'),
  cfgSyncProject: document.getElementById('cfg-sync-project'),
  cfgSyncImport: document.getElementById('cfg-sync-import'),
  cfgSyncSummary: document.getElementById('cfg-sync-summary'),
  cfgAutoInject: document.getElementById('cfg-auto-inject'),
  cfgAutoCapture: document.getElementById('cfg-auto-capture'),
  cfgAsyncDistill: document.getElementById('cfg-async-distill'),
  cfgHookStatus: document.getElementById('cfg-hook-status'),
  btnSettingsDistill: document.getElementById('btn-settings-distill'),
  btnPresetLocal8080: document.getElementById('btn-preset-local8080'),
  btnPresetOllama: document.getElementById('btn-preset-ollama'),
  cfgInboxEnabled: document.getElementById('cfg-inbox-enabled'),
  cfgInboxAutoCapture: document.getElementById('cfg-inbox-auto-capture'),
  cfgInboxBootstrap: document.getElementById('cfg-inbox-bootstrap'),
  btnBootstrapHistory: document.getElementById('btn-bootstrap-history'),
  cfgMaxInject: document.getElementById('cfg-max-inject'),
  cfgMaxHops: document.getElementById('cfg-max-hops'),
  cfgEmbEnabled: document.getElementById('cfg-emb-enabled'),
  cfgEmbProvider: document.getElementById('cfg-emb-provider'),
  cfgEmbModel: document.getElementById('cfg-emb-model'),
  cfgEmbUrl: document.getElementById('cfg-emb-url'),
  cfgEmbKey: document.getElementById('cfg-emb-key'),
  cfgLlmEnabled: document.getElementById('cfg-llm-enabled'),
  cfgLlmProvider: document.getElementById('cfg-llm-provider'),
  cfgLlmModel: document.getElementById('cfg-llm-model'),
  cfgLlmUrl: document.getElementById('cfg-llm-url'),
  cfgLlmKey: document.getElementById('cfg-llm-key'),
  cfgDataDir: document.getElementById('cfg-data-dir'),
  btnExportJson: document.getElementById('btn-export-json'),
  btnImportToggle: document.getElementById('btn-import-toggle'),
  importBox: document.getElementById('import-box'),
  importTextarea: document.getElementById('import-textarea'),
  btnImportConfirm: document.getElementById('btn-import-confirm'),
  toast: document.getElementById('toast'),
};

// MCP Apps SDK setup
const app = new App({ name: 'MemGraph', version: '1.1.0' }, {});

function resolveActiveTheme() {
  if (ui.themePref === 'light' || ui.themePref === 'dark') return ui.themePref;
  return ui.hostTheme === 'light' ? 'light' : 'dark';
}

function applyResolvedTheme() {
  const active = resolveActiveTheme();
  document.documentElement.setAttribute('data-theme', active);
  el.iconThemeMoon.classList.toggle('hidden', active === 'light');
  el.iconThemeSun.classList.toggle('hidden', active !== 'light');
  const label =
    ui.themePref === 'auto'
      ? `外观主题：跟随宿主（当前${active === 'light' ? '白日' : '暗夜'}），点击切换`
      : `外观主题：${active === 'light' ? '白日模式' : '暗夜模式'}，点击切换`;
  el.btnThemeToggle.title = label;
}

function showToast(msg, ms = 2200) {
  el.toast.textContent = msg;
  el.toast.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.toast.classList.add('hidden');
  }, ms);
}

async function callTool(name, args = {}) {
  if (!ui.connected) {
    showToast('当前处于离线预览模式');
    return null;
  }
  const res = await app.callServerTool({ name, arguments: args });
  return res?.structuredContent || null;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Camera & Dot-Grid Sync
function centerCamera(scale = 1) {
  const rect = el.stage.getBoundingClientRect();
  ui.camera.x = rect.width / 2;
  ui.camera.y = rect.height / 2 - 14;
  ui.camera.scale = scale;
  applyCameraTransform();
}

function applyCameraTransform() {
  const { x, y, scale } = ui.camera;
  el.viewport.setAttribute('transform', `translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${scale.toFixed(3)})`);
  const spacing = Math.max(12, 24 * scale);
  el.dotGrid.style.backgroundSize = `${spacing.toFixed(1)}px ${spacing.toFixed(1)}px`;
  el.dotGrid.style.backgroundPosition = `${(x % spacing).toFixed(1)}px ${(y % spacing).toFixed(1)}px`;
}

function fitGraphToView() {
  const rect = el.stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return;

  let minX = -210;
  let maxX = 210;
  let minY = -210;
  let maxY = 210;

  for (const node of ui.state.nodes) {
    if (node.status !== 'active') continue;
    const pos = ui.nodePositions.get(node.id);
    if (!pos) continue;
    minX = Math.min(minX, pos.x - 95);
    maxX = Math.max(maxX, pos.x + 95);
    minY = Math.min(minY, pos.y - 35);
    maxY = Math.max(maxY, pos.y + 35);
  }

  const contentW = Math.max(380, maxX - minX);
  const contentH = Math.max(360, maxY - minY);
  const availW = Math.max(260, rect.width - 80);
  const availH = Math.max(260, rect.height - 165);
  const scale = Math.max(0.42, Math.min(1.15, Math.min(availW / contentW, availH / contentH)));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  ui.camera.scale = scale;
  ui.camera.x = rect.width / 2 - cx * scale;
  ui.camera.y = rect.height / 2 - cy * scale - 10;
  applyCameraTransform();
}

function getNodeScope(node) {
  return node?.scope || (node?.workspace ? 'project' : 'global');
}

function getVisibleActiveNodes({ ignoreCategoryFilter = false } = {}) {
  return ui.state.nodes.filter((n) => {
    if (n.status !== 'active') return false;
    if (!ignoreCategoryFilter && !ui.visibleCategories.has(n.category)) return false;
    const sc = getNodeScope(n);
    if (ui.scopeFilter === 'global') return sc === 'global';
    if (ui.scopeFilter === 'project') {
      if (sc !== 'project') return false;
      if (ui.selectedProjectPath) {
        return (n.workspace || '').toLowerCase() === ui.selectedProjectPath.toLowerCase();
      }
      return true;
    }
    return true;
  });
}

function syncFilterControls() {
  el.colorFilterGroup.querySelectorAll('.mg-color-chip').forEach((chip) => {
    chip.classList.toggle('is-on', ui.visibleCategories.has(chip.dataset.cat));
  });
  const modeText =
    ui.edgeMode === 'focus' ? '连线: 仅焦点' : ui.edgeMode === 'hidden' ? '连线: 隐藏' : '连线: 全部';
  el.edgeModeLabel.textContent = modeText;
  el.btnEdgeMode.classList.toggle('is-focus', ui.edgeMode === 'focus');
  el.btnEdgeMode.classList.toggle('is-off', ui.edgeMode === 'hidden');

  const hasCustomFilter = ui.visibleCategories.size < 4 || ui.edgeMode !== 'focus';
  el.btnResetFilters.classList.toggle('hidden', !hasCustomFilter);
}

function getTargetProjectPath() {
  if (ui.selectedProjectPath) return ui.selectedProjectPath;
  if (ui.workspace) return ui.workspace;
  const projects = ui.state.sync?.projects || [];
  return projects[0]?.path || '';
}

function getProjectLabel(wsPath) {
  if (!wsPath) return '';
  const projects = ui.state.sync?.projects || [];
  const found = projects.find((p) => p.path.toLowerCase() === wsPath.toLowerCase());
  if (found) return found.name;
  return wsPath.split(/[\\/]/).filter(Boolean).pop() || wsPath;
}

function syncScopeControls() {
  const sc = ui.state.scopeCounts || { global: 0, project: 0 };
  el.scopeCountAll.textContent = String(ui.state.totalActive || 0);
  el.scopeCountGlobal.textContent = String(sc.global || 0);
  el.scopeCountProject.textContent = String(sc.project || 0);

  el.scopeSwitcher.querySelectorAll('.mg-scope-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.scope === ui.scopeFilter);
  });

  // Populate registered Antigravity projects dropdown
  const projects = ui.state.sync?.projects || [];
  const projCounts = ui.state.projectCounts || {};
  const prevFilter = ui.selectedProjectPath;
  el.projectFilterSelect.innerHTML =
    `<option value="">全部项目 (${projects.length})</option>` +
    projects
      .map((p) => {
        const cnt = projCounts[p.path.toLowerCase()] || 0;
        return `<option value="${escapeHtml(p.path)}">${escapeHtml(p.name)} (${cnt})</option>`;
      })
      .join('');
  el.projectFilterSelect.value = prevFilter;
  el.projectFilterSelect.classList.toggle('hidden', ui.scopeFilter !== 'project');

  // Update bottom input bar scope chip
  if (ui.inputScope === 'project') {
    const targetPath = getTargetProjectPath();
    const label = targetPath ? getProjectLabel(targetPath) : '选择项目';
    el.btnInputScope.textContent = `项目: ${label.slice(0, 10)}`;
    el.btnInputScope.classList.remove('is-global');
    el.btnInputScope.classList.add('is-project');
  } else {
    el.btnInputScope.textContent = '全局';
    el.btnInputScope.classList.remove('is-project');
    el.btnInputScope.classList.add('is-global');
  }

  // Update sync pill label
  const syncOn = ui.state.config?.nativeSync?.enabled !== false && ui.state.config?.enabled !== false;
  el.syncLabel.textContent = syncOn ? '已双向打通' : '同步暂停';
}

// Measure exact visual pill dimensions so layout & rendering stay 100% in sync
function getNodeMetrics(node) {
  const titleDisplay = node.title.length > 15 ? `${node.title.slice(0, 14)}…` : node.title;
  // Estimate visual width accounting for CJK (~12.2px) vs ASCII (~7.2px)
  let textW = 0;
  for (const ch of titleDisplay) {
    textW += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 12.2 : 7.4;
  }
  const width = Math.max(106, Math.min(204, Math.ceil(36 + textW)));
  const hasSub = Boolean(node.workspace || (node.entities && node.entities.length > 0) || node.source === 'native_md');
  const height = hasSub ? 44 : 32;
  return { titleDisplay, width, height, hasSub };
}

function getHubPosition(hub, totalActive) {
  const scale = totalActive >= 12 ? 1.14 : totalActive >= 6 ? 1.06 : 1;
  return {
    x: Math.round(hub.x * scale),
    y: Math.round(hub.y * scale),
  };
}

// Box-aware multi-node anti-overlap layout + iterative AABB collision relaxation
function computeNodeLayout() {
  const activeNodes = getVisibleActiveNodes();
  const totalActive = activeNodes.length;
  const byCat = { workflow: [], user: [], project: [], correction: [] };
  for (const n of activeNodes) {
    if (byCat[n.category]) byCat[n.category].push(n);
  }

  const metricsMap = new Map();
  for (const n of activeNodes) {
    metricsMap.set(n.id, getNodeMetrics(n));
  }

  // 1. Initial sector-aware placement (vertical stacks for left/right hubs, wide staggered fans for top/bottom)
  for (const hub of HUB_SPECS) {
    const list = byCat[hub.id] || [];
    const total = list.length;
    if (total === 0) continue;

    const hPos = getHubPosition(hub, totalActive);
    const isHorizontalHub = hub.id === 'user' || hub.id === 'project';

    list.forEach((node, idx) => {
      const existing = ui.nodePositions.get(node.id);
      if (existing?.manual) return;

      const m = metricsMap.get(node.id);
      let x;
      let y;

      if (isHorizontalHub) {
        // Left (user) / Right (project): stack cleanly into outward columns with comfortable vertical spacing
        const dir = hub.id === 'project' ? 1 : -1;
        const maxPerCol = 5;
        const col = Math.floor(idx / maxPerCol);
        const row = idx % maxPerCol;
        const countInCol = Math.min(maxPerCol, total - col * maxPerCol);
        const rowSpacing = 62;
        const yOffset = (row - (countInCol - 1) / 2) * rowSpacing;
        // Slight outward arch so outer nodes bow gracefully away from top/bottom hubs
        const archX = Math.abs(yOffset) * 0.14;
        x = hPos.x + dir * (145 + m.width * 0.35 + col * 215 + archX);
        y = hPos.y + yOffset;
      } else {
        // Top (workflow) / Bottom (correction): spread into staggered horizontal rows fanning outward
        const dirY = hub.id === 'correction' ? 1 : -1;
        const maxPerRow = 3;
        const row = Math.floor(idx / maxPerRow);
        const col = idx % maxPerRow;
        const countInRow = Math.min(maxPerRow, total - row * maxPerRow);
        const colSpacing = 198;
        const xOffset = (col - (countInRow - 1) / 2) * colSpacing;
        const archY = Math.abs(xOffset) * 0.12;
        x = hPos.x + xOffset;
        y = hPos.y + dirY * (108 + row * 68 + archY);
      }

      ui.nodePositions.set(node.id, { x, y, manual: false });
    });
  }

  // 2. Iterative AABB collision & obstacle relaxation (64 passes, <2ms, guaranteed zero overlap)
  const obstacles = [
    { x: 0, y: 0, hw: 54, hh: 54 }, // Center core chip
    ...HUB_SPECS.map((h) => {
      const hp = getHubPosition(h, totalActive);
      return { x: hp.x, y: hp.y, hw: 54, hh: 54 };
    }),
  ];

  const padX = 16;
  const padY = 14;
  const items = activeNodes.map((n) => {
    const pos = ui.nodePositions.get(n.id);
    const m = metricsMap.get(n.id);
    const hp = getHubPosition(HUB_BY_ID[n.category] || HUB_SPECS[1], totalActive);
    return {
      node: n,
      pos,
      hw: m.width / 2 + padX,
      hh: m.height / 2 + padY,
      hubX: hp.x,
      hubY: hp.y,
    };
  });

  for (let iter = 0; iter < 64; iter++) {
    let anyMoved = false;

    // A. Pairwise memory pill AABB separation
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const dx = b.pos.x - a.pos.x;
        const dy = b.pos.y - a.pos.y;
        const overlapX = a.hw + b.hw - Math.abs(dx);
        const overlapY = a.hh + b.hh - Math.abs(dy);

        if (overlapX > 0 && overlapY > 0) {
          anyMoved = true;
          // Push along minimum penetration axis
          let pushX = 0;
          let pushY = 0;
          if (overlapX < overlapY) {
            const sign = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
            pushX = sign * (overlapX * 0.54 + 0.5);
          } else {
            const sign = dy === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dy);
            pushY = sign * (overlapY * 0.54 + 0.5);
          }

          if (!a.pos.manual && !b.pos.manual) {
            a.pos.x -= pushX;
            a.pos.y -= pushY;
            b.pos.x += pushX;
            b.pos.y += pushY;
          } else if (!a.pos.manual) {
            a.pos.x -= pushX * 2;
            a.pos.y -= pushY * 2;
          } else if (!b.pos.manual) {
            b.pos.x += pushX * 2;
            b.pos.y += pushY * 2;
          }
        }
      }
    }

    // B. Obstacle avoidance (never overlap center core or any of the 4 category hubs)
    for (const item of items) {
      if (item.pos.manual) continue;
      for (const obs of obstacles) {
        const dx = item.pos.x - obs.x;
        const dy = item.pos.y - obs.y;
        const overlapX = item.hw + obs.hw - Math.abs(dx);
        const overlapY = item.hh + obs.hh - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          anyMoved = true;
          if (overlapX < overlapY) {
            const sign = dx === 0 ? Math.sign(item.hubX || 1) : Math.sign(dx);
            item.pos.x += sign * (overlapX + 2);
          } else {
            const sign = dy === 0 ? Math.sign(item.hubY || 1) : Math.sign(dy);
            item.pos.y += sign * (overlapY + 2);
          }
        }
      }
    }

    if (!anyMoved) break;
  }
}

// Render Original MemGraph Center Emblem: Neural Prism Constellation Core
function renderCoreNode() {
  el.layerCore.innerHTML = '';
  const enabled = Boolean(ui.state.config.enabled);
  const gradRef = enabled ? 'url(#prismGrad)' : 'url(#prismGradOff)';
  const g = svgEl('g', { class: 'mg-core-group' });

  // Soft radial atmosphere halo
  g.appendChild(svgEl('circle', { cx: 0, cy: 0, r: 64, fill: 'url(#coreGlow)', opacity: enabled ? '1' : '0.25' }));

  // Outer fine dashed constellation orbit
  g.appendChild(
    svgEl('circle', {
      cx: 0,
      cy: 0,
      r: 39,
      fill: 'none',
      stroke: 'var(--mg-core-ring-outer)',
      'stroke-width': 1.15,
      'stroke-dasharray': '3 4.5',
    })
  );

  // Inner luminous circular bezel
  g.appendChild(
    svgEl('circle', {
      cx: 0,
      cy: 0,
      r: 31,
      fill: 'var(--mg-core-fill)',
      stroke: 'var(--mg-core-ring)',
      'stroke-width': 1.35,
    })
  );

  // 4 Cardinal micro-synapses colored by the 4 knowledge hubs
  const synapses = [
    { x: 0, y: -31, color: 'var(--mg-cat-workflow)' },
    { x: -31, y: 0, color: 'var(--mg-cat-user)' },
    { x: 31, y: 0, color: 'var(--mg-cat-project)' },
    { x: 0, y: 31, color: 'var(--mg-cat-correction)' },
  ];
  for (const s of synapses) {
    g.appendChild(
      svgEl('circle', {
        cx: s.x,
        cy: s.y,
        r: 2.8,
        fill: enabled ? s.color : '#64748b',
      })
    );
  }

  // Faceted hexagonal Neural Prism crystal
  g.appendChild(
    svgEl('polygon', {
      points: '0,-20 17.3,-10 17.3,10 0,20 -17.3,10 -17.3,-10',
      fill: 'var(--mg-core-fill)',
      stroke: gradRef,
      'stroke-width': 1.9,
      'stroke-linejoin': 'round',
    })
  );

  // Internal crystal facet lines converging to nucleus
  g.appendChild(
    svgEl('path', {
      d: 'M 0 -20 L 0 0 M 17.3 -10 L 0 0 M -17.3 -10 L 0 0 M 0 0 L 0 20',
      stroke: gradRef,
      'stroke-opacity': enabled ? '0.52' : '0.28',
      'stroke-width': 1.2,
    })
  );

  // Luminous pulsing neural nucleus
  const nuc = svgEl('g', { class: `mg-core-nucleus${enabled ? ' is-active' : ''}` });
  nuc.appendChild(svgEl('circle', { cx: 0, cy: 0, r: 5.2, fill: gradRef }));
  nuc.appendChild(svgEl('circle', { cx: 0, cy: 0, r: 2.1, fill: 'var(--mg-core-dot)', opacity: enabled ? '0.95' : '0.45' }));
  g.appendChild(nuc);

  g.style.cursor = 'pointer';
  g.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.focusedCategory = null;
    ui.selectedNodeId = null;
    closeDrawer();
    fitGraphToView();
    renderGraph();
  });

  el.layerCore.appendChild(g);
}

function buildHubIcon(id) {
  const g = svgEl('g', {
    transform: 'translate(-8, -22) scale(0.68)',
    fill: 'none',
    stroke: 'var(--mg-hub-icon)',
    'stroke-width': 1.9,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
  });
  if (id === 'workflow') {
    g.appendChild(svgEl('circle', { cx: 6, cy: 18, r: 3 }));
    g.appendChild(svgEl('circle', { cx: 18, cy: 6, r: 3 }));
    g.appendChild(svgEl('path', { d: 'M18 9a9 9 0 0 1-9 9' }));
    g.appendChild(svgEl('path', { d: 'M6 15V6' }));
    g.appendChild(svgEl('circle', { cx: 6, cy: 6, r: 2 }));
  } else if (id === 'user') {
    g.appendChild(svgEl('path', { d: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2' }));
    g.appendChild(svgEl('circle', { cx: 12, cy: 7, r: 4 }));
  } else if (id === 'project') {
    g.appendChild(svgEl('path', { d: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z' }));
  } else {
    g.appendChild(svgEl('rect', { x: 3, y: 4, width: 18, height: 15, rx: 2.5 }));
    g.appendChild(svgEl('path', { d: 'M8 10h8' }));
    g.appendChild(svgEl('path', { d: 'M8 14h5' }));
  }
  return g;
}

function organicCurvePath(x1, y1, x2, y2, bend = 16) {
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * bend;
  const ny = (dx / len) * bend;
  return `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${(mx + nx).toFixed(1)} ${(my + ny).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}

function renderGraph() {
  computeNodeLayout();
  renderCoreNode();

  el.layerHubLinks.innerHTML = '';
  el.layerSemanticEdges.innerHTML = '';
  el.layerMemoryNodes.innerHTML = '';
  el.layerHubs.innerHTML = '';

  const activeNodes = getVisibleActiveNodes();
  const visibleCatCounts = { workflow: 0, user: 0, project: 0, correction: 0 };
  for (const n of activeNodes) {
    if (visibleCatCounts[n.category] !== undefined) visibleCatCounts[n.category]++;
  }
  el.emptyHint.classList.toggle('hidden', activeNodes.length > 0);
  if (activeNodes.length === 0) {
    el.emptyHint.textContent =
      ui.scopeFilter === 'project'
        ? '当前项目 Memory 暂无记忆，可在下方输入框直接记录（自动同步至 .agents/rules/memgraph-project.md）'
        : ui.scopeFilter === 'global'
        ? '全局 Memory 暂无记忆，可在下方输入框直接记录（自动同步至 ~/.gemini/config/rules/memgraph-global.md）'
        : '在下方输入框用一句话记录全局或项目记忆，图谱将自动生长并与 Antigravity 原生规则双向同步';
  }

  const activeById = new Map(activeNodes.map((n) => [n.id, n]));
  const hasSearch = Boolean(ui.searchResult && ui.searchResult.matchedIds.size > 0);
  const activeFocusId = ui.hoveredNodeId || ui.selectedNodeId;

  // 1. Center -> 4 Category Hub curved links & Hub circles
  const allScopeNodes = getVisibleActiveNodes({ ignoreCategoryFilter: true });
  const scopeCatCounts = { workflow: 0, user: 0, project: 0, correction: 0 };
  for (const n of allScopeNodes) {
    if (scopeCatCounts[n.category] !== undefined) scopeCatCounts[n.category]++;
  }

  const hubPosMap = {};
  HUB_SPECS.forEach((hub, idx) => {
    const hp = getHubPosition(hub, activeNodes.length);
    hubPosMap[hub.id] = hp;
    const isCatEnabled = ui.visibleCategories.has(hub.id);
    const bend = idx % 2 === 0 ? 11 : -11;
    const hubLink = svgEl('path', {
      d: organicCurvePath(0, 0, hp.x, hp.y, bend),
      class: `mg-hub-link${ui.focusedCategory === hub.id ? ' is-highlighted' : ''}`,
      opacity: isCatEnabled ? '1' : '0.25',
    });
    el.layerHubLinks.appendChild(hubLink);

    const hg = svgEl('g', {
      class: `mg-hub-group${ui.focusedCategory === hub.id ? ' is-focused' : ''}`,
      transform: `translate(${hp.x}, ${hp.y})`,
      opacity: isCatEnabled ? '1' : '0.35',
    });

    hg.appendChild(svgEl('circle', { cx: 0, cy: 0, r: 36, class: 'mg-hub-circle' }));
    hg.appendChild(buildHubIcon(hub.id));

    const lbl = svgEl('text', { x: 0, y: 8, class: 'mg-hub-label' });
    lbl.textContent = hub.label;
    hg.appendChild(lbl);

    const cnt = svgEl('text', { x: 0, y: 23, class: 'mg-hub-count' });
    cnt.textContent = String(scopeCatCounts[hub.id] ?? 0);
    hg.appendChild(cnt);

    hg.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!ui.visibleCategories.has(hub.id)) {
        ui.visibleCategories.add(hub.id);
        syncFilterControls();
      } else {
        ui.focusedCategory = ui.focusedCategory === hub.id ? null : hub.id;
      }
      renderGraph();
    });

    el.layerHubs.appendChild(hg);
  });

  // 2. Hub -> Memory Leaf links
  for (const node of activeNodes) {
    const hp = hubPosMap[node.category];
    const pos = ui.nodePositions.get(node.id);
    if (!hp || !pos) continue;

    const dimmedByCat = ui.focusedCategory && ui.focusedCategory !== node.category;
    const dimmedBySearch = hasSearch && !ui.searchResult.matchedIds.has(node.id);
    const link = svgEl('path', {
      d: organicCurvePath(hp.x, hp.y, pos.x, pos.y, 12),
      class: 'mg-leaf-link',
      opacity: dimmedByCat || dimmedBySearch ? '0.16' : '0.82',
    });
    el.layerHubLinks.appendChild(link);
  }

  // 3. Semantic Graph RAG Edges between Memory Nodes (respects edgeMode: all / focus / hidden)
  const denseGraph = ui.state.edges.length > 10;
  if (ui.edgeMode !== 'hidden') {
    for (const edge of ui.state.edges) {
      const sPos = ui.nodePositions.get(edge.source);
      const tPos = ui.nodePositions.get(edge.target);
      if (!sPos || !tPos || !activeById.has(edge.source) || !activeById.has(edge.target)) continue;

      const isSearchEdge = hasSearch && ui.searchResult.edgeIds.has(edge.id);
      const isIncident = activeFocusId && (edge.source === activeFocusId || edge.target === activeFocusId);
      const isHighlighted = isSearchEdge || isIncident;
      const dimmed =
        (hasSearch && !isSearchEdge) ||
        (ui.focusedCategory &&
          activeById.get(edge.source)?.category !== ui.focusedCategory &&
          activeById.get(edge.target)?.category !== ui.focusedCategory);

      const pathD = organicCurvePath(sPos.x, sPos.y, tPos.x, tPos.y, 20);
      const cls = [
        'mg-semantic-edge',
        edge.relation === 'overrides' ? 'is-overrides' : '',
        isHighlighted ? 'is-highlighted' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const defaultOpacity = ui.edgeMode === 'focus' ? '0' : denseGraph ? '0.32' : '0.78';
      const edgePath = svgEl('path', {
        d: pathD,
        class: cls,
        'data-edge-source': edge.source,
        'data-edge-target': edge.target,
        opacity: isHighlighted ? '1' : dimmed ? (ui.edgeMode === 'focus' ? '0' : '0.10') : defaultOpacity,
        'marker-end': isHighlighted ? 'url(#arrowHead)' : '',
      });
      el.layerSemanticEdges.appendChild(edgePath);

      const labelText = edge.label || RELATION_LABELS[edge.relation] || edge.relation;
      if (labelText) {
        const mx = (sPos.x + tPos.x) / 2;
        const my = (sPos.y + tPos.y) / 2 - 6;
        const txt = svgEl('text', {
          x: mx.toFixed(1),
          y: my.toFixed(1),
          'data-edge-source': edge.source,
          'data-edge-target': edge.target,
          class: `mg-edge-label${isHighlighted ? ' is-visible' : ''}`,
        });
        txt.textContent = labelText;
        el.layerSemanticEdges.appendChild(txt);
      }
    }
  }

  // 4. Memory Leaf Nodes
  for (const node of activeNodes) {
    const pos = ui.nodePositions.get(node.id);
    const hub = HUB_BY_ID[node.category] || HUB_SPECS[1];
    if (!pos) continue;

    const { titleDisplay, width, height, hasSub } = getNodeMetrics(node);

    const searchInfo = hasSearch ? ui.searchResult.scores[node.id] : null;
    const isMatchedSeed = Boolean(searchInfo && searchInfo.hop === 0);
    const isHopNeighbor = Boolean(searchInfo && searchInfo.hop > 0);
    const isDimmed =
      (hasSearch && !searchInfo) ||
      (ui.focusedCategory && ui.focusedCategory !== node.category);

    const nodeScope = getNodeScope(node);
    const classes = [
      'mg-mem-node',
      nodeScope === 'project' ? 'is-project-scope' : '',
      ui.selectedNodeId === node.id ? 'is-selected' : '',
      isMatchedSeed ? 'is-matched' : '',
      isHopNeighbor ? 'is-hop-neighbor' : '',
      isDimmed ? 'is-dimmed' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const ng = svgEl('g', {
      class: classes,
      'data-node-id': node.id,
      transform: `translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`,
    });

    ng.appendChild(
      svgEl('rect', {
        x: (-width / 2).toFixed(1),
        y: (-height / 2).toFixed(1),
        width: width.toFixed(1),
        height,
        rx: 10,
        class: 'mg-mem-pill',
      })
    );

    ng.appendChild(
      svgEl('circle', {
        cx: (-width / 2 + 13).toFixed(1),
        cy: hasSub ? -5 : 0,
        r: 3.6,
        fill: hub.color,
      })
    );

    const titleEl = svgEl('text', {
      x: (-width / 2 + 23).toFixed(1),
      y: hasSub ? -1 : 4,
      class: 'mg-mem-title',
    });
    titleEl.textContent = titleDisplay;
    ng.appendChild(titleEl);

    if (hasSub) {
      const subParts = [];
      if (nodeScope === 'project' && node.workspace) {
        subParts.push(`项目:${getProjectLabel(node.workspace)}`);
      } else if (node.source === 'native_md') {
        subParts.push('原生MD');
      } else {
        subParts.push('全局');
      }
      if (node.entities && node.entities.length > 0) {
        subParts.push(node.entities[0]);
      }
      const subText = subParts.join(' · ');
      const subEl = svgEl('text', {
        x: (-width / 2 + 23).toFixed(1),
        y: 13,
        class: 'mg-mem-sub',
      });
      subEl.textContent = subText.length > 18 ? `${subText.slice(0, 17)}…` : subText;
      ng.appendChild(subEl);
    }

    // Lightweight hover preview & edge highlight (NEVER rebuild SVG DOM on hover!)
    ng.addEventListener('mouseenter', (ev) => {
      if (activeNodeDrag) return;
      ui.hoveredNodeId = node.id;
      updateEdgeHighlights(node.id);
      showNodeTooltip(node, ev);
    });
    ng.addEventListener('mousemove', (ev) => {
      if (activeNodeDrag) {
        hideNodeTooltip();
        return;
      }
      positionTooltip(ev);
    });
    ng.addEventListener('mouseleave', () => {
      if (ui.hoveredNodeId === node.id) {
        ui.hoveredNodeId = null;
        updateEdgeHighlights(ui.selectedNodeId);
      }
      hideNodeTooltip();
    });

    // Leak-proof click vs drag state machine
    ng.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      hideNodeTooltip();
      startNodePointerInteraction(node, ng, pos, e);
    });

    el.layerMemoryNodes.appendChild(ng);
  }
}

// Lightweight class-only edge highlighting (no DOM tear-down on hover)
function updateEdgeHighlights(focusId) {
  if (ui.edgeMode === 'hidden') return;
  const denseGraph = ui.state.edges.length > 10;
  el.layerSemanticEdges.querySelectorAll('.mg-semantic-edge').forEach((pathEl) => {
    const incident =
      focusId && (pathEl.dataset.edgeSource === focusId || pathEl.dataset.edgeTarget === focusId);
    pathEl.classList.toggle('is-highlighted', Boolean(incident));
    pathEl.setAttribute('marker-end', incident ? 'url(#arrowHead)' : '');
    if (focusId) {
      pathEl.setAttribute('opacity', incident ? '1' : ui.edgeMode === 'focus' ? '0' : '0.12');
    } else {
      pathEl.setAttribute('opacity', ui.edgeMode === 'focus' ? '0' : denseGraph ? '0.32' : '0.78');
    }
  });
  el.layerSemanticEdges.querySelectorAll('.mg-edge-label').forEach((lblEl) => {
    const incident =
      focusId && (lblEl.dataset.edgeSource === focusId || lblEl.dataset.edgeTarget === focusId);
    lblEl.classList.toggle('is-visible', Boolean(incident));
  });
}

function showNodeTooltip(node, ev) {
  if (ui.selectedNodeId === node.id && !el.drawer.classList.contains('hidden')) {
    hideNodeTooltip();
    return;
  }
  const hub = HUB_BY_ID[node.category] || HUB_SPECS[1];
  const sc = getNodeScope(node);
  el.tooltipBadge.textContent = hub.label;
  el.tooltipBadge.style.color = hub.color;
  el.tooltipScope.textContent =
    sc === 'project' && node.workspace ? `项目: ${getProjectLabel(node.workspace)}` : '全局 Memory';
  el.tooltipTitle.textContent = node.title || '';
  el.tooltipBody.textContent = node.content || '';
  el.tooltip.classList.remove('hidden');
  positionTooltip(ev);
}

function positionTooltip(ev) {
  if (el.tooltip.classList.contains('hidden')) return;
  const stageRect = el.stage.getBoundingClientRect();
  const tipW = el.tooltip.offsetWidth || 280;
  const tipH = el.tooltip.offsetHeight || 120;
  let left = ev.clientX - stageRect.left + 16;
  let top = ev.clientY - stageRect.top + 16;
  if (left + tipW > stageRect.width - 16) left = ev.clientX - stageRect.left - tipW - 14;
  if (top + tipH > stageRect.height - 92) top = ev.clientY - stageRect.top - tipH - 14;
  el.tooltip.style.left = `${Math.max(12, left)}px`;
  el.tooltip.style.top = `${Math.max(54, top)}px`;
}

function hideNodeTooltip() {
  el.tooltip.classList.add('hidden');
}

// Single global drag state machine: impossible to get stuck/magnetized to cursor
let activeNodeDrag = null;

function cancelActiveNodeDrag({ revert = false } = {}) {
  if (!activeNodeDrag) return;
  const d = activeNodeDrag;
  activeNodeDrag = null;
  if (d.ng) d.ng.classList.remove('is-dragging');
  if (revert && d.moved) {
    ui.nodePositions.set(d.node.id, { x: d.origX, y: d.origY, manual: d.wasManual });
    renderGraph();
  }
}

function startNodePointerInteraction(node, ng, pos, e) {
  cancelActiveNodeDrag();
  activeNodeDrag = {
    node,
    ng,
    startX: e.clientX,
    startY: e.clientY,
    origX: pos.x,
    origY: pos.y,
    wasManual: Boolean(pos.manual),
    moved: false,
  };
}

window.addEventListener('pointermove', (ev) => {
  if (!activeNodeDrag) return;
  // Critical safety guard: if mouse button was already released anywhere (even outside iframe), release immediately!
  if ((ev.buttons & 1) === 0) {
    const d = activeNodeDrag;
    activeNodeDrag = null;
    if (d.ng) d.ng.classList.remove('is-dragging');
    if (d.moved) renderGraph();
    return;
  }

  const dxScreen = ev.clientX - activeNodeDrag.startX;
  const dyScreen = ev.clientY - activeNodeDrag.startY;
  if (!activeNodeDrag.moved && Math.hypot(dxScreen, dyScreen) > 8) {
    activeNodeDrag.moved = true;
    activeNodeDrag.ng.classList.add('is-dragging');
  }

  if (activeNodeDrag.moved) {
    const nextX = activeNodeDrag.origX + dxScreen / ui.camera.scale;
    const nextY = activeNodeDrag.origY + dyScreen / ui.camera.scale;
    ui.nodePositions.set(activeNodeDrag.node.id, { x: nextX, y: nextY, manual: true });
    // Smooth GPU transform update without destroying SVG DOM
    activeNodeDrag.ng.setAttribute('transform', `translate(${nextX.toFixed(1)}, ${nextY.toFixed(1)})`);
  }
});

window.addEventListener('pointerup', () => {
  if (!activeNodeDrag) return;
  const d = activeNodeDrag;
  activeNodeDrag = null;
  if (d.ng) d.ng.classList.remove('is-dragging');

  if (d.moved) {
    // Re-sync connected edges once on drop
    renderGraph();
  } else {
    // Crisp single-click: toggle detail panel
    if (ui.selectedNodeId === d.node.id && !el.drawer.classList.contains('hidden')) {
      closeDrawer();
      renderGraph();
    } else {
      openDrawer(d.node.id);
    }
  }
});

window.addEventListener('pointercancel', () => cancelActiveNodeDrag({ revert: false }));
window.addEventListener('blur', () => {
  cancelActiveNodeDrag({ revert: false });
  if (panState) {
    panState = null;
    el.stage.classList.remove('is-panning');
  }
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (activeNodeDrag) {
      cancelActiveNodeDrag({ revert: true });
      showToast('已取消拖动');
      return;
    }
    if (!el.settingsModal.classList.contains('hidden')) {
      closeSettings();
      return;
    }
    if (!el.drawer.classList.contains('hidden')) {
      closeDrawer();
      renderGraph();
      return;
    }
    if (ui.focusedCategory) {
      ui.focusedCategory = null;
      renderGraph();
    }
  }
});

// Render List View
function renderListView() {
  const scopedNodes = getVisibleActiveNodes();
  const counts = { workflow: 0, user: 0, project: 0, correction: 0 };
  for (const n of scopedNodes) {
    if (counts[n.category] !== undefined) counts[n.category]++;
  }
  document.getElementById('tab-count-all').textContent = String(scopedNodes.length);
  document.getElementById('tab-count-workflow').textContent = String(counts.workflow);
  document.getElementById('tab-count-user').textContent = String(counts.user);
  document.getElementById('tab-count-project').textContent = String(counts.project);
  document.getElementById('tab-count-correction').textContent = String(counts.correction);

  const q = ui.listQuery.trim().toLowerCase();
  const filtered = scopedNodes.filter((n) => {
    if (ui.listCategory !== 'all' && n.category !== ui.listCategory) return false;
    if (!q) return true;
    return (
      n.title.toLowerCase().includes(q) ||
      n.content.toLowerCase().includes(q) ||
      (n.workspace || '').toLowerCase().includes(q) ||
      (n.entities || []).some((e) => e.toLowerCase().includes(q))
    );
  });

  if (filtered.length === 0) {
    el.listCards.innerHTML = `<div style="grid-column:1/-1;text-align:center;color:var(--mg-text-dim);padding:48px 16px;">暂无符合条件的记忆节点，可在下方输入框用一句话快速添加。</div>`;
    return;
  }

  el.listCards.innerHTML = filtered
    .map((n) => {
      const hub = HUB_BY_ID[n.category] || HUB_SPECS[1];
      const sc = getNodeScope(n);
      const tags = (n.entities || [])
        .slice(0, 4)
        .map((t) => `<span class="mg-tag">${escapeHtml(t)}</span>`)
        .join('');
      const scopeTag =
        sc === 'project'
          ? `<span class="mg-tag" style="color:var(--mg-proj-text);background:var(--mg-proj-bg)">项目: ${escapeHtml(getProjectLabel(n.workspace))}</span>`
          : `<span class="mg-tag" style="color:var(--mg-global-text);background:var(--mg-global-bg)">全局 Memory</span>`;
      const nativeTag =
        n.source === 'native_md'
          ? `<span class="mg-tag" style="color:var(--mg-green-text);background:var(--mg-green-bg)">原生 MD</span>`
          : '';
      return `
        <article class="mg-card" data-id="${escapeHtml(n.id)}">
          <div class="mg-card-head">
            <span class="mg-card-title">${escapeHtml(n.title)}</span>
            <span class="mg-cat-pill" style="border-color:${hub.color};color:${hub.color}">${hub.label}</span>
          </div>
          <div class="mg-card-body">${escapeHtml(n.content)}</div>
          <div class="mg-card-tags">${scopeTag}${nativeTag}${tags}</div>
        </article>`;
    })
    .join('');

  el.listCards.querySelectorAll('.mg-card').forEach((card) => {
    card.addEventListener('click', () => openDrawer(card.dataset.id));
  });
}

// Detail Drawer (Read-First View + Toggleable Edit Form)
let drawerEditMode = false;

function setDrawerMode(isEdit) {
  drawerEditMode = Boolean(isEdit);
  el.drawerReadBody.classList.toggle('hidden', drawerEditMode);
  el.drawerEditBody.classList.toggle('hidden', !drawerEditMode);
  el.btnToggleEdit.textContent = drawerEditMode ? '返回阅读' : '编辑';
  el.btnOpenEdit.classList.toggle('hidden', drawerEditMode);
  el.btnSaveNode.classList.toggle('hidden', !drawerEditMode);
  el.btnCancelEdit.classList.toggle('hidden', !drawerEditMode);
}

function openDrawer(nodeId, { edit = false } = {}) {
  const node = ui.state.nodes.find((n) => n.id === nodeId);
  if (!node) return;
  closeInboxDrawer();
  ui.selectedNodeId = nodeId;
  hideNodeTooltip();
  const hub = HUB_BY_ID[node.category] || HUB_SPECS[1];
  const nodeScope = getNodeScope(node);

  el.drawerCatDot.style.background = hub.color;
  el.drawerHeading.textContent = `${nodeScope === 'project' ? '项目 Memory' : '全局 Memory'} · ${hub.label}`;

  renderDrawerConflictBanner(nodeId);

  // Populate Read View
  const scopeBadge =
    nodeScope === 'project' && node.workspace
      ? `<span class="mg-tag" style="color:var(--mg-proj-text);background:var(--mg-proj-bg)">项目: ${escapeHtml(getProjectLabel(node.workspace))}</span>`
      : `<span class="mg-tag" style="color:var(--mg-global-text);background:var(--mg-global-bg)">全局 Memory</span>`;
  const catBadge = `<span class="mg-tag" style="color:${hub.color};border:1px solid ${hub.color}">${hub.label}</span>`;
  const impBadge = `<span class="mg-tag">重要度 ${node.importance || 3}/5</span>`;
  const originBadge =
    node.source === 'native_md'
      ? `<span class="mg-tag" style="color:var(--mg-green-text);background:var(--mg-green-bg)">原生 MD</span>`
      : '';
  el.readBadges.innerHTML = `${scopeBadge}${catBadge}${impBadge}${originBadge}`;
  el.readTitle.textContent = node.title || '';
  el.readContent.textContent = node.content || '';

  const ents = node.entities || [];
  el.readEntitiesWrap.classList.toggle('hidden', ents.length === 0);
  el.readEntities.innerHTML = ents.map((t) => `<span class="mg-tag"># ${escapeHtml(t)}</span>`).join('');

  // Populate Edit Form
  el.editTitle.value = node.title || '';
  el.editCategory.value = node.category || 'user';
  el.editImportance.value = String(node.importance || 3);
  el.editContent.value = node.content || '';
  el.editEntities.value = ents.join(', ');
  el.editScope.value = nodeScope;
  el.editWorkspace.value = node.workspace || '';

  const projects = ui.state.sync?.projects || [];
  el.editProjectSelect.innerHTML =
    '<option value="">（全局 / 手动填写路径）</option>' +
    projects
      .map((p) => `<option value="${escapeHtml(p.path)}">${escapeHtml(p.name)}</option>`)
      .join('');
  el.editProjectSelect.value =
    projects.find((p) => p.path.toLowerCase() === (node.workspace || '').toLowerCase())?.path || '';
  el.editProjectSelect.disabled = nodeScope !== 'project';
  el.editWorkspace.disabled = nodeScope !== 'project';

  const syncFile =
    node.source === 'native_md' && node.originFile
      ? `原生来源文件（只读同步）：${node.originFile}`
      : nodeScope === 'project' && node.workspace
      ? `双向同步目标：${node.workspace}/.agents/rules/memgraph-project.md`
      : `双向同步目标：${ui.state.sync?.globalManagedPath || '~/.gemini/config/rules/memgraph-global.md'}`;
  el.drawerSyncPath.textContent = syncFile;

  const created = node.createdAt ? new Date(node.createdAt).toLocaleString() : '-';
  el.drawerMeta.textContent = `ID: ${node.id} · 来源: ${node.source || 'agent'} · 访问 ${
    node.accessCount || 0
  } 次 · 创建于 ${created}`;

  renderDrawerEdges(nodeId);

  // Capability-gated host actions
  el.btnAttachContext.classList.toggle('hidden', !ui.capabilities?.updateModelContext);
  el.btnSendChat.classList.toggle('hidden', !ui.capabilities?.message);

  setDrawerMode(edit);
  el.drawer.classList.remove('hidden');
  renderGraph();
}

function renderDrawerEdges(nodeId) {
  const nodeById = new Map(ui.state.nodes.map((n) => [n.id, n]));
  const incident = ui.state.edges.filter((e) => e.source === nodeId || e.target === nodeId);

  if (incident.length === 0) {
    el.drawerEdgesList.innerHTML = `<div class="mg-meta-line">暂无关联边，可在下方手动建立关系。</div>`;
  } else {
    el.drawerEdgesList.innerHTML = incident
      .map((e) => {
        const isOut = e.source === nodeId;
        const other = nodeById.get(isOut ? e.target : e.source);
        const rel = e.label || RELATION_LABELS[e.relation] || e.relation;
        const arrow = isOut ? `→ (${rel}) →` : `← (${rel}) ←`;
        const targetId = other?.id || '';
        return `
          <div class="mg-edge-item">
            <span>${arrow} <b class="${targetId ? 'mg-edge-jump' : ''}" data-jump-node="${escapeHtml(targetId)}">${escapeHtml(other?.title || '未知节点')}</b></span>
            <button type="button" class="mg-inline-icon" data-del-edge="${escapeHtml(e.id)}" title="断开关系">×</button>
          </div>`;
      })
      .join('');

    el.drawerEdgesList.querySelectorAll('[data-jump-node]').forEach((jumpEl) => {
      jumpEl.addEventListener('click', () => {
        if (jumpEl.dataset.jumpNode) openDrawer(jumpEl.dataset.jumpNode);
      });
    });

    el.drawerEdgesList.querySelectorAll('[data-del-edge]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const res = await callTool('app_manage_edge', {
          action: 'delete',
          edgeId: btn.dataset.delEdge,
        });
        if (res?.state) {
          applyState(res.state);
          renderDrawerEdges(nodeId);
          showToast('已删除图谱关系边');
        }
      });
    });
  }

  // Populate target selector
  const others = ui.state.nodes.filter((n) => n.id !== nodeId && n.status === 'active');
  el.edgeTargetSelect.innerHTML =
    others.length > 0
      ? others
          .map(
            (n) =>
              `<option value="${escapeHtml(n.id)}">[${HUB_BY_ID[n.category]?.label || ''}] ${escapeHtml(
                n.title
              )}</option>`
          )
          .join('')
      : '<option value="">无其他节点</option>';
}

function closeDrawer() {
  ui.selectedNodeId = null;
  el.drawer.classList.add('hidden');
}

function renderDrawerConflictBanner(nodeId) {
  const conflicts = (ui.activeConflicts.get(nodeId) || []).filter((c) =>
    ui.state.nodes.some((n) => n.id === c.targetId && n.status === 'active')
  );
  if (conflicts.length === 0) {
    ui.activeConflicts.delete(nodeId);
    el.drawerConflictBanner.classList.add('hidden');
    el.drawerConflictBanner.innerHTML = '';
    return;
  }

  const top = conflicts[0];
  el.drawerConflictBanner.classList.remove('hidden');
  el.drawerConflictBanner.innerHTML = `
    <div class="mg-conflict-banner-title">⚠️ ${escapeHtml(top.kindLabel || '疑似冲突')}：与旧记忆「${escapeHtml(
      top.targetTitle
    )}」可能冲突</div>
    <div>${escapeHtml((top.reasons || []).join(' · '))}</div>
    <div class="mg-conflict-banner-actions">
      <button type="button" class="mg-btn-primary mg-btn-sm" id="btn-banner-override">用本条覆盖旧记忆</button>
      <button type="button" class="mg-btn-secondary mg-btn-sm" id="btn-banner-jump">查看旧记忆</button>
      <button type="button" class="mg-btn-secondary mg-btn-sm" id="btn-banner-ignore">忽略</button>
    </div>
  `;

  el.drawerConflictBanner.querySelector('#btn-banner-override')?.addEventListener('click', async () => {
    const res = await callTool('app_override_existing', { sourceId: nodeId, targetId: top.targetId });
    if (res?.state) {
      ui.activeConflicts.delete(nodeId);
      applyState(res.state);
      openDrawer(nodeId);
      showToast(`已用本条覆盖「${top.targetTitle}」并建立 overrides 边`);
    }
  });
  el.drawerConflictBanner.querySelector('#btn-banner-jump')?.addEventListener('click', () => {
    openDrawer(top.targetId);
  });
  el.drawerConflictBanner.querySelector('#btn-banner-ignore')?.addEventListener('click', () => {
    ui.activeConflicts.delete(nodeId);
    renderDrawerConflictBanner(nodeId);
  });
}

// Pending Memory Inbox Drawer
function syncInboxPill() {
  const total = Number(ui.state.pendingCount || 0);
  const conflicts = Number(ui.state.conflictPendingCount || 0);
  el.inboxBadge.textContent = String(total);
  el.inboxBadge.classList.toggle('hidden', total === 0);
  el.btnInbox.classList.toggle('has-items', total > 0 && conflicts === 0);
  el.btnInbox.classList.toggle('has-conflicts', conflicts > 0);
  el.btnInbox.title =
    total === 0
      ? '待审收件箱（当前为空）'
      : `待审收件箱：${total} 条待确认${conflicts > 0 ? `（含 ${conflicts} 条疑似冲突）` : ''}`;
  el.inboxDrawerCount.textContent = String(total);

  if (!el.inboxDrawer.classList.contains('hidden')) {
    renderInboxDrawer();
  }
}

function openInboxDrawer() {
  closeDrawer();
  hideNodeTooltip();
  renderInboxDrawer();
  el.inboxDrawer.classList.remove('hidden');
}

function closeInboxDrawer() {
  el.inboxDrawer.classList.add('hidden');
}

function renderInboxDrawer() {
  const items = ui.state.pendingNodes || [];
  el.inboxDrawerCount.textContent = String(items.length);
  el.inboxToolbar.classList.toggle('hidden', items.length === 0);

  if (items.length === 0) {
    el.inboxList.innerHTML = `
      <div class="mg-inbox-empty">
        <div style="font-weight:600;color:var(--mg-text);margin-bottom:4px">收件箱已清空</div>
        <div>对话结束自动捕获（Stop Hook）或历史冷启动提取的新候选记忆会先暂存于此，经你确认后才会生效并写入原生规则文件。</div>
      </div>`;
    return;
  }

  const safeCount = items.filter((n) => (n.pendingMeta?.conflicts || []).length === 0).length;
  el.btnInboxApproveSafe.disabled = safeCount === 0;
  el.btnInboxApproveSafe.textContent = safeCount > 0 ? `批准无冲突项 (${safeCount})` : '暂无无冲突项';

  el.inboxList.innerHTML = items
    .map((n) => {
      const conflicts = n.pendingMeta?.conflicts || [];
      const topConflict = conflicts[0] || null;
      const isDup = topConflict?.kind === 'near_duplicate';
      const sourceLabel =
        n.source === 'history_bootstrap'
          ? '历史冷启动'
          : n.source === 'async_llm'
          ? 'LLM 异步蒸馏'
          : n.source === 'async_heuristic'
          ? '后台异步提炼'
          : '对话自动捕获';
      const scopeLabel =
        n.scope === 'project' && n.workspace
          ? `项目: ${getProjectLabel(n.workspace)}`
          : '全局 Memory';

      const conflictHtml = topConflict
        ? `
        <div class="mg-conflict-box ${isDup ? 'is-dup' : ''}">
          <div class="mg-conflict-head">
            <span>⚠️ ${escapeHtml(topConflict.kindLabel || '疑似冲突')}</span>
            <span>匹配度 ${Math.round((topConflict.score || 0) * 100)}%</span>
          </div>
          <div class="mg-conflict-reasons">
            ${(topConflict.reasons || [])
              .map((r) => `<span class="mg-conflict-reason-tag">${escapeHtml(r)}</span>`)
              .join('')}
          </div>
          <div class="mg-conflict-old">
            <div class="mg-conflict-old-title" data-jump-old="${escapeHtml(topConflict.targetId)}" title="点击查看现有节点">
              现有记忆：${escapeHtml(topConflict.targetTitle)}
            </div>
            <div>${escapeHtml(topConflict.targetContent || '')}</div>
          </div>
        </div>`
        : '';

      const actionButtons = topConflict
        ? isDup
          ? `
            <button type="button" class="mg-btn-secondary mg-btn-sm" data-act="dismiss">丢弃</button>
            <button type="button" class="mg-btn-secondary mg-btn-sm" data-act="approve">仍作为新记忆</button>
            <button type="button" class="mg-btn-primary mg-btn-sm" data-act="merge" data-target="${escapeHtml(topConflict.targetId)}">合并到旧记忆</button>`
          : `
            <button type="button" class="mg-btn-secondary mg-btn-sm" data-act="dismiss">丢弃</button>
            <button type="button" class="mg-btn-secondary mg-btn-sm" data-act="merge" data-target="${escapeHtml(topConflict.targetId)}">合并</button>
            <button type="button" class="mg-btn-secondary mg-btn-sm" data-act="approve">保留为新</button>
            <button type="button" class="mg-btn-primary mg-btn-sm" data-act="override" data-target="${escapeHtml(topConflict.targetId)}">覆盖旧记忆</button>`
        : `
            <button type="button" class="mg-btn-secondary mg-btn-sm" data-act="dismiss">丢弃</button>
            <button type="button" class="mg-btn-primary mg-btn-sm" data-act="approve">批准入库</button>`;

      return `
        <div class="mg-inbox-card ${topConflict ? 'has-conflict' : ''}" data-pending-id="${escapeHtml(n.id)}">
          <div class="mg-inbox-card-head">
            <div class="mg-inbox-meta-row">
              <span class="mg-tag">${sourceLabel}</span>
              <span class="mg-tag">${escapeHtml(scopeLabel)}</span>
            </div>
            <select class="mg-inbox-select" data-field="category" title="调整记忆分类">
              <option value="workflow" ${n.category === 'workflow' ? 'selected' : ''}>工作流</option>
              <option value="user" ${n.category === 'user' ? 'selected' : ''}>用户</option>
              <option value="project" ${n.category === 'project' ? 'selected' : ''}>项目</option>
              <option value="correction" ${n.category === 'correction' ? 'selected' : ''}>纠正</option>
            </select>
          </div>
          <input class="mg-inbox-title-input" data-field="title" type="text" maxlength="60" value="${escapeHtml(n.title || '')}" />
          <textarea class="mg-inbox-content-input" data-field="content" rows="3">${escapeHtml(n.content || '')}</textarea>
          ${conflictHtml}
          <div class="mg-inbox-actions">${actionButtons}</div>
        </div>`;
    })
    .join('');

  el.inboxList.querySelectorAll('[data-jump-old]').forEach((nodeEl) => {
    nodeEl.addEventListener('click', () => {
      if (nodeEl.dataset.jumpOld) openDrawer(nodeEl.dataset.jumpOld);
    });
  });

  el.inboxList.querySelectorAll('.mg-inbox-card').forEach((card) => {
    const id = card.dataset.pendingId;
    card.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const action = btn.dataset.act;
        const targetId = btn.dataset.target || '';
        const patch = {
          title: card.querySelector('[data-field="title"]')?.value?.trim(),
          content: card.querySelector('[data-field="content"]')?.value?.trim(),
          category: card.querySelector('[data-field="category"]')?.value,
        };
        btn.disabled = true;
        try {
          const res = await callTool('app_review_pending', {
            action,
            id,
            targetId: targetId || undefined,
            patch: action === 'dismiss' ? undefined : patch,
          });
          if (res?.state) {
            applyState(res.state);
            const toastMap = {
              approve: '已批准入库并同步至原生规则文件',
              override: '已覆盖旧记忆并建立 overrides 关系边',
              merge: '已合并到旧记忆并同步至原生规则文件',
              dismiss: '已丢弃并记录指纹，后续不再重复捕获',
            };
            showToast(toastMap[action] || '已处理');
          }
        } finally {
          btn.disabled = false;
        }
      });
    });
  });
}

// Settings Modal
function openSettings() {
  const c = ui.state.config;
  el.cfgSyncEnabled.checked = c.nativeSync?.enabled !== false;
  el.cfgSyncGlobal.checked = c.nativeSync?.syncGlobalRules !== false;
  el.cfgSyncProject.checked = c.nativeSync?.syncProjectRules !== false;
  el.cfgSyncImport.checked = c.nativeSync?.importNativeMarkdown !== false;

  const projCount = ui.state.sync?.projects?.length || 0;
  const managedCount = ui.state.sync?.activeManagedFiles?.length || 0;
  const lastSync = ui.state.sync?.lastSyncAt
    ? new Date(ui.state.sync.lastSyncAt).toLocaleTimeString()
    : '尚未同步';
  el.cfgSyncSummary.textContent = `已自动发现 ${projCount} 个 Antigravity 项目 · 已活跃同步 ${managedCount} 个原生规则文件 · 最近同步：${lastSync}`;

  el.cfgAutoInject.checked = Boolean(c.autoInject);
  el.cfgAutoCapture.checked = c.autoCapture !== false;
  el.cfgAsyncDistill.checked = c.asyncDistill !== false;
  el.cfgInboxEnabled.checked = c.inbox?.enabled !== false;
  el.cfgInboxAutoCapture.checked = c.inbox?.routeAutoCapture !== false;
  el.cfgInboxBootstrap.checked = c.inbox?.routeBootstrap !== false;
  el.cfgMaxInject.value = String(c.maxInjectNodes ?? 6);
  el.cfgMaxHops.value = String(c.maxHops ?? 2);

  const hs = ui.state.hookStatus || {};
  const fmtTs = (ts) => (ts ? new Date(ts).toLocaleTimeString() : '尚未触发');
  el.cfgHookStatus.textContent = `Hook 运行状态：注入 ${fmtTs(hs.lastPreInvocationAt)}（累计 ${
    hs.totalInjections || 0
  } 次） · 结束捕获 ${fmtTs(hs.lastStopAt)} · 异步蒸馏 ${fmtTs(hs.lastDistillAt)}（累计 ${
    hs.totalDistilled || 0
  } 条）`;

  el.cfgEmbEnabled.checked = Boolean(c.embedding?.enabled);
  el.cfgEmbProvider.value = c.embedding?.provider || 'ollama';
  el.cfgEmbModel.value = c.embedding?.model || '';
  el.cfgEmbUrl.value = c.embedding?.baseUrl || '';
  el.cfgEmbKey.value = c.embedding?.apiKey || '';

  el.cfgLlmEnabled.checked = Boolean(c.llm?.enabled);
  el.cfgLlmProvider.value = c.llm?.provider || 'ollama';
  el.cfgLlmModel.value = c.llm?.model || '';
  el.cfgLlmUrl.value = c.llm?.baseUrl || '';
  el.cfgLlmKey.value = c.llm?.apiKey || '';

  el.cfgDataDir.textContent = ui.state.dataDir ? `本地数据目录：${ui.state.dataDir}` : '';
  el.importBox.classList.add('hidden');
  el.settingsModal.classList.remove('hidden');
}

function closeSettings() {
  el.settingsModal.classList.add('hidden');
}

function syncStatusPill() {
  const on = Boolean(ui.state.config?.enabled);
  el.btnToggleEnabled.classList.toggle('is-on', on);
  el.btnToggleEnabled.classList.toggle('is-off', !on);
  el.statusLabel.textContent = on ? '记忆已开启' : '记忆已暂停';
}

function applyState(nextState) {
  if (!nextState) return;
  ui.state = nextState;
  if (nextState.config?.uiTheme) {
    ui.themePref = nextState.config.uiTheme;
  }
  applyResolvedTheme();
  syncStatusPill();
  syncInboxPill();
  syncScopeControls();
  syncFilterControls();
  renderGraph();
  if (ui.viewMode === 'list') {
    renderListView();
  }
}

function setViewMode(mode) {
  ui.viewMode = mode;
  const isList = mode === 'list';
  el.stage.classList.toggle('hidden', isList);
  el.zoomControls.classList.toggle('hidden', isList);
  el.filterBar.classList.toggle('hidden', isList);
  el.listStage.classList.toggle('hidden', !isList);
  el.btnViewToggle.classList.toggle('active', isList);
  if (isList) {
    renderListView();
  } else {
    renderGraph();
  }
}

function setSearchMode(enabled) {
  ui.searchMode = enabled;
  el.btnModeSearch.classList.toggle('active', enabled);
  el.quickForm.classList.toggle('is-search-mode', enabled);
  el.quickInput.placeholder = enabled
    ? '输入问题测试 Graph RAG 多跳检索与子图高亮...'
    : '用一句话描述个人记忆，如「将我的职业设为前端顾问」';
}

// Pan & Wheel Zoom + Click Empty Canvas to Deselect/Close Drawer
let panState = null;
el.stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  el.infoPopover.classList.add('hidden');
  el.catPicker.classList.add('hidden');
  hideNodeTooltip();
  panState = {
    startX: e.clientX,
    startY: e.clientY,
    origX: ui.camera.x,
    origY: ui.camera.y,
    moved: false,
  };
  el.stage.classList.add('is-panning');
});

window.addEventListener('pointermove', (e) => {
  if (!panState) return;
  if ((e.buttons & 1) === 0) {
    panState = null;
    el.stage.classList.remove('is-panning');
    return;
  }
  const dx = e.clientX - panState.startX;
  const dy = e.clientY - panState.startY;
  if (Math.hypot(dx, dy) > 5) panState.moved = true;
  ui.camera.x = panState.origX + dx;
  ui.camera.y = panState.origY + dy;
  applyCameraTransform();
});

window.addEventListener('pointerup', () => {
  if (!panState) return;
  const wasClick = !panState.moved;
  panState = null;
  el.stage.classList.remove('is-panning');
  if (wasClick && (ui.selectedNodeId || ui.focusedCategory || !el.inboxDrawer.classList.contains('hidden'))) {
    ui.focusedCategory = null;
    closeDrawer();
    closeInboxDrawer();
    renderGraph();
  }
});

el.stage.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const rect = el.stage.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextScale = Math.max(0.35, Math.min(2.4, ui.camera.scale * factor));
    const ratio = nextScale / ui.camera.scale;
    ui.camera.x = mx - (mx - ui.camera.x) * ratio;
    ui.camera.y = my - (my - ui.camera.y) * ratio;
    ui.camera.scale = nextScale;
    applyCameraTransform();
  },
  { passive: false }
);

// Event Listeners
el.btnBack.addEventListener('click', () => {
  ui.focusedCategory = null;
  ui.searchResult = null;
  el.searchBadge.classList.add('hidden');
  closeDrawer();
  if (ui.viewMode === 'list') {
    setViewMode('graph');
  }
  fitGraphToView();
  renderGraph();
});

el.btnInfo.addEventListener('click', (e) => {
  e.stopPropagation();
  el.infoPopover.classList.toggle('hidden');
});

el.btnViewToggle.addEventListener('click', () => {
  setViewMode(ui.viewMode === 'graph' ? 'list' : 'graph');
});

el.btnThemeToggle.addEventListener('click', async () => {
  const currentActive = resolveActiveTheme();
  const nextTheme = currentActive === 'dark' ? 'light' : 'dark';
  ui.themePref = nextTheme;
  applyResolvedTheme();
  showToast(nextTheme === 'light' ? '已切换至白日模式' : '已切换至暗夜模式');
  await callTool('app_update_config', { uiTheme: nextTheme });
});

el.btnSettings.addEventListener('click', openSettings);
el.btnCloseSettings.addEventListener('click', closeSettings);
el.btnCancelSettings.addEventListener('click', closeSettings);

el.btnInbox.addEventListener('click', () => {
  if (el.inboxDrawer.classList.contains('hidden')) {
    openInboxDrawer();
  } else {
    closeInboxDrawer();
  }
});
el.btnCloseInbox.addEventListener('click', closeInboxDrawer);

el.btnInboxApproveSafe.addEventListener('click', async () => {
  el.btnInboxApproveSafe.disabled = true;
  try {
    const res = await callTool('app_review_pending', { action: 'approve_safe' });
    if (res?.state) {
      applyState(res.state);
      const r = res.result || {};
      showToast(`已批准 ${r.processed || 0} 条无冲突记忆，剩余 ${r.remaining || 0} 条待审`);
    }
  } finally {
    el.btnInboxApproveSafe.disabled = false;
  }
});

el.btnInboxDismissAll.addEventListener('click', async () => {
  const res = await callTool('app_review_pending', { action: 'dismiss_all' });
  if (res?.state) {
    applyState(res.state);
    showToast(`已清空 ${res.result?.processed || 0} 条待审记忆`);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!el.settingsModal.classList.contains('hidden')) {
    closeSettings();
  } else if (!el.inboxDrawer.classList.contains('hidden')) {
    closeInboxDrawer();
  } else if (!el.drawer.classList.contains('hidden')) {
    closeDrawer();
    renderGraph();
  }
});

// Scope Switcher (All / Global Memory / Project Memory)
el.scopeSwitcher.querySelectorAll('.mg-scope-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    ui.scopeFilter = btn.dataset.scope;
    if (ui.scopeFilter === 'global') {
      ui.inputScope = 'global';
    } else if (ui.scopeFilter === 'project') {
      ui.inputScope = 'project';
      if (!ui.selectedProjectPath && ui.workspace) {
        ui.selectedProjectPath = ui.workspace;
      }
    }
    syncScopeControls();
    renderGraph();
    if (ui.viewMode === 'list') renderListView();
    fitGraphToView();
  });
});

el.projectFilterSelect.addEventListener('change', () => {
  ui.selectedProjectPath = el.projectFilterSelect.value;
  ui.inputScope = 'project';
  syncScopeControls();
  renderGraph();
  if (ui.viewMode === 'list') renderListView();
  fitGraphToView();
});

el.btnInputScope.addEventListener('click', () => {
  if (ui.inputScope === 'global') {
    const target = getTargetProjectPath();
    if (!target) {
      showToast('未检测到可用项目目录，可在顶部切换到项目 Memory 选择');
      return;
    }
    ui.inputScope = 'project';
  } else {
    ui.inputScope = 'global';
  }
  syncScopeControls();
});

el.btnSyncNow.addEventListener('click', async () => {
  el.btnSyncNow.classList.add('is-syncing');
  try {
    const res = await callTool('app_sync_native', {
      workspace: ui.selectedProjectPath || ui.workspace || '',
    });
    if (res?.state) {
      applyState(res.state);
      const p = res.pull || {};
      const pushCount = res.push?.writtenFiles?.length || 0;
      showToast(
        `双向同步完成：发现 ${p.projects?.length || 0} 个项目，导入 ${p.imported || 0} / 更新 ${
          p.updated || 0
        }，写入规则文件 ${pushCount} 个`
      );
    }
  } finally {
    el.btnSyncNow.classList.remove('is-syncing');
  }
});

el.editScope.addEventListener('change', () => {
  const isProj = el.editScope.value === 'project';
  el.editProjectSelect.disabled = !isProj;
  el.editWorkspace.disabled = !isProj;
  if (!isProj) {
    el.editProjectSelect.value = '';
    el.editWorkspace.value = '';
  } else if (!el.editWorkspace.value) {
    const fallback = getTargetProjectPath();
    if (fallback) {
      el.editWorkspace.value = fallback;
      el.editProjectSelect.value = fallback;
    }
  }
});

el.editProjectSelect.addEventListener('change', () => {
  if (el.editProjectSelect.value) {
    el.editScope.value = 'project';
    el.editWorkspace.disabled = false;
    el.editWorkspace.value = el.editProjectSelect.value;
  }
});

el.btnToggleEnabled.addEventListener('click', async () => {
  const res = await callTool('app_toggle_enabled', {});
  if (res?.state) {
    applyState(res.state);
    showToast(res.enabled ? '个人记忆已开启' : '个人记忆已暂停（自动注入已暂停）');
  }
});

el.btnZoomIn.addEventListener('click', () => {
  const rect = el.stage.getBoundingClientRect();
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  const next = Math.min(2.4, ui.camera.scale * 1.18);
  const ratio = next / ui.camera.scale;
  ui.camera.x = cx - (cx - ui.camera.x) * ratio;
  ui.camera.y = cy - (cy - ui.camera.y) * ratio;
  ui.camera.scale = next;
  applyCameraTransform();
});

el.btnZoomOut.addEventListener('click', () => {
  const rect = el.stage.getBoundingClientRect();
  const cx = rect.width / 2;
  const cy = rect.height / 2;
  const next = Math.max(0.35, ui.camera.scale * 0.84);
  const ratio = next / ui.camera.scale;
  ui.camera.x = cx - (cx - ui.camera.x) * ratio;
  ui.camera.y = cy - (cy - ui.camera.y) * ratio;
  ui.camera.scale = next;
  applyCameraTransform();
});

el.btnZoomFit.addEventListener('click', () => {
  // Also release any manually dragged pin positions so layout snaps cleanly back
  for (const [id, p] of ui.nodePositions.entries()) {
    if (p.manual) ui.nodePositions.delete(id);
  }
  renderGraph();
  fitGraphToView();
});

// Category Color & Semantic Edge Filter Bar Events
el.colorFilterGroup.querySelectorAll('.mg-color-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    const cat = chip.dataset.cat;
    if (ui.visibleCategories.has(cat)) {
      if (ui.visibleCategories.size === 1) {
        // Clicking the sole active category restores all 4
        ui.visibleCategories = new Set(['workflow', 'user', 'project', 'correction']);
      } else {
        ui.visibleCategories.delete(cat);
      }
    } else {
      ui.visibleCategories.add(cat);
    }
    ui.focusedCategory = null;
    syncFilterControls();
    renderGraph();
    fitGraphToView();
  });

  chip.addEventListener('dblclick', (e) => {
    e.preventDefault();
    ui.visibleCategories = new Set([chip.dataset.cat]);
    ui.focusedCategory = null;
    syncFilterControls();
    renderGraph();
    fitGraphToView();
  });
});

el.btnEdgeMode.addEventListener('click', () => {
  const order = ['focus', 'all', 'hidden'];
  ui.edgeMode = order[(order.indexOf(ui.edgeMode) + 1) % order.length];
  syncFilterControls();
  renderGraph();
});

el.btnResetFilters.addEventListener('click', () => {
  ui.visibleCategories = new Set(['workflow', 'user', 'project', 'correction']);
  ui.edgeMode = 'focus';
  ui.focusedCategory = null;
  syncFilterControls();
  renderGraph();
  fitGraphToView();
});

el.btnCatMenu.addEventListener('click', (e) => {
  e.stopPropagation();
  el.catPicker.classList.toggle('hidden');
});

el.catPicker.querySelectorAll('.mg-cat-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    ui.selectedInputCategory = chip.dataset.cat;
    el.catPicker.querySelectorAll('.mg-cat-chip').forEach((c) => c.classList.toggle('active', c === chip));
    if (ui.selectedInputCategory === 'auto') {
      el.selectedCatBadge.classList.add('hidden');
    } else {
      el.selectedCatBadge.textContent = HUB_BY_ID[ui.selectedInputCategory]?.label || '';
      el.selectedCatBadge.classList.remove('hidden');
    }
    el.catPicker.classList.add('hidden');
    setSearchMode(false);
    el.quickInput.focus();
  });
});

el.btnModeSearch.addEventListener('click', () => {
  setSearchMode(!ui.searchMode);
  el.quickInput.focus();
});

el.quickInput.addEventListener('input', () => {
  el.btnSubmit.classList.toggle('ready', el.quickInput.value.trim().length > 0);
});

el.quickForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = el.quickInput.value.trim();
  if (!text) return;

  if (ui.searchMode) {
    const res = await callTool('app_search_graph', {
      query: text,
      workspace: ui.selectedProjectPath || ui.workspace || '',
      scope: ui.scopeFilter,
    });
    if (res) {
      ui.searchResult = {
        query: text,
        matchedIds: new Set(res.matchedIds || []),
        scores: res.scores || {},
        edgeIds: new Set(res.edgeIds || []),
      };
      el.searchStatusText.textContent = `图谱命中 ${ui.searchResult.matchedIds.size} 个节点`;
      el.searchBadge.classList.remove('hidden');
      if (ui.viewMode === 'list') setViewMode('graph');
      renderGraph();
      fitGraphToView();
    }
    return;
  }

  el.btnSubmit.disabled = true;
  try {
    const targetWorkspace = ui.inputScope === 'project' ? getTargetProjectPath() : '';
    const res = await callTool('app_quick_add', {
      text,
      category: ui.selectedInputCategory,
      scope: ui.inputScope,
      workspace: targetWorkspace,
    });
    if (res?.state) {
      el.quickInput.value = '';
      el.btnSubmit.classList.remove('ready');
      ui.searchResult = null;
      el.searchBadge.classList.add('hidden');
      applyState(res.state);
      const createdNode = res.created?.node;
      if (createdNode) {
        const conflicts = res.conflicts || [];
        const scopeLabel = getNodeScope(createdNode) === 'project' ? '项目Memory' : '全局Memory';
        const catLabel = HUB_BY_ID[createdNode.category]?.label || '';
        const edgeCnt = res.created?.createdEdges?.length || 0;
        const syncedFile = res.syncRes?.writtenFiles?.length > 0 ? ' · 已写入原生规则文件' : '';
        if (conflicts.length > 0) {
          ui.activeConflicts.set(createdNode.id, conflicts);
          openDrawer(createdNode.id);
          showToast(`已记录「${createdNode.title}」，⚠️ 检测到与「${conflicts[0].targetTitle}」疑似冲突`);
        } else {
          showToast(
            `已写入[${scopeLabel}·${catLabel}]「${createdNode.title}」${
              edgeCnt > 0 ? ` · 自动连线 ${edgeCnt} 条` : ''
            }${syncedFile}`
          );
        }
        fitGraphToView();
      }
    }
  } finally {
    el.btnSubmit.disabled = false;
  }
});

el.btnClearSearch.addEventListener('click', () => {
  ui.searchResult = null;
  el.searchBadge.classList.add('hidden');
  renderGraph();
});

// List View Controls
document.getElementById('list-tabs').querySelectorAll('.mg-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    ui.listCategory = tab.dataset.cat;
    document.getElementById('list-tabs').querySelectorAll('.mg-tab').forEach((t) => t.classList.toggle('active', t === tab));
    renderListView();
  });
});

el.listSearchInput.addEventListener('input', () => {
  ui.listQuery = el.listSearchInput.value;
  renderListView();
});

// Drawer Actions
el.btnCloseDrawer.addEventListener('click', () => {
  closeDrawer();
  renderGraph();
});
el.btnToggleEdit.addEventListener('click', () => setDrawerMode(!drawerEditMode));
el.btnOpenEdit.addEventListener('click', () => setDrawerMode(true));
el.btnCancelEdit.addEventListener('click', () => setDrawerMode(false));

el.btnSaveNode.addEventListener('click', async () => {
  if (!ui.selectedNodeId) return;
  const entities = el.editEntities.value
    .split(/[,，、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const nextScope = el.editScope.value;
  const nextWs = nextScope === 'project' ? el.editWorkspace.value.trim() : '';
  const res = await callTool('app_update_node', {
    id: ui.selectedNodeId,
    title: el.editTitle.value.trim(),
    category: el.editCategory.value,
    scope: nextScope,
    importance: Number(el.editImportance.value),
    content: el.editContent.value.trim(),
    entities,
    workspace: nextWs,
  });
  if (res?.state) {
    applyState(res.state);
    openDrawer(ui.selectedNodeId);
    showToast('记忆已保存并同步至原生规则文件');
  }
});

el.btnDeleteNode.addEventListener('click', async () => {
  if (!ui.selectedNodeId) return;
  const id = ui.selectedNodeId;
  const res = await callTool('app_delete_node', { id, hard: true });
  if (res?.state) {
    ui.nodePositions.delete(id);
    closeDrawer();
    applyState(res.state);
    showToast('已删除记忆节点');
  }
});

el.btnAddEdge.addEventListener('click', async () => {
  const target = el.edgeTargetSelect.value;
  if (!ui.selectedNodeId || !target) return;
  const res = await callTool('app_manage_edge', {
    action: 'create',
    source: ui.selectedNodeId,
    target,
    relation: el.edgeRelationSelect.value,
  });
  if (res?.state) {
    applyState(res.state);
    renderDrawerEdges(ui.selectedNodeId);
    showToast('已建立图谱关系边');
  }
});

el.btnAttachContext.addEventListener('click', async () => {
  const node = ui.state.nodes.find((n) => n.id === ui.selectedNodeId);
  if (!node || !ui.capabilities?.updateModelContext) return;
  const label = `${HUB_BY_ID[node.category]?.label || '记忆'}·${node.title}`;
  await app.updateModelContext({
    content: [
      {
        type: 'text',
        text: `[个人记忆 · ${label}]\n${node.content}`,
        _meta: {
          'com.google.antigravity/ui': { label },
        },
      },
    ],
  });
  showToast(`已将「${node.title}」附带到下轮对话上下文`);
});

el.btnSendChat.addEventListener('click', async () => {
  const node = ui.state.nodes.find((n) => n.id === ui.selectedNodeId);
  if (!node || !ui.capabilities?.message) return;
  await app.sendMessage({
    role: 'user',
    content: [
      {
        type: 'text',
        text: `请结合我的这条个人记忆来协助我：[${HUB_BY_ID[node.category]?.label}] ${node.title} — ${node.content}`,
      },
    ],
  });
  showToast('已发送到当前对话');
});

// Settings Save & Export/Import
el.btnSaveSettings.addEventListener('click', async () => {
  const res = await callTool('app_update_config', {
    autoInject: el.cfgAutoInject.checked,
    autoCapture: el.cfgAutoCapture.checked,
    asyncDistill: el.cfgAsyncDistill.checked,
    maxInjectNodes: Number(el.cfgMaxInject.value) || 6,
    maxHops: Number(el.cfgMaxHops.value) || 2,
    inbox: {
      enabled: el.cfgInboxEnabled.checked,
      routeAutoCapture: el.cfgInboxAutoCapture.checked,
      routeBootstrap: el.cfgInboxBootstrap.checked,
    },
    nativeSync: {
      enabled: el.cfgSyncEnabled.checked,
      syncGlobalRules: el.cfgSyncGlobal.checked,
      syncProjectRules: el.cfgSyncProject.checked,
      importNativeMarkdown: el.cfgSyncImport.checked,
    },
    embedding: {
      enabled: el.cfgEmbEnabled.checked,
      provider: el.cfgEmbProvider.value,
      model: el.cfgEmbModel.value.trim(),
      baseUrl: el.cfgEmbUrl.value.trim(),
      apiKey: el.cfgEmbKey.value.trim(),
    },
    llm: {
      enabled: el.cfgLlmEnabled.checked,
      provider: el.cfgLlmProvider.value,
      model: el.cfgLlmModel.value.trim(),
      baseUrl: el.cfgLlmUrl.value.trim(),
      apiKey: el.cfgLlmKey.value.trim(),
    },
  });
  if (res?.state) {
    applyState(res.state);
    closeSettings();
    showToast('配置已保存');
  }
});

async function runDistillRecent(triggerBtn) {
  const orig = triggerBtn.textContent;
  triggerBtn.disabled = true;
  triggerBtn.textContent = '蒸馏中...';
  try {
    const res = await callTool('app_distill_recent', { maxConversations: 12 });
    if (res?.state) {
      applyState(res.state);
      closeSettings();
      openInboxDrawer();
      const cnt = res.summary?.added?.length || 0;
      showToast(
        cnt > 0
          ? `扫描 ${res.summary?.scanned || 0} 个最近会话，新蒸馏出 ${cnt} 条候选记忆进入待审`
          : `已扫描 ${res.summary?.scanned || 0} 个最近会话，暂无新的待审记忆`
      );
    }
  } finally {
    triggerBtn.disabled = false;
    triggerBtn.textContent = orig;
  }
}

el.btnDistillNow.addEventListener('click', () => runDistillRecent(el.btnDistillNow));
el.btnSettingsDistill.addEventListener('click', () => runDistillRecent(el.btnSettingsDistill));

el.btnPresetLocal8080.addEventListener('click', () => {
  el.cfgLlmEnabled.checked = true;
  el.cfgLlmProvider.value = 'openai';
  el.cfgLlmUrl.value = 'http://127.0.0.1:8080/v1';
  el.cfgLlmModel.value = 'qwen4-35b-a3b-ud-q6_k_xl';
  el.cfgLlmKey.value = '';
  showToast('已填入本机 8080 (Qwen/OpenAI 兼容) 预设，点击「保存配置」生效');
});

el.btnPresetOllama.addEventListener('click', () => {
  el.cfgLlmEnabled.checked = true;
  el.cfgLlmProvider.value = 'ollama';
  el.cfgLlmUrl.value = 'http://localhost:11434';
  el.cfgLlmModel.value = 'qwen2.5:7b';
  el.cfgLlmKey.value = '';
  showToast('已填入本机 Ollama (11434) 预设，点击「保存配置」生效');
});

el.btnBootstrapHistory.addEventListener('click', async () => {
  el.btnBootstrapHistory.disabled = true;
  el.btnBootstrapHistory.textContent = '正在扫描历史对话...';
  try {
    const res = await callTool('app_bootstrap_history', { maxConversations: 80, maxNewNodes: 20 });
    if (res?.state) {
      applyState(res.state);
      closeSettings();
      fitGraphToView();
      const s = res.summary || {};
      if (s.routedToInbox && (s.created?.length || 0) > 0) {
        openInboxDrawer();
        showToast(`已扫描 ${s.scannedConversations || 0} 个会话，提取 ${s.created.length} 条进入待审收件箱`);
      } else {
        showToast(`已扫描 ${s.scannedConversations || 0} 个历史会话，提取 ${s.created?.length || 0} 条记忆并同步`);
      }
    }
  } finally {
    el.btnBootstrapHistory.disabled = false;
    el.btnBootstrapHistory.textContent = '从历史对话冷启动提取记忆';
  }
});

el.btnExportJson.addEventListener('click', async () => {
  const res = await callTool('app_export_import', { action: 'export' });
  if (res?.exportedJson) {
    try {
      await navigator.clipboard.writeText(res.exportedJson);
      showToast('已复制完整记忆图谱 JSON 到剪贴板');
    } catch {
      el.importBox.classList.remove('hidden');
      el.importTextarea.value = res.exportedJson;
      showToast('已生成导出 JSON，可手动复制');
    }
  }
});

el.btnImportToggle.addEventListener('click', () => {
  el.importBox.classList.toggle('hidden');
});

el.btnImportConfirm.addEventListener('click', async () => {
  const jsonText = el.importTextarea.value.trim();
  if (!jsonText) return;
  try {
    const res = await callTool('app_export_import', {
      action: 'import',
      mode: 'merge',
      jsonText,
    });
    if (res?.state) {
      applyState(res.state);
      el.importTextarea.value = '';
      el.importBox.classList.add('hidden');
      showToast(`导入成功：${res.summary?.importedNodes || 0} 条记忆`);
    }
  } catch {
    showToast('JSON 格式有误，导入失败');
  }
});

window.addEventListener('resize', () => {
  if (ui.viewMode === 'graph') applyCameraTransform();
});

// Register MCP Apps lifecycle handlers BEFORE connecting
app.ontoolinput = ({ arguments: args }) => {
  if (args?.workspace) ui.workspace = args.workspace;
  if (args?.focusCategory) ui.focusedCategory = args.focusCategory;
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (sc?.state) {
    applyState(sc.state);
  }
  const init = sc?.initialFocus;
  if (init) {
    if (init.workspace) {
      ui.workspace = init.workspace;
      ui.selectedProjectPath = init.workspace;
    }
    if (init.scope && ['all', 'global', 'project'].includes(init.scope)) {
      ui.scopeFilter = init.scope;
      if (init.scope === 'project') ui.inputScope = 'project';
      if (init.scope === 'global') ui.inputScope = 'global';
      syncScopeControls();
    }
    if (init.focusCategory) ui.focusedCategory = init.focusCategory;
    if (init.viewMode === 'list') setViewMode('list');
    if (init.highlightNodeId) openDrawer(init.highlightNodeId);
    if (init.query) {
      setSearchMode(true);
      el.quickInput.value = init.query;
      el.quickForm.dispatchEvent(new Event('submit'));
    }
  }
  fitGraphToView();
};

app.onhostcontextchanged = (ctx) => {
  if (ctx?.theme) {
    ui.hostTheme = ctx.theme === 'light' ? 'light' : 'dark';
    applyDocumentTheme(ctx.theme);
    applyResolvedTheme();
  }
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

let refreshInFlight = false;
async function silentRefresh() {
  if (!ui.connected || refreshInFlight || document.hidden) return;
  if (
    !el.drawer.classList.contains('hidden') ||
    !el.inboxDrawer.classList.contains('hidden') ||
    !el.settingsModal.classList.contains('hidden')
  ) {
    return;
  }
  refreshInFlight = true;
  try {
    const res = await callTool('app_get_state', { workspace: ui.workspace || '' });
    if (res?.state && res.state.updatedAt !== ui.state.updatedAt) {
      applyState(res.state);
    }
  } catch {
    // Ignore transient refresh errors
  } finally {
    refreshInFlight = false;
  }
}

window.addEventListener('focus', silentRefresh);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) silentRefresh();
});

async function boot() {
  // Respect system preference as standalone fallback before host connects
  if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
    ui.hostTheme = 'light';
  }
  applyResolvedTheme();
  syncFilterControls();
  centerCamera(1);
  renderGraph();

  try {
    await app.connect();
    ui.connected = true;
    ui.capabilities = app.getHostCapabilities() || {};
    const ctx = app.getHostContext();
    if (ctx?.theme) {
      ui.hostTheme = ctx.theme === 'light' ? 'light' : 'dark';
      applyDocumentTheme(ctx.theme);
      applyResolvedTheme();
    }
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    // Fetch live state eagerly (in case entrypoint opened before tool result arrived)
    const res = await callTool('app_get_state', {});
    if (res?.state) {
      applyState(res.state);
      fitGraphToView();
    }

    // Light live-sync polling so memories written by other conversations appear automatically
    setInterval(silentRefresh, 6000);
  } catch {
    // Standalone browser preview fallback
    ui.connected = false;
    renderGraph();
  }
}

boot();
