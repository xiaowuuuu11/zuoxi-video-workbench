// 爆款视频复刻引擎：素材分析、自动时长、按模型控制图片张数、结构化提示词生成
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const runtime = require('./scripts/runtime');

const ROOT = __dirname;
const ANALYZER = path.join(ROOT, 'analyze_assets.py');
const TEMPLATE_FILE = path.join(ROOT, 'assets', 'prompt-template.txt');

function runPython(script, args) {
  return new Promise((resolve) => {
    const child = spawn(runtime.pythonExe(), [script, ...args], { windowsHide: true, cwd: ROOT });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', err => resolve({ ok: false, error: err.message }));
    child.on('close', code => {
      if (code !== 0) return resolve({ ok: false, error: stderr.trim().slice(-800) || '分析脚本执行失败' });
      try {
        const lines = stdout.split(/\r?\n/).filter(l => l.trim().startsWith('{'));
        resolve({ ok: true, data: JSON.parse(lines[lines.length - 1]) });
      } catch (e) {
        resolve({ ok: false, error: '解析分析结果失败：' + e.message });
      }
    });
  });
}

async function analyzeAssets({ images, video, vision }) {
  const payload = { images: images || [], video: video || null, vision: vision || null };
  const tmp = path.join(os.tmpdir(), `leftxi_analyze_${crypto.randomBytes(4).toString('hex')}.json`);
  fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
  try {
    return await runPython(ANALYZER, [tmp]);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

// 按模式取时长规格：first_last_frame 用 flf，否则 m2v（回退 flf）
function durationSpecOf(modelSpec, mode = 'm2v') {
  if (!modelSpec) return null;
  if (mode === 'first_last_frame') return modelSpec.flf?.duration || modelSpec.m2v?.duration || null;
  if (mode === 't2v') return modelSpec.t2v?.duration || modelSpec.m2v?.duration || null;
  return modelSpec.m2v?.duration || modelSpec.flf?.duration || null;
}

// 按模型规格计算最合适的时长（自动，不允许人工选择）
function durationRangeOf(d) {
  if (!d) return { min: 4, max: 30, step: 1, values: null };
  if (Array.isArray(d.values) && d.values.length) {
    const vals = d.values.map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    if (vals.length) return { min: vals[0], max: vals[vals.length - 1], step: d.step ?? 1, values: vals };
  }
  return { min: d.min ?? 4, max: d.max ?? 30, step: d.step ?? 1, values: null };
}

// 按模型规格把手动时长校正到允许值
function clampDuration(d, raw) {
  const r = durationRangeOf(d);
  const n = Number(raw);
  const clamped = Math.min(r.max, Math.max(r.min, Number.isFinite(n) ? n : r.min));
  let v = r.min + Math.round((clamped - r.min) / (r.step || 1)) * (r.step || 1);
  if (r.values && r.values.length) {
    v = r.values.reduce((best, cur) => Math.abs(cur - clamped) < Math.abs(best - clamped) ? cur : best, r.values[0]);
  }
  return Math.min(r.max, Math.max(r.min, v));
}

function autoDuration(modelSpec, referenceSeconds, fallback = 10, mode = 'm2v') {
  const d = durationRangeOf(durationSpecOf(modelSpec, mode));
  const min = d.min;
  const max = d.max;
  const step = d.step || 1;
  const raw = Number(referenceSeconds) > 0 ? Number(referenceSeconds) : Number(fallback);
  const clamped = Math.min(max, Math.max(min, raw));
  let v = min + Math.round((clamped - min) / step) * step;
  if (d.values && d.values.length) {
    v = d.values.reduce((best, cur) => Math.abs(cur - clamped) < Math.abs(best - clamped) ? cur : best, d.values[0]);
  }
  v = Math.min(max, Math.max(min, v));
  return {
    duration: v,
    reason: Number(referenceSeconds) > 0
      ? `参考视频约 ${Number(referenceSeconds).toFixed(1)} 秒，按 ${modelSpec?.model || '当前模型'} 允许范围 ${min}–${max} 秒自动匹配为 ${v} 秒`
      : `未探测到参考视频时长，按模型默认 ${v} 秒`
  };
}

// 模型可用的参考图片上限：同时受 image.max 与 refs.max（需给视频留 1 个位置）约束
function imageRefLimit(modelSpec, hasVideo = true, mode = 'm2v') {
  if (!modelSpec) return 0;
  if (mode === 'first_last_frame') {
    const f = modelSpec.flf;
    if (!f) return 0;
    const imgMax = f.imageRefMax || 0;
    const totalMax = f.refsMax || imgMax;
    return Math.max(0, Math.min(imgMax, totalMax || imgMax));
  }
  const m2v = modelSpec.m2v;
  if (m2v) {
    const imgMax = m2v.imageRefMax || 0;
    const totalMax = m2v.refsMax || 50;
    return Math.max(0, Math.min(imgMax, totalMax - (hasVideo ? 1 : 0)));
  }
  if (modelSpec.recreate) {
    return Math.min(modelSpec.recreate.imageRefMax || 0, (modelSpec.recreate.refsMax || 31) - 1);
  }
  return 0;
}

function loadTemplate() {
  try { return fs.readFileSync(TEMPLATE_FILE, 'utf8'); } catch { return ''; }
}

// 分辨率统一成 720P / 1080P / 2K 这类写法
function normResolution(res) {
  const s = String(res || '').trim();
  if (!s) return '720P';
  return s.toUpperCase().replace(/\s+/g, '');
}

// 把 RunningHub「剧本还原」的 Markdown 剧本解析成 analysis.video 结构（供 buildClonePrompt 使用）。
// 剧本无精确时间戳，分镜按镜头数在原片时长上均分；景别/机位从镜头文字里提取。
function analysisFromScript(scriptText, srcDuration) {
  const text = String(scriptText || '');
  if (!text.trim()) return null;
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const cutSection = (startRe) => {
    const m = new RegExp(startRe + '([\\s\\S]*?)(?=\\n#{1,3}\\s|\\n##\\s|$)').exec(text);
    return m ? m[1].trim() : '';
  };
  // 故事梗概
  const synopsis = clean(cutSection('##\\s*故事梗概\\s*')).replace(/^[:：\s]*/, '');
  // 人设卡片（第一个【xxx】角色名行）
  const personaSec = cutSection('人设卡片');
  const personaMatch = /\u3010([^\u3011]+)\u3011([\s\S]*)/.exec(personaSec || '');
  const persona = personaMatch ? `${personaMatch[1]}：${clean(personaMatch[2]).slice(0, 200)}` : clean(personaSec).slice(0, 200);
  // 场景环境（△【场景环境】… 或 【场景环境】…）
  const sceneMatch = /[△]?\s*\u3010场景环境\u3011([^\n]+)/.exec(text);
  const scene = sceneMatch ? clean(sceneMatch[1]) : '';
  // 镜头行：以 △ 开头、且不是【场景环境】的行
  const shotLines = text.split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('△') && !l.includes('【场景环境】'))
    .map(l => clean(l.replace(/^△\s*/, '')).replace(/^[:：\s]*/, ''))
    .filter(Boolean);
  const dur = Math.max(1, Number(srcDuration) || 0);
  const camRe = /(大特写|特写|近景|中近景|中景|中全景|全景|远景|大远景|俯拍|仰拍|过肩|跟拍|环绕|推镜|拉镜|摇镜|移镜|手持|固定机位|跟随镜头|第一人称)/;
  const n = shotLines.length;
  const seg = n ? dur / n : dur;
  const round1 = x => Math.round(Number(x) * 10) / 10;
  const shots = shotLines.map((line, i) => {
    const camM = camRe.exec(line);
    return {
      start: round1(i * seg),
      end: round1(Math.min(dur, (i + 1) * seg)),
      action: line,
      camera: camM ? camM[1] : '',
      transition: ''
    };
  });
  return {
    duration: dur > 0 ? round1(dur) : null,
    ratio: '',
    summary: synopsis || persona || '根据还原剧本逐镜复刻',
    scene: scene || '',
    tone: '真人实拍质感，自然生活光，光线柔和',
    pace: n > 2 ? '镜头切换干脆，节奏贴合原片' : '',
    editRhythm: n > 2 ? '按原片分镜节奏逐镜推进' : '',
    sound: '',
    persona: persona || '',
    scriptSource: 'runninghub-drama-script',
    shots
  };
}


// 比例转成「9:16 竖屏」「16:9 横屏」「1:1 方形」，不再一律写竖屏
function ratioFrameText(ratio) {
  const r = String(ratio || '9:16').trim();
  if (/竖屏|横屏|方形/.test(r)) return r;
  const m = /^(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)$/.exec(r);
  let orient = '竖屏';
  if (m) {
    const w = Number(m[1]), h = Number(m[2]);
    if (Math.abs(w - h) < 0.01) orient = '方形';
    else if (w > h) orient = w / h >= 2 ? '超宽横屏' : '横屏';
  }
  return `${r} ${orient}`;
}

// 参考视频分镜按用户选择的成片时长等比缩放，保证所有时间段落在 0-目标时长 内且总时长一致
function scaleShotsForDuration(shots, targetDur) {
  if (!Array.isArray(shots) || !shots.length) return [];
  const dur = Number(targetDur) > 0 ? Number(targetDur) : 10;
  const srcEnd = Math.max(...shots.map(s => Number(s.end) || 0));
  if (!(srcEnd > 0)) return [];
  const f = dur / srcEnd;
  const r1 = (n) => Math.round(n * 10) / 10;
  let prevEnd = 0;
  const out = [];
  for (const s of shots) {
    let a = r1(Math.max(0, (Number(s.start) || 0) * f));
    let b = r1(Math.max(0, (Number(s.end) || 0) * f));
    if (a < prevEnd) a = prevEnd;
    if (b <= a) b = r1(a + 0.1);
    if (a > dur - 0.1) a = Math.max(prevEnd, r1(dur - 0.1));
    if (b > dur) b = dur;
    if (b <= a) b = Math.min(dur, r1(a + 0.1));
    if (b <= a) continue;
    prevEnd = b;
    out.push({ ...s, start: a, end: b });
  }
  if (out.length) {
    out[0].start = 0;
    out[out.length - 1].end = dur;
  }
  return out;
}

function trimPunc(t) { return String(t == null ? '' : t).replace(/[。；;，,、\s]+$/, ''); }
function endPunc(t) { const x = trimPunc(t); return x ? x + '。' : ''; }
function cleanMeta(t) {
  return String(t || '')
    .replace(/^(?:参考视频|原视频|原片)[，,：:\s]*/g, '')
    .replace(/沿用参考视频的?/g, '')
    .replace(/与参考视频同时间点/g, '')
    .trim();
}
const GENERIC_FILE_RE = /^(img|image|dsc|dscn|pxl|wx|mmexport|screenshot|astron|photo|pic|图片|截图|微信图片)[-_ ]?[0-9a-f]*$/i;
function assetTagOf(name) {
  const base = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  if (!base || base.length < 2 || base.length > 48) return '';
  if (GENERIC_FILE_RE.test(base) || /^[0-9a-f-]{12,}$/i.test(base)) return '';
  return base;
}

// 根据动作文本推断本镜头声音细节（AI 分析明确给出 shot.sound 时优先用分析结果）
function inferShotSound(action, isLast, bgm) {
  const a = String(action || '');
  const sfx = [];
  if (/走|步|移动|走位|跑来|迈步|踱/.test(a)) sfx.push('轻微的木地板脚步声');
  if (/坐|起身|站起|转身|整理|衣|裙|袖|手/.test(a)) sfx.push('极轻的衣物摩擦声');
  if (/薯片|包装|袋|杯|瓶|手机|门|翻|拿|举|放|桌/.test(a)) sfx.push('物品与桌面轻微碰触声');
  const uniq = [...new Set(sfx)].slice(0, 2);
  return `${trimPunc(bgm)}${uniq.length ? '，伴随' + uniq.join('、') : ''}${isLast ? '，音乐随画面平缓收尾' : ''}`;
}

function buildClonePrompt({ analysis, brief, ratio, duration, model, modelName, resolution, template, mode, promptMax, useDepth, imageOnly }) {
  const s = analysis?.summary || {};
  const imgs = (analysis?.images || []).filter(x => !x.error);
  const briefText = String(brief || '').trim();
  const tpl = template != null ? template : loadTemplate();
  const ratioText = ratio || '9:16';
  const ratioFrame = ratioFrameText(ratioText);
  const dur = Number(duration) || 10;
  const resText = normResolution(resolution);
  const modelLabel = String(modelName || model || 'seedance').trim();

  // 从图片分析结果汇总主体、服装品类、场景、风格
  const types = Object.entries(s.typeDistribution || {}).map(([k, v]) => `${k}×${v}`).join('、') || '参考图片';
  const subjectFromVision = (s.subjects || []).join('；');
  const rolePlan = Object.entries(s.roleDistribution || {}).map(([k, v]) => `${k}×${v}`).join('、');
  const hasVisionData = !!analysis?.visionMeta;
  const tone = hasVisionData && s.tone ? s.tone : '';
  const planDesc = s.planDesc || '使用参考图片作为人物与穿搭参考';
  const assetLines = imgs.map((im, i) => {
    const label = im.usageLabel || im.role || '参考图';
    const desc = im.subject ? `：${im.subject}` : '：以该参考图实际画面中的内容与细节为准';
    return `图${i + 1}（${label}）${desc}`;
  });
  const assetText = assetLines.join('；') || '参考图片';

  // 明确人物与衣服各自取自哪张参考图，避免串图/串脸/串背景（旧模板占位符仍使用）
  const idxOf = (u) => imgs.map((im, i) => im.usage === u ? i + 1 : 0).filter(Boolean);
  const upperIdx = idxOf('upper'), pIdx = idxOf('portrait'), fIdx = idxOf('flatlay');
  let materialRule = planDesc;
  if (upperIdx.length) {
    materialRule = `人物与目标穿搭直接以第 ${upperIdx.join('、')} 张参考图（上身图）为准，严格还原其服装真实颜色、款式、面料与细节` +
      (pIdx.length ? `；人物五官与发型可进一步参照第 ${pIdx.join('、')} 张人物大头照` : '');
  } else if (pIdx.length && fIdx.length) {
    materialRule = `人物五官、脸型与发型严格取自第 ${pIdx.join('、')} 张人物大头照；服装款式、颜色、面料与细节严格取自第 ${fIdx.join('、')} 张服装平铺图`;
  } else if (pIdx.length) {
    materialRule = `人物五官与发型取自第 ${pIdx.join('、')} 张人物大头照，穿搭结合其余参考图与用户要求确定`;
  } else if (fIdx.length) {
    materialRule = `服装严格取自第 ${fIdx.join('、')} 张服装平铺图（款式与颜色一致），人物形象结合用户要求确定`;
  }

  const depthNote = imageOnly
    ? '严格按下方参考视频分镜与动作镜头表还原动作与运镜（本模式仅输入参考图片、不输入视频文件，所有动作顺序、姿态变化、人物走位、节奏与镜头运动均以文字分镜为准）'
    : useDepth
      ? '以参考视频提取的灰度深度/白模视频作为动作与运镜参考：沿用其动作顺序、姿态变化、人物走位、节奏与镜头运动，不沿用灰度表现，成片输出正常彩色实拍画面'
      : '以参考视频作为动作与运镜参考：沿用其动作顺序、姿态变化、人物走位、节奏与镜头运动';

  const v = analysis?.video || {};
  const videoInfo = v;
  const videoNote = v.duration
    ? `参考视频约 ${v.duration} 秒${v.ratio ? '（' + v.ratio + '）' : ''}，${depthNote}`
    : depthNote;
  const rawShots = Array.isArray(v.shots) ? v.shots : [];
  // 原始分镜按参考视频时间轴记录；生成提示词时按用户选择的成片时长（以及比例/分辨率）等比适配
  const shots = scaleShotsForDuration(rawShots, dur);
  const fmtSec = (n) => String(Math.round(Number(n) * 10) / 10);
  const shotLines = shots.map(s => {
    const rng = `${fmtSec(s.start || 0)}-${fmtSec(s.end || 0)}秒`;
    return `${rng}：${s.action || '动作对齐参考视频'}${s.camera ? '；镜头：' + s.camera : ''}${s.transition && s.transition !== '无' ? '；转场：' + s.transition : ''}`;
  });
  const videoSummary = v.summary || '';
  const videoDesc = videoSummary ? `参考视频内容：${String(videoSummary).replace(/[。.]+$/, '')}${v.pace ? '；节奏：' + String(v.pace).replace(/[。.]+$/, '') : ''}。` : '';
  const subject = subjectFromVision
    ? `${materialRule}。各参考图实际识别内容：${assetText}`
    : `${materialRule}。参考素材：${assetText}`;
  // 目标场景沿用参考视频环境，绝不能拿平铺图/白底上身图的背景当场景
  const scene = v.scene || '严格沿用参考视频的拍摄环境、空间关系与背景布置，不采用参考素材图片的白底、棚拍背景或展示架';
  const style = tone
    ? `${tone}；成片保持自然真实的光影质感`
    : '自然真实的光影质感，准确还原服装本身的真实颜色（不受参考图白底影响）';
  const coreRule = briefText
    ? `按用户要求执行：${briefText}。同时保持参考视频的镜头结构、动作节奏与转场，仅将主体、服装/商品与细节替换为参考素材中的人物与穿搭。`
    : `保持参考视频的镜头结构、动作节奏与转场，仅将主体、服装/商品与细节替换为参考素材中的人物与穿搭。`;
  const constraints = `${depthNote}；不保留参考视频原人物的面部与服装特征（用户明确要求保留除外）；${imageOnly ? '' : '不出现深度图的灰度画面；'}人物五官、发型、体型与服装款式跨镜头一致；参考素材图仅提供人物长相与服装细节，严禁把参考图的白底、棚拍背景、拼贴排版、文字标签或货号水印画进视频。`;

  const clip = (t, n) => { const s = String(t || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
  const shotBudget = Math.max(2, Math.min(6, Math.floor((dur + 1) / 1.5)));
  const compactShotLines = (() => {
    const lines = shots.slice(0, shotBudget).map(s => {
      const rng = `${fmtSec(s.start || 0)}-${fmtSec(s.end || 0)}秒`;
      return `- ${rng}：${clip(s.action || '动作与姿态对齐参考视频', 110)}${s.camera ? '（镜头：' + clip(s.camera, 40) + '）' : ''}${s.transition && s.transition !== '无' ? '（转场：' + clip(s.transition, 30) + '）' : ''}`;
    });
    if (!shots.length) lines.push(`- 0-${dur}秒：全程对齐参考视频的动作、姿态、走位与镜头运动`);
    else if (shots.length > lines.length) lines.push(`- 其余镜头按参考视频节奏延续，共约 ${dur} 秒`);
    return lines.join('\n');
  })();
  const assetBrief = `${planDesc}${assetText ? '；' + assetText : ''}`;
  const srcDur = Number(v.duration) || 0;
  const durationFitNote = srcDur > 0 && Math.abs(srcDur - dur) > 0.05
    ? `（成片按所选时长 ${dur} 秒等比调整镜头节奏）`
    : '';

  /* ---------- 新版「深度捕捉文案」字段：按参考成片口吻逐项组织 ---------- */
  const toneText = cleanMeta(v.tone || tone || '');
  const sceneBase = cleanMeta(v.scene || '');
  let bgmText = cleanMeta(v.sound || v.bgm || '');
  if (!bgmText || /^(未知|none|null|无)$/i.test(bgmText)) bgmText = '轻柔舒缓的配乐持续播放，环境声贴合画面';
  const paceText = cleanMeta(v.editRhythm || v.pace || '');
  const toneShort = trimPunc(String(toneText || '').split(/[，,；;。]/)[0] || '光线柔和自然');
  const bgmShort = trimPunc(String(bgmText).split(/[，,；;。]/).slice(0, 2).join('，')) || '轻柔舒缓的配乐持续播放';

  // 核心主体资产：按图片用途标注主体、穿搭与素材编号（[文件名]），与参考提示词写法一致
  const coreParts = imgs.map((im, i) => {
    const usage = im.usage || 'other';
    const visSub = cleanMeta(im.visionSubject || '');
    const outfit = cleanMeta(im.outfit || '');
    const tag = assetTagOf(im.name || im.fileName);
    const ref = tag ? `[${tag}]` : `第${i + 1}张参考图`;
    if (usage === 'upper') {
      const who = visSub || (subjectFromVision ? subjectFromVision.split('；')[0] : '目标人物');
      return outfit ? `${who}面带松弛自然神态，身着${outfit}，整体穿搭参考${ref}` : `${who}整体穿搭参考${ref}`;
    }
    if (usage === 'portrait') return `${visSub || '目标人物'}五官与发型形象参考${ref}`;
    if (usage === 'flatlay') return outfit ? `服装款式与面料细节：${outfit}（面料细节参考${ref}）` : `服装款式与面料细节参考${ref}`;
    if (usage === 'scene') return `场景氛围参考${ref}`;
    const desc = [visSub, outfit].filter(Boolean).join('，') || im.subject || '';
    return desc ? `${desc}（参考${ref}）` : `视觉参考${ref}`;
  }).filter(Boolean);
  const coreAsset = (coreParts.join('，') || subjectFromVision || planDesc) + '，全程保持人物五官、发型与穿搭一致，整体氛围统一。';

  // 场景与世界规则
  const shotScenes = [...new Set(shots.map(x => cleanMeta(x.scene)).filter(Boolean))];
  const sceneRule = v.sceneRule
    ? endPunc(cleanMeta(v.sceneRule))
    : [
        sceneBase ? `全片在${sceneBase}展开` : '全片在统一连贯的实拍场景中展开',
        shotScenes.length > 1 ? `依次切换${shotScenes.slice(0, 6).join('、')}等多个环境` : '',
        '空间关系与陈设随镜头自然衔接，窗外景观与背景随镜头平顺变化，整体保持真实生活感'
      ].filter(Boolean).join('，') + '。';

  // 全片色调与光影弧线
  const lightArc = v.tone
    ? endPunc(cleanMeta(v.tone))
    : `${toneText || '自然柔和的现场光线'}，全程顺光与侧光过渡自然、无硬阴影，主色调统一，材质纹理与层次自然呈现，收尾光线与全片一致。`;

  // 影像质感与镜头语法
  const cams = [...new Set(shots.map(x => cleanMeta(x.camera)).filter(Boolean))];
  const cameraGrammar = v.cameraGrammar
    ? endPunc(cleanMeta(v.cameraGrammar))
    : `${cams.length ? '运镜包含' + clip(cams.join('、'), 90) : '以固定机位为主'}；标准焦段、景深适中，背景自然虚化，全程画面稳定柔和、无突兀晃动。`;

  // 剪辑与节奏
  const editRhythm = v.editRhythm
    ? endPunc(cleanMeta(v.editRhythm))
    : `${paceText || (shots.length ? `全片约 ${shots.length} 个镜头依次切换` : '按分镜节奏逐镜切换')}，转场干脆自然、贴合整体氛围，无花哨特效。`;

  // 声音基调
  const soundTone = v.sound
    ? endPunc(cleanMeta(v.sound))
    : `${trimPunc(bgmText)}，伴随贴合动作的环境声与轻微动作音效，原片无对白则不新增对白。`;

  // 跨片段连续规则
  const continuity = v.continuity
    ? endPunc(cleanMeta(v.continuity))
    : '人物五官、发型、体型与穿搭全程保持100%一致，光线色调、场景布置与背景音乐贯穿全片连续不中断，画面风格统一。';

  // 视频类型与媒介
  const genreText = v.genre
    ? endPunc(cleanMeta(v.genre))
    : endPunc([videoSummary ? (/展示|短视频|视频$/.test(String(videoSummary)) ? String(videoSummary).replace(/[。.]+$/, '') : `${String(videoSummary).replace(/[。.]+$/, '')}展示短视频`) : '人物穿搭展示短视频', toneText ? `${toneText}的实拍质感` : '自然真实的实拍质感'].join('，'));

  // 固定锚点 / 起始 / 结束
  const anchorBgm = /无[^，。；]{0,6}(音乐|配乐|BGM)|(音乐|配乐|BGM)[^，。；]{0,6}无/i.test(bgmText)
    ? `${bgmShort}贯穿全片`
    : `${bgmShort}全程持续播放`;
  const anchorText = `${toneShort}${sceneBase ? `，${trimPunc(sceneBase)}风格` : ''}，无其他额外字幕，${anchorBgm}。`;
  // 人物固有资产（剧情模式）：主角固定外形与穿搭，跨镜头保持一致
  const personLine = (() => {
    const arr = (s.subjects || []).map(cleanMeta).filter(Boolean);
    let base = arr.length ? arr.join('；') : '';
    if (!base) {
      const firstImg = imgs[0] || {};
      base = cleanMeta(firstImg.visionSubject || firstImg.subject || '');
    }
    if (!base) base = planDesc;
    return endPunc(`${trimPunc(base)}，全程保持五官、发型、体型与穿搭一致`);
  })();
  // 特殊约束（剧情模式）：按成片实际声音/场景动态生成
  const noMusic = /无[^，。；]{0,6}(音乐|配乐|BGM)|(音乐|配乐|BGM)[^，。；]{0,6}无/i.test(bgmText);
  const noVoice = /无[^，。；]{0,6}(对白|台词|旁白)/.test(bgmText);
  const specialConstraints = endPunc([
    `全程无任何字幕、无水印${noMusic ? '、无背景音乐' : ''}${noVoice ? '、无台词' : ''}`,
    '主角形象严格按人物固有资产执行，五官、发型、体型与服装款式颜色跨镜头保持一致',
    '所有动作符合主角年龄与性别气质，自然大方，避免与人物设定不符的扭捏姿态',
    sceneBase ? `保留${trimPunc(sceneBase)}的场景陈设、光线色调与整体氛围` : '保留参考场景的环境陈设与整体氛围'
  ].join('；'));
  // 分镜块标题（剧情模式）：取镜头调度中的景别/机位/构图短语
  const shotTitleOf = (sh) => {
    const cam = cleanMeta(sh?.camera);
    if (cam) {
      const parts = cam.split(/[，,；;。]/).map(x => x.trim()).filter(Boolean);
      const t = clip(parts.slice(0, 3).join('，'), 30);
      if (t) return t;
    }
    const act = String(sh?.action || '');
    if (/特写/.test(act)) return '特写';
    if (/近景/.test(act)) return '近景';
    if (/全景/.test(act)) return '全景';
    if (/中景/.test(act)) return '中景';
    return '连续镜头';
  };
  const firstShot = shots[0] || {};
  const firstState = v.firstFrame
    ? endPunc(cleanMeta(v.firstFrame))
    : endPunc([
        cleanMeta(firstShot.scene) ? (/^背景/.test(cleanMeta(firstShot.scene)) ? cleanMeta(firstShot.scene) : '画面背景是' + cleanMeta(firstShot.scene)) : (sceneBase ? `画面落在${sceneBase}` : ''),
        cleanMeta(firstShot.action) || '主体姿态与构图对齐首镜起始状态'
      ].filter(Boolean).join('，'));
  const lastShot = shots[shots.length - 1] || {};
  const endState = v.lastFrame
    ? endPunc(cleanMeta(v.lastFrame))
    : endPunc(`${cleanMeta(lastShot.action) || '画面停留在最后一个动作的定格瞬间'}，音乐随画面平缓收尾`);

  // 逐镜四段：每镜用自己独立的场景/光影/声音，避免整段重复
  const shotTextsOf = (sh, idx, isLast) => {
    const sc = cleanMeta(sh?.scene);
    const tr = cleanMeta(sh?.transition);
    const trPrefix = tr && !/^(无|none)$/i.test(tr) ? (tr.endsWith('转场') ? tr : tr + '转场') + '，' : '';
    const scPrefix = sc ? (/^背景/.test(sc) ? sc : '背景是' + sc) + '，' : '';
    const action = trimPunc(cleanMeta(sh?.action) || '主体动作、姿态与表情随镜头自然推进');
    const actionText = `${trPrefix}${scPrefix}${action}`;
    const cameraText = trimPunc(cleanMeta(sh?.camera) || '固定中全景，标准焦段，景深适中，画面稳定');
    const lightText = sh?.lighting
      ? trimPunc(cleanMeta(sh.lighting))
      : trimPunc(`${sc ? sc + '区域' : '画面'}受光均匀柔和${/暖|金|秋|复古|低饱和/.test(toneShort) ? '，暖调光线轻柔铺开，布料纹理与材质细节自然呈现' : ''}`);
    const soundText = sh?.sound
      ? trimPunc(cleanMeta(sh.sound))
      : trimPunc(inferShotSound(sh?.action, isLast, bgmShort));
    return { action: actionText, camera: cameraText, light: lightText, sound: soundText };
  };
  const shotBlocksText = shots.map((sh, i) => {
    const t = shotTextsOf(sh, i, i === shots.length - 1);
    const rng = `${fmtSec(sh.start || 0)}-${fmtSec(sh.end || 0)}秒`;
    return `${rng}｜真实镜头/控制变化\n画面主体与表演：${t.action}。\n镜头调度：${t.camera}。\n影像渲染：${t.light}。\n声音叙事：${t.sound}。`;
  }).join('\n\n');

  const extraReplacements = {
    '{{用户要求}}': briefText || '按参考素材与参考视频完成复刻',
    '{{参考视频内容}}': videoDesc || '',
    '{{视频时长说明}}': v.duration ? `参考视频约 ${v.duration} 秒${durationFitNote}，` : '',
    '{{比例}}': ratioFrame,
    '{{画幅}}': ratioFrame,
    '{{分辨率}}': resText,
    '{{生成模型}}': modelLabel,
    '{{时长}}': String(dur),
    '{{素材职责}}': assetBrief,
    '{{动作镜头表}}': compactShotLines,
    '{{深度说明}}': depthNote,
    '{{人物描述}}': subjectFromVision || planDesc,
    '{{场景描述}}': scene,
    '{{风格描述}}': style,
    '{{分镜摘要}}': shotLines.length ? shotLines.join('；') : '动作与镜头逐段对齐参考视频',
    '{{约束}}': constraints,
    // 新版深度捕捉文案字段
    '{{视频类型与媒介}}': trimPunc(genreText),
    '{{核心主体资产}}': trimPunc(coreAsset),
    '{{场景与世界规则}}': trimPunc(sceneRule),
    '{{全片色调与光影弧线}}': trimPunc(lightArc),
    '{{影像质感与镜头语法}}': trimPunc(cameraGrammar),
    '{{剪辑与节奏}}': trimPunc(editRhythm),
    '{{声音基调}}': trimPunc(soundTone),
    '{{跨片段连续规则}}': trimPunc(continuity),
    '{{拉片段固定锚点}}': anchorText,
    '{{起始衔接状态}}': firstState,
    '{{结束交接状态}}': endState,
    '{{人物固有资产}}': personLine,
    '{{特殊约束}}': specialConstraints,
    '{{分镜块}}': shotBlocksText
  };
  const applyAll = (text, map) => {
    let o = String(text || '');
    for (const [k, v] of Object.entries(map)) o = o.split(k).join(v);
    return o;
  };

  const replacements = {
    '{{画幅}}': ratioFrame,
    '{{分辨率}}': resText,
    '{{生成模型}}': modelLabel,
    '{{总时长}}': String(dur),
    '{{模型时长}}': String(dur),
    '{{原片时间范围}}': `0-${dur}秒`,
    '{{视频类型与风格定位}}': `爆款视频复刻：${coreRule} ${videoNote} ${videoDesc}`.replace(/[。\s]+$/, ''),
    '{{人物/主体固定描述，含配饰与全程保留的标识物}}': subject,
    '{{场景清单与贯穿全片的环境规则}}': scene,
    '{{色调、光源、光影变化与收尾处理}}': `${style}，收尾与参考视频一致自然淡出`,
    '{{机位、构图、焦段、景深、运镜规则}}': `${depthNote}${shots.length ? '；镜头顺序：' + shotLines.slice(0, 8).join(' → ') : '；主体替换后保持相同取景比例'}`,
    '{{切换频率、转场触发动作、与节拍的同步规则}}': `与参考视频逐镜对齐切换频率、转场触发动作与BGM节拍卡点${v.pace ? '；节奏：' + v.pace : ''}`,
    '{{BGM、转场音效、对白与字幕规则}}': '沿用参考视频的BGM、转场音效、对白与字幕节奏',
    '{{人脸/体型/服装特征一致性、转场逻辑、声音与环境的连续性}}': '主体人脸、体型、服装与配饰跨镜头全程一致，转场逻辑、声音与环境严格跟随参考视频',
    '{{人物/主体固有资产描述，含全程保留的前景标识}}': subject,
    '{{风格、光线、机位、环境、转场与声音的固定锚点}}': `${style}；${videoNote}；主体资产：${planDesc}`,
    '{{开篇第一帧的画面落点}}': '开篇第一帧与参考视频构图对齐，画面主体替换为参考素材中的人物与穿搭',
    '{{收尾画面与声音状态}}': '收尾画面与声音状态与参考视频保持一致',
    '{{无 / 特殊限制}}': `不改变参考视频的镜头顺序与节拍；不新增参考素材之外的主体与商品；避免面部变形与服装错乱；${constraints}`,
  };

  const allReplacements = { ...replacements, ...extraReplacements };

  // 模板渲染（支持按时间分镜展开）。fieldClip/actionClip 等用于在字符上限内自适应压缩，模板结构保持不变
  const renderTemplateWith = (opt = {}) => {
    if (!String(tpl || '').trim()) return '';
    const fc = opt.fieldClip || 0;
    const fit = (t) => (fc ? clip(t, fc) : String(t == null ? '' : t));
    const map = {};
    for (const [k, v] of Object.entries(allReplacements)) map[k] = fit(v);
    let o = applyAll(tpl, map);
    if (o && tpl.includes('{{起止时间}}｜')) {
      const segMatch = o.match(/\{\{起止时间\}\}｜[^\n]*[\s\S]*?(?=\n【(?:结束交接状态|特殊约束)】|$)/);
      if (segMatch) {
        const segRaw = segMatch[0];
        const maxBlocks = opt.maxBlocks || Math.min(Math.max(1, Math.round(dur)), 15);
        const spans = [];
        if (shots.length) {
          const use = shots.slice(0, maxBlocks);
          use.forEach((s, i) => {
            const a = Math.round(Number(s.start || 0) * 10) / 10;
            const b = Math.round(Number(s.end || 0) * 10) / 10;
            spans.push({ a, b: b > a ? b : a + 1, shot: s });
          });
          if (spans.length) spans[spans.length - 1].b = Math.max(spans[spans.length - 1].b, dur);
        } else {
          const span = dur / maxBlocks;
          for (let i = 0; i < maxBlocks; i++) spans.push({ a: i * span, b: (i + 1) * span, shot: null });
        }
        const fmt = (n) => String(Math.round(Number(n) * 10) / 10);
        const actionClip = opt.actionClip || 140;
        const cameraClip = opt.cameraClip || 60;
        const blocks = spans.map(({ a, b, shot }, idx) => {
          const info = shotTextsOf(shot, idx, idx === spans.length - 1);
          const actionText = shot?.action
            ? `${clip(shot.action, actionClip)}${shot.transition && shot.transition !== '无' ? '，结尾' + clip(shot.transition, opt.transClip || 40) : ''}`
            : `复刻参考视频同时间点的动作与表演${briefText ? '；重点体现：' + clip(briefText, 60) : ''}`;
          const cameraText = shot?.camera ? clip(shot.camera, cameraClip) : '对齐参考视频同时间点机位、构图、焦段、景深与运镜';
          return segRaw
            .replace(/\{\{起止时间\}\}/g, `${fmt(a)}-${fmt(b)}秒`)
            .replace(/\{\{本段镜头标题\}\}/g, shotTitleOf(shot))
            .replace(/\{\{本段画面主体与表演\}\}/g, fc ? clip(info.action, fc) : info.action)
            .replace(/\{\{本段镜头调度\}\}/g, fc ? clip(info.camera, fc) : info.camera)
            .replace(/\{\{本段影像渲染\}\}/g, fc ? clip(info.light, fc) : info.light)
            .replace(/\{\{本段声音叙事\}\}/g, fc ? clip(info.sound, fc) : info.sound)
            .replace(/\{\{本段穿搭\/动作\/姿态\/表情\/前景触发动作\/切向的下一画面\}\}/g, `${fc ? clip(planDesc, fc) : planDesc}；${actionText}`)
            .replace(/\{\{机位、构图、焦段、景深、运镜\}\}/g, cameraText)
            .replace(/\{\{材质、光影、色彩与氛围细节\}\}/g, `${fc ? clip(style, fc) : style}，面料材质按参考素材细节还原`)
            .replace(/\{\{BGM推进与转场音效\}\}/g, '与参考视频同时间点BGM与转场音效同步');
        });
        o = o.replace(segRaw, blocks.map(b => b.replace(/\n+$/, '')).join('\n\n') + '\n');
        // 去掉模板里写给作者看的重复说明行
        o = o.replace(/\n\s*（按时间段重复上述「真实镜头\/控制变化」块[^\n]*）\s*\n/g, '\n');
      }
      o = o.trim();
    }
    return o;
  };

  // 精简模式（首帧图生视频 / T2V / 小上限模型）：优先按已选模板（如「深度捕捉文案」）输出；
  // 超出字符上限时逐级压缩字段与分镜数量，仍保持模板结构，实在放不下才退回内置紧凑格式
  const compact = mode === 'first_last_frame' || mode === 't2v' || (promptMax && promptMax <= 3000);
  const limit = Number(promptMax) || 0;
  const target = limit ? Math.floor(limit * 0.97) : 0;
  let out = '';
  let fromTemplate = false;

  // 所选模板本身是紧凑结构（含 {{动作镜头表}} 等标记）→ 直接按模板渲染
  if (compact && tpl && /\{\{(动作镜头表|素材职责|用户要求|深度说明)\}\}/.test(tpl)) {
    const outT = applyAll(tpl, extraReplacements).trim();
    return { prompt: outT, subject, scene, style, types, rolePlan, tone, compact: true, fromTemplate: true };
  }

  if (tpl && tpl.trim()) {
    const levels = compact
      ? [
          { fieldClip: 0 },
          { fieldClip: 260, actionClip: 95, cameraClip: 42, maxBlocks: 5 },
          { fieldClip: 190, actionClip: 72, cameraClip: 30, maxBlocks: 4 },
          { fieldClip: 130, actionClip: 55, cameraClip: 24, maxBlocks: 3 },
          { fieldClip: 85, actionClip: 38, cameraClip: 16, maxBlocks: 2 },
          { fieldClip: 55, actionClip: 24, cameraClip: 10, maxBlocks: 1 },
        ]
      : [{ fieldClip: 0 }];
    for (const lv of levels) {
      const r = renderTemplateWith(lv);
      if (!r) continue;
      out = r;
      fromTemplate = true;
      if (!limit || r.length <= target) break;
    }
  }

  if (compact && (!out || (limit && out.length > target))) {
    const cShotLines = shots.slice(0, shotBudget).map(s => {
      const rng = `${fmtSec(s.start || 0)}-${fmtSec(s.end || 0)}秒`;
      return `- ${rng}：${clip(s.action || '动作对齐参考视频', 110)}${s.camera ? '（镜头：' + clip(s.camera, 40) + '）' : ''}`;
    });
    const compactOut = [
      '【爆款视频复刻】将参考视频中的人物与穿搭替换为目标人物与服装，镜头结构、动作节奏、运镜与转场保持不变，输出正常彩色实拍视频。',
      '',
      '【素材职责】',
      `- 动作参考：${depthNote}。${videoSummary ? `参考视频内容：${clip(String(videoSummary).replace(/[。.]+$/, ''), 120)}。` : ''}${v.duration ? `参考视频约 ${v.duration} 秒${durationFitNote}，` : ''}画幅 ${ratioFrame}、分辨率 ${resText}、成片时长约 ${dur} 秒。`,
      `- 人物与服装：${planDesc}。${clip(assetText, 420)}。`,
      `- 画面风格：${style}。`,
      '',
      briefText ? `【用户要求】${clip(briefText, 160)}` : '',
      '',
      shotLines.length ? '【动作与镜头】' : '',
      shotLines.length
        ? (cShotLines.join('\n') + (shots.length > cShotLines.length ? `\n- 其余镜头按参考视频节奏延续，共约 ${dur} 秒。` : ''))
        : `- 全程对齐参考视频的动作、姿态、走位与镜头运动，共约 ${dur} 秒。`,
      '',
      '【关键约束】',
      '1. 人物五官、发型、体型与参考素材一致；服装款式、颜色、材质与参考素材一致，跨镜头不变化。',
      '2. 动作、姿态、走位与镜头运动逐段对齐参考视频，不新增参考视频之外的大幅动作。',
      '3. 不保留参考视频原人物的面部与服装特征；不出现深度图的灰度画面。',
      `4. 画幅 ${ratioFrame}，分辨率 ${resText}，时长约 ${dur} 秒，画面清晰、光线自然、人体结构正确。`,
    ].filter(Boolean).join('\n');
    return { prompt: compactOut, subject, scene, style, types, rolePlan, tone, compact: true };
  }

  // 未加载模板时的紧凑兜底
  if (!out) {
    out = `画幅与载体：${ratioFrame}，成片分辨率${resText}，适配${modelLabel}，总时长约${dur}秒。
${trimPunc(genreText)}。
${trimPunc(coreAsset)}。
${trimPunc(sceneRule)}。
${trimPunc(lightArc)}。
${trimPunc(cameraGrammar)}。
${trimPunc(editRhythm)}。
${trimPunc(soundTone)}。
${trimPunc(continuity)}。

拉片段 01｜原片 0-${dur}秒｜模型时长${dur}秒
【拉片段固定锚点】
${anchorText}
【起始衔接状态】
${firstState}

${shotBlocksText || `0-${dur}秒｜真实镜头/控制变化
画面主体与表演：${planDesc}，复刻参考视频同时间点的动作与表演，${briefText || '服装细节与配饰保持参考素材一致'}。
镜头调度：对齐参考视频同时间点机位、构图、焦段、景深与运镜。
影像渲染：${style}，面料材质按参考素材细节还原。
声音叙事：${trimPunc(bgmText)}。`}

【结束交接状态】
${endState}`;
  }

  return { prompt: out, subject, scene, style, types, rolePlan, tone, compact: !!compact, fromTemplate };
}
function compactPrompt(prompt, maxLen) {
  if (prompt.length <= maxLen) return { prompt, compacted: false };
  // 保留全局 DNA 与关键分段，压缩按秒重复的块
  const headMatch = prompt.match(/^[\s\S]*?(?=\n\n\d)/);
  const head = headMatch ? headMatch[0].slice(0, Math.floor(maxLen * 0.55)) : prompt.slice(0, Math.floor(maxLen * 0.55));
  const tail = prompt.slice(-Math.floor(maxLen * 0.25));
  return { prompt: head.slice(0, maxLen - tail.length) + '\n…\n' + tail, compacted: true };
}

module.exports = { analyzeAssets, autoDuration, clampDuration, imageRefLimit, buildClonePrompt, compactPrompt, loadTemplate, analysisFromScript };
