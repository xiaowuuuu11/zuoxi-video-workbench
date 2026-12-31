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

// 剧情模式：适合有情节推进、多节拍动作的叙事/纪实短视频（比深度捕捉多了「人物固有资产」「特殊约束」，分镜标题写景别机位）
function storyTemplate() {
  return {
    id: 'clone-story',
    name: '剧情模式',
    kind: 'dna',
    scene: '剧情 / 叙事类短视频提示词格式',
    modelHint: '剧情模式 · ≤15000 字',
    desc: '剧情模式格式：全局视听DNA（8 项）+ 拉片段（人物固有资产、固定锚点、起始衔接、带景别机位标题的按秒分镜、结束交接、特殊约束）。适合有表演与情节的剧情/纪实类视频。',
    content: [
      '全局视听DNA：',
      '画幅与载体：{{画幅}}，成片分辨率{{分辨率}}，总时长{{总时长}}秒，单拉片段（0-{{模型时长}}秒）。',
      '视频类型与媒介：{{视频类型与媒介}}。',
      '核心主体资产：{{核心主体资产}}。',
      '场景与世界规则：{{场景与世界规则}}。',
      '全片色调与光影弧线：{{全片色调与光影弧线}}。',
      '影像质感与镜头语法：{{影像质感与镜头语法}}。',
      '剪辑与节奏：{{剪辑与节奏}}。',
      '声音基调：{{声音基调}}。',
      '',
      '拉片段 01｜原片 {{原片时间范围}}｜模型时长 {{模型时长}}秒',
      '【人物固有资产】',
      '{{人物固有资产}}',
      '【拉片段固定锚点】',
      '{{拉片段固定锚点}}',
      '【起始衔接状态】',
      '{{起始衔接状态}}',
      '',
      '{{起止时间}}｜{{本段镜头标题}}',
      '画面主体与表演：{{本段画面主体与表演}}。',
      '镜头调度：{{本段镜头调度}}。',
      '影像渲染：{{本段影像渲染}}。',
      '声音叙事：{{本段声音叙事}}。',
      '',
      '【结束交接状态】',
      '{{结束交接状态}}',
      '【特殊约束】',
      '{{特殊约束}}'
    ].join('\n')
  };
}

