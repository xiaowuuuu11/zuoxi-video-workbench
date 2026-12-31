// 豆包（火山方舟 Ark）视觉理解：看参考图片 + 参考视频抽帧，输出结构化的主体/服装/动作/镜头描述
const fs = require('fs');
const path = require('path');
const runtime = require('./scripts/runtime');

const DEFAULT_BASE = 'https://ark.cn-beijing.volces.com/api/v3';
const USAGE_LABELS = { upper: '上身图/穿搭图', portrait: '人物大头照', flatlay: '服装平铺图', scene: '场景/背景参考', other: '其他参考图' };

function visionReady(v) {
  return !!(v && v.enabled && v.baseUrl && v.apiKey && v.model);
}

function imageDataUrl(file, mime) {
  const buf = fs.readFileSync(file);
  const mt = mime || (/\.png$/i.test(file) ? 'image/png' : /\.webp$/i.test(file) ? 'image/webp' : 'image/jpeg');
  return `data:${mt};base64,${buf.toString('base64')}`;
}

async function chat(v, opts) {
  const { messages, maxTokens = 2400, temperature = 0.2, json = false, timeoutMs = 120000, disableThinking = false } = opts;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const body = { model: v.model, messages, max_tokens: maxTokens, temperature };
      if (json) body.response_format = { type: 'json_object' };
      if (disableThinking && attempt === 0) body.thinking = { type: 'disabled' };
      const res = await fetch(String(v.baseUrl || DEFAULT_BASE).replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + v.apiKey },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const text = await res.text();
      let j = null;
      try { j = JSON.parse(text); } catch {}
      if (!res.ok || !j) {
        const msg = j?.error?.message || j?.message || String(text || '').slice(0, 300);
        // 部分模型不支持 thinking 参数时自动去掉重试一次
        if (res.status === 400 && disableThinking && attempt === 0 && /thinking/i.test(msg)) continue;
        return { ok: false, status: res.status, error: msg };
      }
      return {
        ok: true,
        content: j.choices?.[0]?.message?.content || '',
        finishReason: j.choices?.[0]?.finish_reason || null,
        usage: j.usage || null,
        model: j.model || v.model
      };
    } catch (e) {
      return { ok: false, error: e.name === 'AbortError' ? `豆包接口超时（${Math.round(timeoutMs / 1000)} 秒）` : (e.message || String(e)) };
    } finally {
      clearTimeout(timer);
    }
  }
}

function extractJson(text) {
  if (!text) return null;
  const s = String(text).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

// 批量把大图压缩为最长边 1024 的 JPEG（缓存），降低多图请求体积并避免大图丢图
function downscaleForVision(files, timeoutMs = 30000) {
  return new Promise((resolve) => {
    if (!files.length) return resolve({});
    const pyCode = [
      'import sys, os, json, hashlib',
      'from PIL import Image',
      'Image.MAX_IMAGE_PIXELS = None',
      'cache_dir = sys.argv[1]',
      'os.makedirs(cache_dir, exist_ok=True)',
      'files = json.loads(sys.argv[2])',
      'out = {}',
      'for f in files:',
      '    try:',
      '        st = os.stat(f)',
      '        key = hashlib.md5((f + ":" + str(st.st_mtime_ns) + ":" + str(st.st_size)).encode("utf-8")).hexdigest() + ".jpg"',
      '        dst = os.path.join(cache_dir, key)',
      '        if not os.path.exists(dst):',
      '            im = Image.open(f)',
      '            im = im.convert("RGB")',
      '            im.thumbnail((1024, 1024), Image.LANCZOS)',
      '            im.save(dst, "JPEG", quality=85)',
      '        out[f] = dst',
      '    except Exception:',
      '        pass',
      'print(json.dumps(out))'
    ].join('\n');
    const cacheDir = path.join(__dirname, 'data', 'tmp_vision_cache');
    const { spawn } = require('child_process');
    const child = spawn(runtime.pythonExe(), ['-c', pyCode, cacheDir, JSON.stringify(files)], { windowsHide: true, cwd: __dirname });
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch {} resolve({}); }, timeoutMs);
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    child.on('error', () => { clearTimeout(timer); resolve({}); });
    child.on('close', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(out.trim())); } catch { resolve({}); }
    });
  });
}

