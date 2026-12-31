// RunningHub LLM（OpenAI 兼容协议）：用 Gemini 等大模型「思考」并改写最终视频提示词
const DEFAULT_BASE = 'https://llm.runninghub.cn/v1';
// 国内站 LLM 网关当前实际提供的模型中较适合长文提示词改写的默认项（可通过 /models 动态拉取更新）
const DEFAULT_MODEL = 'deepseek/deepseek-v4-pro';
const FALLBACK_MODELS = [
  'deepseek/deepseek-v4-pro',
  'qwen/qwen3.8-max',
  'moonshotai/kimi-k3.1-pro',
  'bytedance/doubao-seed-2.1-pro',
  'glm/glm-5.4',
  'deepseek/deepseek-v4.1-flash',
  'qwen/qwen3.8-flash-next'
];

function normalizeBase(baseUrl) {
  let b = String(baseUrl || DEFAULT_BASE).trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(b)) b = b.replace(/\/chat\/completions$/i, '');
  if (/\/models$/i.test(b)) b = b.replace(/\/models$/i, '');
  return b;
}

function promptAiReady(cfg) {
  return !!(cfg && cfg.enabled !== false && cfg.baseUrl && cfg.apiKey && cfg.model);
}

async function chat(cfg, opts = {}) {
  const {
    messages,
    maxTokens = 8000,
    temperature = 0.5,
    timeoutMs = 240000,
    json = false
  } = opts;
  const base = normalizeBase(cfg.baseUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const body = {
      model: String(cfg.model || DEFAULT_MODEL).trim(),
      messages,
      max_tokens: maxTokens,
      temperature
    };
    if (json) body.response_format = { type: 'json_object' };
    const res = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + String(cfg.apiKey || '').trim() },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch {}
    if (!res.ok || !j) {
      const msg = j?.error?.message || j?.message || String(text || '').slice(0, 400) || ('HTTP ' + res.status);
      return { ok: false, status: res.status, error: msg };
    }
    const choice = j.choices?.[0] || {};
    return {
      ok: true,
      content: choice.message?.content || '',
      reasoning: choice.message?.reasoning_content || '',
      finishReason: choice.finish_reason || null,
      usage: j.usage || null,
      model: j.model || body.model
    };
  } catch (e) {
    const raw = e.message || String(e);
    const msg = /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|socket/i.test(raw)
      ? '无法连接 RunningHub LLM（请检查 Base URL、网络或代理设置）'
      : raw;
    return { ok: false, error: e.name === 'AbortError' ? `RunningHub LLM 接口超时（${Math.round(timeoutMs / 1000)} 秒）` : msg };
  } finally {
    clearTimeout(timer);
  }
}

async function listModels(cfg, timeoutMs = 30000) {
  const base = normalizeBase(cfg?.baseUrl);
  const key = String(cfg?.apiKey || '').trim();
  if (!key) return { ok: false, error: '请先填写 RunningHub API Key', models: FALLBACK_MODELS };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(base + '/models', {
      headers: { Authorization: 'Bearer ' + key },
      signal: ctrl.signal
    });
    const text = await res.text();
    let j = null;
    try { j = JSON.parse(text); } catch {}
    if (!res.ok || !j) {
      return { ok: false, error: (j?.error?.message || j?.message || String(text || '').slice(0, 200) || ('HTTP ' + res.status)), models: FALLBACK_MODELS };
    }
    const arr = Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : [];
    const ids = arr.map(x => (typeof x === 'string' ? x : x.id || x.name || '')).filter(Boolean);
    return { ok: true, models: ids.length ? ids : FALLBACK_MODELS };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? '获取模型列表超时' : (e.message || String(e)), models: FALLBACK_MODELS };
  } finally {
    clearTimeout(timer);
  }
}

function stripFences(text) {
  return String(text || '')
    .replace(/^\s*```[a-zA-Z]*\s*\n?/, '')
    .replace(/\n?\s*```\s*$/, '')
    .replace(/^\s*(?:最终提示词|提示词|Prompt)[：:]\s*/i, '')
    .trim();
}