// 各模型官方提示词格式（按模型家族/版本整理，供用户选用；均为占位符模板，随素材自动填充）
function officialTemplates() {
  return [
    storyTemplate(),
    {
      id: 'object-swap-official',
      name: '物体替换专用精简格式',
      kind: 'compact',
      scene: '即梦原片复刻 object_swap · 保留背景与动作只换人',
      modelHint: '即梦视频复刻 V1.0 · ≤2000 字',
      desc: '专为物体替换设计：不写逐秒动作分镜，只指明参考图人物与服装对应关系，背景、动作、运镜与时长由原片锁定。',
      content: [
        '【参考素材】',
        '{{素材职责}}',
        '【用户要求】',
        '{{用户要求}}',
        '【背景与动作保持】',
        '以原视频为唯一场景与动作来源：沿用原片的背景环境、陈设、地面、光线色调、机位景别、运镜与转场，人物动作、姿态、走位与节奏逐段对齐原片，时长与原片一致；用参考图中的目标人物与穿搭完整替换原视频中的主角，五官、发型、体型与服装款式颜色跨镜头一致，替换后的角色自然融入原场景光影，画面清晰、人体结构正确。'
      ].join('\n')
    },
    {
      id: 'seedance-1-official',
      name: 'Seedance 1.0 官方格式',
      kind: 'dna',
      scene: '火山引擎 Seedance 1.0 提示词公式',
      modelHint: 'Seedance 1.0 Fast · 首帧 ≤2000 字',
      desc: '官方基础公式：主体 + 动作 + 环境 + 镜头 + 光影/风格，单段紧凑自然语言，适配 Seedance 1.0 Fast 首帧图生视频 2000 字上限。',
      content: [
        '{{素材职责}}',
        '{{用户要求}}',
        '主体与环境：{{人物描述}}在{{场景描述}}中，{{风格描述}}。',
        '动作与镜头：',
        '{{动作镜头表}}',
        '执行要求：{{深度说明}}。严格对齐参考视频的镜头顺序、动作节奏、人物走位、运镜与转场，仅将主体与穿搭替换为参考素材中的目标形象，不保留参考视频原人物的面部与服装特征。画幅 {{比例}}，约 {{时长}} 秒。',
        '{{约束}}'
      ].join('\n')
    },
    {
      id: 'seedance-2-official',
      name: 'Seedance 2.0 系列官方格式',
      kind: 'dna',
      scene: 'Seedance 2.0 系列全模态参考提示词指南',
      modelHint: 'Seedance 2.0 / 2.0 fast / mini / VIP',
      desc: '官方「全模态参考」写法：素材指代 + 一句话概述 + 镜头/时间轴分镜时序 + 全局约束，强调清晰指代每个素材的用途。',
      content: [
        '【素材指代】',
        '{{素材职责}}',
        '参考视频：{{深度说明}}；{{参考视频内容}}{{视频时长说明}}画幅 {{比例}}，总时长约 {{时长}} 秒。',
        '【一句话概述】',
        '{{人物描述}}在{{场景描述}}中完成人物与穿搭替换，{{风格描述}}；{{用户要求}}',
        '【分镜时序】',
        '{{动作镜头表}}',
        '【全局约束】',
        '{{约束}}',
        '全片保持人物五官、发型、体型与服装款式颜色跨镜头一致；画面清晰、光影自然、人体结构正确；不出现字幕、水印、Logo 与多余人物。'
      ].join('\n')
    },
    {
      id: 'seedance-25-official',
      name: 'Seedance 2.5 / 2.6 官方格式',
      kind: 'dna',
      scene: '火山引擎 Seedance 2.5 系列提示词指南',
      modelHint: 'Seedance 2.5 / 2.5 Flash / 2.6 / 2.6 Flash',
      desc: '官方四段式：素材描述 + 一句话概述 + 具体情节描述（时间轴/镜头）+ 全局补充，适配 2.5/2.6 整数秒时间戳与长视频直出。',
      content: [
        '【素材描述】',
        '{{素材职责}}',
        '动作与运镜参考：{{深度说明}}；{{参考视频内容}}{{视频时长说明}}画幅 {{比例}}，总时长 {{时长}} 秒。',
        '【一句话概述】',
        '{{人物描述}}在{{场景描述}}中完成人物与穿搭替换，{{风格描述}}；{{用户要求}}',
        '【具体情节描述】',
        '{{动作镜头表}}',
        '【全局补充】',
        '{{约束}}',
        '全片保持机位、场景特征、整体声音与光影氛围与参考视频一致，主体五官、发型、体型、服装款式与颜色跨镜头不变；避免出现字幕、水印与多余人物。'
      ].join('\n')
    },
    {
      id: 'kling-official',
      name: '可灵 Kling 4.0 / 4.5 官方格式',
      kind: 'dna',
      scene: '可灵 Kling 4.0 / 4.5 官方提示词指南',
      modelHint: 'Kling 4.0 / 4.5 Preview',
      desc: '官方五段写法：整体一句话（谁、在哪、光线材质、风格、镜头基调）+ 素材用途 + 分时间段动作与运镜 + 声音 + 收尾与禁忌。',
      content: [
        '【整体】',
        '{{人物描述}}在{{场景描述}}中完成人物与穿搭替换，{{风格描述}}；镜头基调与参考视频一致。{{用户要求}}',
        '【素材用途】',
        '{{素材职责}}',
        '参考视频只借动作、运镜、节奏与转场：{{深度说明}}；{{参考视频内容}}{{视频时长说明}}画幅 {{比例}}，总时长约 {{时长}} 秒。',
        '【时间轴】',
        '{{动作镜头表}}',
        '【声音】',
        '沿用参考视频的环境声、动作音效、配乐与转场节奏并与画面同步；原片无对白则不新增台词。',
        '【收尾与禁忌】',
        '收尾画面与声音状态与参考视频一致；不新增字幕、水印与多余人物。',
        '{{约束}}'
      ].join('\n')
    },
    {
      id: 'happywan-official',
      name: 'HappyWan 官方格式',
      kind: 'dna',
      scene: '阿里云百炼 HappyWan 视频生成 Prompt 指南',
      modelHint: 'HappyWan / HappyWan Prime',
      desc: '官方「高级公式」：概要 + 参考素材绑定 + 整体设定（场景、主体、美学、全局控制）+ 分镜设计。',
      content: [
        '【概要】',
        '{{人物描述}}在{{场景描述}}中完成人物与穿搭替换，{{风格描述}}；{{用户要求}}',
        '【参考素材绑定】',
        '{{素材职责}}',
        '参考视频用于动作、运镜与节奏：{{深度说明}}；{{参考视频内容}}{{视频时长说明}}画幅 {{比例}}，总时长 {{时长}} 秒。',
        '【整体设定】',
        '场景：{{场景描述}}',
        '主体：{{人物描述}}',
        '美学：{{风格描述}}',
        '全局控制：{{约束}}',
        '【分镜设计】',
        '{{动作镜头表}}'
      ].join('\n')
    }
  ];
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
    },
    ...officialTemplates()
  ];
}