function buildSystemPrompt(withImages, withVideo) {
  const parts = ['你是电商短视频爆款复刻的素材分析导演。你要看图、看参考视频抽帧，用中文输出严格 JSON（不要 markdown 代码块）。'];
  const videoSchema = '{ "genre": "视频类型与媒介定位（如：秋日复古风童装针织穿搭展示短视频，暖调治愈实拍质感，氛围美学一句话）", "subjects": "原视频人物(成片要替换)", "scene": "拍摄环境/背景与整体空间", "sceneRule": "贯穿全片的场景清单与切换顺序+窗外/背景随镜头的变化", "tone": "色调与光影弧线（光源、主色调、阴影质感、收尾）", "cameraGrammar": "运镜与镜头语法（有哪些运镜：固定/摇/移/拉远等，焦段、景深、稳定性）", "editRhythm": "剪辑与节奏（切换频率、转场方式、节奏氛围）", "sound": "声音基调（配乐风格、环境声/动作音效、有无对白）", "continuity": "跨片段连续规则（五官发型穿搭一致性、光线与音乐连续性、保留的前景元素）", "firstFrame": "开篇第一帧具体画面（地点、人物姿态与画面落点）", "lastFrame": "收尾定格画面与声音收束", "summary": "整体内容一句话", "shots": [ { "start": 0, "end": 3, "scene": "本镜头的具体场景/背景/窗外景观", "lighting": "本镜头的入光方向、光线色调与材质氛围", "action": "具体动作/姿态/表情/互动（写清起始姿态到结束动作）", "camera": "景别/机位/焦段/运镜", "transition": "转场（如 硬切 / 无）", "sound": "本镜头的声音细节（音乐+脚步声/衣物摩擦/物品声等）" } ], "pace": "剪辑节奏", "bgm": "配乐与声音概况" }';
  if (withImages && withVideo) {
    parts.push('JSON 结构（先输出 video，再输出 images，确保视频分镜完整不被截断）：');
    parts.push('{ "video": ' + videoSchema + ', "images": [ { "index": 1, "usage": "upper|portrait|flatlay|scene|other", "usageLabel": "上身图/穿搭图|人物大头照|服装平铺图|场景/背景参考|其他参考图", "subject": "人物五官发型/商品主体特征(不含货号)", "outfit": "精确穿搭：品类/颜色/版型/领帽/面料/绗缝/拉链/口袋/图案/鞋包", "scene": "背景", "style": "光线色调画质" } ] }');
  } else if (withImages) {
    parts.push('JSON 结构：{ "images": [ { "index": 图片序号整数, "usage": "upper|portrait|flatlay|scene|other", "usageLabel": "上身图/穿搭图|人物大头照|服装平铺图|场景/背景参考|其他参考图", "subject": "人物五官发型/商品主体特征(不含货号)", "outfit": "精确穿搭：品类/颜色/版型/领帽/面料/绗缝/拉链/口袋/图案/鞋包", "scene": "背景", "style": "光线色调画质" } ] }');
  } else {
    parts.push('JSON 结构：{ "video": ' + videoSchema + ' }');
  }
  parts.push('硬性要求：');
  if (withImages) parts.push('1. images 数组必须包含请求里每一张“参考图片 N”，index 必须等于 N（原样整数），严禁合并相似图、严禁漏图、严禁改序号。');
  parts.push('2. 衣服颜色必须是服装真实颜色，严禁把白底/棚拍背景色写成衣服颜色（白底上的黑衣服就写黑色）；只客观描述看到的细节，不要把货号/文件名写进 subject。');
  if (withVideo) parts.push('3. video.shots 的 start/end 按抽帧时间戳推断，覆盖 0 到视频总时长，动作写具体：每镜的场景/光影/声音必须写该镜头特有的细节，不要每镜写同一句。');
  parts.push('4. genre/tone/cameraGrammar/editRhythm/sound/continuity/firstFrame/lastFrame 面向视频生成提示词，用自然、具体的中文描述，不要写“参考视频”这类元指令。');
  parts.push('文字精炼准确（每图 outfit 约 60–110 字、subject 约 30–50 字；video 各字段每项约 20–80 字），保证 JSON 完整闭合。');
  return parts.join('\n');
}

