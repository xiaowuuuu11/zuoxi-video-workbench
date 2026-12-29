// 提示词模板库：只默认保留用户上传的模板，其余模板由用户自行添加并持久化到 data/templates.json
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STORE_FILE = path.join(DATA_DIR, 'templates.json');
const LEGACY_FULL_FILE = path.join(ROOT, 'assets', 'prompt-template.txt');

function readLegacyFull() {
  try { return fs.readFileSync(LEGACY_FULL_FILE, 'utf8'); } catch { return ''; }
}

function presetTemplates() {
  return [
    {
      id: 'clone-depth',
      name: '深度捕捉文案',
      kind: 'dna',
      scene: '深度捕捉文案提示词参考.docx',
      modelHint: '≤15000 字',
      desc: '你上传的原始模板：全局视听DNA（9 项固定字段）+ 拉片段（固有资产、固定锚点、起始衔接、按秒分段真实镜头/控制变化、结束交接、特殊约束）。',
      content: readLegacyFull(),
      builtin: false
    }
  ];
}

function normalizeStore(store) {
  const presets = presetTemplates();
  let items = Array.isArray(store?.items) ? store.items : [];
  // 移除早期预置、非用户上传的模板，防止复活
  const legacyPresetIds = new Set(['clone-compact', 'clone-variation', 'ecom-showcase', 'travel-mood']);
  items = items.filter(x => x && x.id && !legacyPresetIds.has(x.id));
  // 确保用户上传的原始模板存在
  for (const p of presets) {
    const exists = items.find(x => x.id === p.id);
    if (!exists) items.push({ ...p, content: p.content || '全局视听DNA：\n{{视频类型与风格定位}}' });
  }
  items = items.filter(x => x && x.id && typeof x.content === 'string');
  let activeId = store?.activeId;
  if (!activeId || !items.some(x => x.id === activeId)) activeId = items[0]?.id || 'clone-depth';
  return { activeId, items };
}

function loadStore() {
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')); } catch { raw = null; }
  const store = normalizeStore(raw || {});
  saveStore(store);
  return store;
}

function saveStore(store) {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}
  fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8');
}

function listTemplates() {
  const s = loadStore();
  return { activeId: s.activeId, items: s.items };
}

function getTemplate(id) {
  const s = loadStore();
  return s.items.find(x => x.id === id) || null;
}

function activeTemplate() {
  const s = loadStore();
  return s.items.find(x => x.id === s.activeId) || s.items[0] || null;
}

function makeId() {
  return 'tpl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

function saveTemplate(input) {
  const s = loadStore();
  let item = input.id ? s.items.find(x => x.id === input.id) : null;
  if (!item) {
    item = { id: input.id || makeId(), builtin: false };
    s.items.push(item);
  }
  if (input.name != null) item.name = String(input.name).trim().slice(0, 60) || item.name || '未命名模板';
  if (input.scene != null) item.scene = String(input.scene).trim().slice(0, 80);
  if (input.desc != null) item.desc = String(input.desc).trim().slice(0, 300);
  if (input.modelHint != null) item.modelHint = String(input.modelHint).trim().slice(0, 40);
  if (input.kind != null) item.kind = input.kind === 'compact' ? 'compact' : 'dna';
  if (input.content != null) item.content = String(input.content);
  if (input.setActive) s.activeId = item.id;
  saveStore(s);
  return item;
}

function removeTemplate(id) {
  const s = loadStore();
  const idx = s.items.findIndex(x => x.id === id);
  if (idx < 0) return { ok: false, error: '模板不存在' };
  if (s.items.length <= 1) return { ok: false, error: '至少保留一套模板' };
  s.items.splice(idx, 1);
  if (s.activeId === id) s.activeId = s.items[0].id;
  saveStore(s);
  return { ok: true, activeId: s.activeId };
}

function setActiveTemplate(id) {
  const s = loadStore();
  if (!s.items.some(x => x.id === id)) return { ok: false, error: '模板不存在' };
  s.activeId = id;
  saveStore(s);
  return { ok: true, activeId: id };
}

module.exports = {
  loadStore, listTemplates, getTemplate, activeTemplate,
  saveTemplate, removeTemplate, setActiveTemplate, makeId
};