function normalizeStore(store) {
  const presets = presetTemplates();
  let items = Array.isArray(store?.items) ? store.items : [];
  // 移除早期预置、非用户上传的模板，防止复活
  const legacyPresetIds = new Set(['clone-compact', 'clone-variation', 'ecom-showcase', 'travel-mood']);
  items = items.filter(x => x && x.id && !legacyPresetIds.has(x.id));
  // 确保用户上传的原始模板存在（保留其已有内容，不覆盖用户编辑）
  for (const p of presets) {
    const exists = items.find(x => x.id === p.id);
    if (!exists) items.push({ ...p, content: p.content || '全局视听DNA：\n{{视频类型与风格定位}}' });
  }
  // 深度捕捉文案：迁移到与最新参考提示词一致的结构（去掉多余的「全局视听DNA」「人物/动物固有资产」「特殊约束」段落，
  // 并改为按字段注入；仅当仍是旧版原始模板时自动升级，不影响用户自行改写的模板）
  const depthTpl = items.find(x => x.id === 'clone-depth');
  if (depthTpl && typeof depthTpl.content === 'string') {
    depthTpl.content = depthTpl.content.replace('原片实拍分辨率{{分辨率}}', '成片分辨率{{分辨率}}');
    const legacyShape = depthTpl.content.includes('全局视听DNA') && depthTpl.content.includes('【人物/动物固有资产】');
    if (legacyShape) {
      const fresh = readLegacyFull();
      if (fresh && fresh.trim()) depthTpl.content = fresh;
    }
  }
  // 官方格式模板随版本更新同步正文（避免旧模板残留）
  const officialIds = new Set(officialTemplates().map(p => p.id));
  for (const p of presets) {
    if (!officialIds.has(p.id)) continue;
    const cur = items.find(x => x.id === p.id);
    if (cur) Object.assign(cur, p, { id: p.id });
  }
  items = items.filter(x => x && x.id && typeof x.content === 'string');
  // 头部模板固定靠前，便于在复刻页直接选到
  const headIds = ['clone-depth', 'clone-story'];
  const head = headIds.map(id => items.find(x => x.id === id)).filter(Boolean);
  items = [...head, ...items.filter(x => !headIds.includes(x.id))];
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