function buildFacts(analysis, params) {
  const v = analysis?.video || {};
  const s = analysis?.summary || {};
  const images = (analysis?.images || []).filter(x => !x.error).map((im, i) => ({
    序号: i + 1,
    文件名: im.name || im.fileName || '',
    用途: im.usageLabel || im.usage || '',
    主体: im.visionSubject || '',
    穿搭: im.outfit || '',
    场景: im.scene || '',
    风格: im.style || '',
    综合描述: im.subject || ''
  }));
  return {
    生成参数: {
      比例: params.ratio,
      分辨率: params.resolution,
      成片时长秒: params.duration,
      生成模型: params.modelName || params.model,
      字数上限: params.promptMax || null
    },
    用户要求: params.brief || '',
    主体与素材: images,
    参考视频: {
      整体内容: v.summary || '',
      视频类型与媒介: v.genre || '',
      场景与空间规则: v.sceneRule || v.scene || '',
      色调与光影: v.tone || s.tone || '',
      镜头语法: v.cameraGrammar || '',
      剪辑与节奏: v.editRhythm || v.pace || '',
      声音: v.sound || v.bgm || '',
      连续性: v.continuity || '',
      第一帧: v.firstFrame || '',
      最后一帧: v.lastFrame || '',
      原始时长: v.duration || null,
      分镜: (v.shots || []).map(x => ({
        原始起止: `${x.start}-${x.end}秒`,
        场景: x.scene || '',
        光影: x.lighting || '',
        动作: x.action || '',
        镜头: x.camera || '',
        转场: x.transition || '',
        声音: x.sound || ''
      }))
    }
  };
}

function buildSystemPrompt({ promptMax, storyMode }) {
  const lines = [
    '你是资深 AI 短视频提示词导演，擅长把结构化分镜资料改写成可直接交给视频生成模型的最终提示词。',
    '工作方式：先在心里核对素材、参考视频分镜、生成参数与用户要求是否一致，再逐字段、逐分镜写出具体成片描述，最后只输出最终提示词正文。',
    '硬性要求：',
    '1. 严格保留所给模板的字段结构与顺序（如模板含 全局视听DNA、画幅与载体、视频类型与媒介、核心主体资产、场景与世界规则、全片色调与光影弧线、影像质感与镜头语法、剪辑与节奏、声音基调、跨片段连续规则、拉片段、人物固有资产、固定锚点、起始衔接状态、各时间段分镜块、结束交接状态、特殊约束 等，模板里有什么字段就必须按原顺序全部保留）。',
    '2. 正文以「成片最终呈现」的口吻写作，禁止出现“沿用参考视频”“对齐参考视频”“与参考视频同时间点同步”“把原片人物替换为…”这类元指令；只有“拉片段 01｜原片 0-X秒｜模型时长X秒”这个标题保留模板已有写法。',
    '3. 每个时间段块都要写该镜头特有的内容：画面主体与表演写清当段场景、人物姿态动作的起止；镜头调度写清景别/机位/运镜/焦段；影像渲染写当段入光方向、色调与材质细节；声音叙事写当段配乐与具体环境声/动作音效。不同段落的影像渲染与声音叙事严禁重复同一句。',
    '4. 时间戳必须与草稿中每个时间段的起止时间完全一致，不得增删或合并时间段。',
    '5. 只能使用资料中的事实与草稿中的人物/服装/场景信息；不得编造品牌、货号、价格、功效；人物年龄外貌、穿搭颜色材质、动作顺序、镜头顺序不得改变；资料里的素材编号（方括号标签如 [xxx]）原样保留在核心主体资产中。用户要求在合规前提下优先体现。',
    '6. 画幅、分辨率、成片时长、生成模型必须与生成参数一致；总时长必须与「拉片段 01」标题里的模型时长一致。',
    '7. 不要输出解释、思考过程、标题说明或 markdown 代码围栏，只输出提示词正文本身。' + (promptMax ? `提示词总长度控制在 ${promptMax} 个字符以内。` : '')
  ];
  if (storyMode) {
    lines.push('8. 这是剧情模式：分镜按时间顺序推进表演与情节，同一时间段内若包含多个连续动作节拍，可拆成多个节拍，节拍标题单独成行并以「｜」开头（例如「｜翻起裤脚，露出裤子绒里」），后面紧跟该节拍的具体动作、镜头与光影描述；节拍仍须落在该时间段的起止时间内，不得新增或挪动时间段。【人物固有资产】写主角固定外形与穿搭，【特殊约束】写成片禁止项与动作气质要求，必须具体、可执行、与资料一致。');
  }
  return lines.join('\n');
}