async function callVisionItems(vision, { imageItems, frameItems, brief, videoDuration, maxTokens, timeoutMs }) {
  const withImages = imageItems.length > 0;
  const withVideo = frameItems.length > 0;
  const userContent = [{ type: 'text', text: `请分析以下素材（共 ${imageItems.length} 张参考图片${withVideo ? `、${frameItems.length} 张参考视频抽帧` : ''}）。${videoDuration ? `参考视频总时长约 ${Number(videoDuration).toFixed(1)} 秒。` : ''}${brief ? `用户要求概述：${brief}` : ''}` }];
  for (const it of imageItems) {
    userContent.push({ type: 'text', text: it.label });
    userContent.push({ type: 'image_url', image_url: { url: it.dataUrl } });
  }
  for (const it of frameItems) {
    userContent.push({ type: 'text', text: it.label });
    userContent.push({ type: 'image_url', image_url: { url: it.dataUrl } });
  }
  const r = await chat(vision, {
    messages: [{ role: 'system', content: buildSystemPrompt(withImages, withVideo) }, { role: 'user', content: userContent }],
    maxTokens, temperature: 0.15, json: true, timeoutMs, disableThinking: true
  });
  if (!r.ok) return r;
  const data = extractJson(r.content);
  if (!data) return { ok: false, error: '豆包返回内容无法解析为 JSON（finish=' + (r.finishReason || '?') + '）：' + String(r.content || '').slice(0, 160), finishReason: r.finishReason };
  return { ok: true, data, model: r.model, usage: r.usage, finishReason: r.finishReason };
}

function validImageEntry(v) {
  return v && Number.isFinite(Number(v.index)) && Number(v.index) >= 1 && (String(v.outfit || '').trim() || String(v.subject || '').trim());
}