function validatePrompt(text, draft, promptMax) {
  const t = String(text || '').trim();
  if (!t) return 'AI 返回为空';
  for (const key of ['拉片段', '画面主体与表演', '人物固有资产', '特殊约束']) {
    if (draft.includes(key) && !t.includes(key)) return `AI 输出缺少「${key}」结构`;
  }
  if (promptMax && t.length > Math.floor(promptMax * 1.08)) return `AI 输出超出字数上限（${t.length}/${promptMax}）`;
  if (t.length < Math.min(200, draft.length * 0.4)) return 'AI 输出过短';
  return '';
}

async function writePrompt({ cfg, draft, analysis, params, template }) {
  if (!promptAiReady(cfg)) return { ok: false, error: 'AI 写提示词未配置（缺少 RunningHub API Key 或模型名）' };
  const facts = buildFacts(analysis, params);
  const tplText = String(template || '');
  const storyMode = /【特殊约束】|【人物固有资产】/.test(tplText) || /人物固有资产|特殊约束/.test(String(draft || ''));
  const timeoutMs = Number(cfg.timeoutMs) || 240000;
  const maxTokens = Number(cfg.maxTokens) || 8000;
  const messages = [
    { role: 'system', content: buildSystemPrompt({ promptMax: params.promptMax, storyMode }) },
    {
      role: 'user',
      content: [
        '【资料（唯一事实来源）】',
        JSON.stringify(facts, null, 1),
        '',
        '【模板结构（必须保留字段与分段时间戳）】',
        String(template || '').trim(),
        '',
        '【草稿（已按参数生成，可在此基础上深化改写）】',
        String(draft || '').trim(),
        '',
        '请按模板结构输出最终提示词正文。'
      ].join('\n')
    }
  ];
  let r = await chat(cfg, { messages, maxTokens, temperature: Number(cfg.temperature) >= 0 ? Number(cfg.temperature) : 0.5, timeoutMs });
  if (!r.ok) return { ok: false, error: r.error || 'RunningHub LLM 调用失败', status: r.status };
  let prompt = stripFences(r.content);
  let problem = validatePrompt(prompt, draft, params.promptMax);
  if (problem) {
    // 校验不通过时带着问题重试一次，让模型自我修正
    const retry = await chat(cfg, {
      messages: [
        ...messages,
        { role: 'assistant', content: r.content || '' },
        { role: 'user', content: `上一次输出不合格：${problem}。请严格保留模板结构与所有时间戳，只输出修正后的完整提示词正文，不要解释。` }
      ],
      maxTokens, temperature: 0.3, timeoutMs
    });
    if (retry.ok) {
      const p2 = stripFences(retry.content);
      const prob2 = validatePrompt(p2, draft, params.promptMax);
      if (!prob2) { prompt = p2; r = retry; problem = ''; }
      else problem = prob2;
    }
  }
  if (problem) return { ok: false, error: problem, model: r.model || cfg.model };
  return { ok: true, prompt, model: r.model || cfg.model, usage: r.usage || null };
}

module.exports = { DEFAULT_BASE, DEFAULT_MODEL, FALLBACK_MODELS, promptAiReady, chat, listModels, writePrompt, stripFences };