// 让豆包看图（参考图 + 参考视频抽帧），带多级漏图补识别，返回完整结构化描述
async function describeAssets({ images = [], frames = [], brief = '', videoDuration = null, vision }) {
  if (!visionReady(vision)) return { ok: false, error: '豆包视觉未配置（缺少 baseUrl / apiKey / model）' };
  const validImgs = images.filter(im => im.file && fs.existsSync(im.file));
  const allPaths = [...validImgs.map(im => im.file), ...frames.filter(f => f.file && fs.existsSync(f.file)).map(f => f.file)];
  const scaledMap = await downscaleForVision(allPaths);
  const urlOf = f => {
    const p = scaledMap[f] || f;
    return /\.jpg$/i.test(p) ? imageDataUrl(p, 'image/jpeg') : imageDataUrl(p);
  };

  const imgItems = [];
  images.forEach((im, i) => {
    if (!im.file || !fs.existsSync(im.file)) return;
    imgItems.push({ kind: 'image', index: i + 1, label: `参考图片 ${i + 1}（本张序号就是 ${i + 1}）`, dataUrl: urlOf(im.file) });
  });
  const frameItems = frames.filter(f => f.file && fs.existsSync(f.file)).map((f, i) => ({
    kind: 'frame', index: i + 1, label: `参考视频抽帧 ${i + 1}（约 ${Number(f.t).toFixed(1)} 秒）`, dataUrl: urlOf(f.file)
  }));
  if (!imgItems.length && !frameItems.length) return { ok: false, error: '没有可分析的图片或视频帧' };

  const expectedIdx = imgItems.map(x => x.index);
  const mergedImgs = new Map();
  let mergedVideo = null;
  const usages = [];
  let lastModel = vision.model;

  const absorb = (res) => {
    if (!res?.ok) return;
    lastModel = res.model || lastModel;
    if (res.usage) usages.push(res.usage);
    if (Array.isArray(res.data?.images)) {
      for (const v of res.data.images) {
        if (!validImageEntry(v)) continue;
        const idx = Number(v.index);
        if (expectedIdx.includes(idx)) mergedImgs.set(idx, { ...v, index: idx });
      }
    }
    if (res.data?.video && (res.data.video.summary || (Array.isArray(res.data.video.shots) && res.data.video.shots.length))) {
      mergedVideo = res.data.video;
    }
  };

  // 第 1 轮：全量识别（图 + 帧）
  const r1 = await callVisionItems(vision, { imageItems: imgItems, frameItems, brief, videoDuration, maxTokens: 12000, timeoutMs: 150000 });
  if (!r1.ok && !imgItems.length) return { ok: false, error: r1.error, status: r1.status };
  absorb(r1);

  const missingImgs = () => expectedIdx.filter(i => !mergedImgs.has(i));
  const needVideo = () => frameItems.length > 0 && (!mergedVideo || !Array.isArray(mergedVideo.shots) || !mergedVideo.shots.length);

  // 第 2 轮：漏图与漏视频分开并行补，避免再互相挤占输出
  const round2Tasks = [];
  if (missingImgs().length) {
    const missItems = imgItems.filter(x => missingImgs().includes(x.index));
    round2Tasks.push(callVisionItems(vision, { imageItems: missItems, frameItems: [], brief, videoDuration, maxTokens: 6000, timeoutMs: 120000 }).then(absorb).catch(() => {}));
  }
  if (needVideo()) {
    round2Tasks.push(callVisionItems(vision, { imageItems: [], frameItems, brief, videoDuration, maxTokens: 6000, timeoutMs: 120000 }).then(absorb).catch(() => {}));
  }
  if (round2Tasks.length) await Promise.all(round2Tasks);

  // 第 3 轮：仍漏的单张图逐张并行单补（最多同时 4 个）
  const still = missingImgs();
  if (still.length) {
    for (let k = 0; k < still.length; k += 4) {
      const batch = still.slice(k, k + 4);
      await Promise.all(batch.map(idx => {
        const item = imgItems.find(x => x.index === idx);
        return callVisionItems(vision, { imageItems: [item], frameItems: [], brief, videoDuration, maxTokens: 2000, timeoutMs: 90000 }).then(absorb).catch(() => {});
      }));
    }
  }

  const finalMissing = missingImgs();
  if (!mergedImgs.size && imgItems.length && !mergedVideo) {
    const errMsg = r1.ok ? '豆包未返回有效图片识别结果' : r1.error;
    return { ok: false, error: errMsg || '豆包识别失败' };
  }

  const totalPromptTokens = usages.reduce((s, u) => s + (u.prompt_tokens || 0), 0);
  const totalCompletionTokens = usages.reduce((s, u) => s + (u.completion_tokens || 0), 0);
  return {
    ok: true,
    data: { images: [...mergedImgs.values()].sort((a, b) => a.index - b.index), video: mergedVideo },
    model: lastModel,
    usage: { prompt_tokens: totalPromptTokens, completion_tokens: totalCompletionTokens, calls: usages.length },
    imageCount: images.length,
    frameCount: frameItems.length,
    missingIndices: finalMissing
  };
}

// 把豆包描述合并进本地分析结果（严格按原始图号 i+1 对齐）
function mergeAnalysis(analysis, vdata, meta = {}) {
  const allImgs = analysis.images || [];
  const vimgs = Array.isArray(vdata?.images) ? vdata.images : [];
  const byIdx = new Map();
  for (const v of vimgs) {
    const idx = Number(v.index);
    if (Number.isFinite(idx) && idx >= 1 && validImageEntry(v)) byIdx.set(idx, v);
  }
  allImgs.forEach((im, i) => {
    if (im.error) return;
    const v = byIdx.get(i + 1);
    if (!v) { im.analysisSource = 'none'; return; }
    const usage = ['upper', 'portrait', 'flatlay', 'scene', 'other'].includes(v.usage) ? v.usage : 'other';
    im.usage = usage;
    im.usageLabel = v.usageLabel && USAGE_LABELS[usage] ? (USAGE_LABELS[usage]) : (USAGE_LABELS[usage] || v.usageLabel || '参考图');
    im.visionSubject = v.subject || '';
    im.outfit = v.outfit || '';
    const parts = [];
    if (v.subject) parts.push('主体：' + v.subject);
    if (v.outfit) parts.push('服装/配饰：' + v.outfit);
    if (parts.length) im.subject = parts.join('；');
    if (v.scene) im.scene = v.scene;
    if (v.style) { im.style = v.style; im.tone = v.style; }
    im.type = im.usageLabel;
    im.role = ({ upper: '目标人物与穿搭参考', portrait: '人物五官与发型参考', flatlay: '服装款式与细节参考', scene: '场景氛围参考', other: '视觉参考' })[usage] || '参考素材';
    im.analysisSource = 'doubao';
  });

  const imgs = allImgs.filter(x => !x.error);
  const s = analysis.summary = analysis.summary || {};
  const usageCounter = {};
  for (const im of imgs) usageCounter[im.usage || 'other'] = (usageCounter[im.usage || 'other'] || 0) + 1;
  s.usageDistribution = usageCounter;
  s.usageLabels = {};
  for (const k of Object.keys(usageCounter)) s.usageLabels[k] = USAGE_LABELS[k] || k;
  if (usageCounter.upper) {
    s.plan = 'upper'; s.planDesc = '直接使用上身图（人物+目标穿搭）作为替换主体与服装参考';
  } else if (usageCounter.portrait && usageCounter.flatlay) {
    s.plan = 'portrait_flatlay'; s.planDesc = '人物大头照用于确定五官、发型与人物形象，服装平铺图用于确定服装款式、颜色与细节';
  } else if (usageCounter.portrait) {
    s.plan = 'portrait_only'; s.planDesc = '使用人物大头照确定人物形象，服装按用户要求描述';
  } else if (usageCounter.flatlay) {
    s.plan = 'flatlay_only'; s.planDesc = '使用服装平铺图确定服装款式与细节，人物按用户要求描述';
  } else {
    s.plan = 'other'; s.planDesc = '使用参考图片作为主体与视觉参考';
  }
  s.subjects = [...new Set(imgs.map(x => x.subject).filter(Boolean))].slice(0, 6);
  s.scenes = [...new Set(imgs.map(x => x.scene).filter(Boolean))].slice(0, 6);
  s.tone = [...new Set(imgs.filter(x => x.analysisSource === 'doubao').map(x => x.tone).filter(Boolean))].slice(0, 3).join('；');
  s.keywords = [];
  const td = {};
  for (const im of imgs) td[im.usageLabel] = (td[im.usageLabel] || 0) + 1;
  s.typeDistribution = td;

  if (vdata?.video) {
    const v = vdata.video;
    analysis.video = analysis.video || {};
    if (v.summary) analysis.video.summary = v.summary;
    if (v.subject) analysis.video.originalSubject = v.subject;
    if (v.scene) analysis.video.scene = v.scene;
    if (v.pace) analysis.video.pace = v.pace;
    if (v.bgm) analysis.video.bgm = v.bgm;
    if (v.genre) analysis.video.genre = String(v.genre).trim();
    if (v.sceneRule) analysis.video.sceneRule = String(v.sceneRule).trim();
    if (v.tone) analysis.video.tone = String(v.tone).trim();
    if (v.cameraGrammar) analysis.video.cameraGrammar = String(v.cameraGrammar).trim();
    if (v.editRhythm) analysis.video.editRhythm = String(v.editRhythm).trim();
    if (v.sound) analysis.video.sound = String(v.sound).trim();
    if (v.continuity) analysis.video.continuity = String(v.continuity).trim();
    if (v.firstFrame) analysis.video.firstFrame = String(v.firstFrame).trim();
    if (v.lastFrame) analysis.video.lastFrame = String(v.lastFrame).trim();
    if (Array.isArray(v.shots) && v.shots.length) {
      analysis.video.shots = v.shots
        .map(x => ({
          start: Number(x.start) || 0,
          end: Number(x.end) || 0,
          scene: String(x.scene || '').trim(),
          lighting: String(x.lighting || '').trim(),
          sound: String(x.sound || '').trim(),
          action: String(x.action || '').trim(),
          camera: String(x.camera || '').trim(),
          transition: String(x.transition || '').trim()
        }))
        .filter(x => x.action || x.camera)
        .sort((a, b) => a.start - b.start);
    }
  }
  analysis.visionMeta = { provider: 'doubao', model: meta.model || null, imageCount: meta.imageCount || 0, frameCount: meta.frameCount || 0, missingIndices: meta.missingIndices || [], usage: meta.usage || null, at: new Date().toISOString() };
  return analysis;
}

module.exports = { visionReady, chat, describeAssets, mergeAnalysis, extractJson, DEFAULT_BASE, USAGE_LABELS };
