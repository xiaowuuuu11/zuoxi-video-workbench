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

function buildClonePrompt({ analysis, brief, ratio, duration, model, template, mode, promptMax, useDepth, imageOnly }) {
  const s = analysis?.summary || {};
  const imgs = (analysis?.images || []).filter(x => !x.error);
  const briefText = String(brief || '').trim();
  const tpl = template != null ? template : loadTemplate();
  const ratioText = ratio || '9:16';
  const dur = Number(duration) || 10;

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

  // 明确人物与衣服各自取自哪张参考图，避免串图/串脸/串背景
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

  const videoInfo = analysis?.video || {};
  const videoNote = videoInfo.duration
    ? `参考视频约 ${videoInfo.duration} 秒${videoInfo.ratio ? '（' + videoInfo.ratio + '）' : ''}，${depthNote}`
    : depthNote;
  const fmtSec = (n) => String(Math.round(Number(n) * 10) / 10);
  const shots = Array.isArray(videoInfo.shots) ? videoInfo.shots : [];
  const shotLines = shots.map(s => {
    const rng = `${fmtSec(s.start || 0)}-${fmtSec(s.end || 0)}秒`;
    return `${rng}：${s.action || '动作对齐参考视频'}${s.camera ? '；镜头：' + s.camera : ''}${s.transition && s.transition !== '无' ? '；转场：' + s.transition : ''}`;
  });
  const videoSummary = videoInfo.summary || '';
  const videoDesc = videoSummary ? `参考视频内容：${String(videoSummary).replace(/[。.]+$/, '')}${videoInfo.pace ? '；节奏：' + String(videoInfo.pace).replace(/[。.]+$/, '') : ''}。` : '';
  const subject = subjectFromVision
    ? `${materialRule}。各参考图实际识别内容：${assetText}`
    : `${materialRule}。参考素材：${assetText}`;
  // 目标场景沿用参考视频环境，绝不能拿平铺图/白底上身图的背景当场景
  const scene = videoInfo.scene || '严格沿用参考视频的拍摄环境、空间关系与背景布置，不采用参考素材图片的白底、棚拍背景或展示架';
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
  const extraReplacements = {
    '{{用户要求}}': briefText || '按参考素材与参考视频完成复刻',
    '{{参考视频内容}}': videoDesc || '',
    '{{视频时长说明}}': videoInfo.duration ? `参考视频约 ${videoInfo.duration} 秒，` : '',
    '{{比例}}': ratioText,
    '{{时长}}': String(dur),
    '{{素材职责}}': assetBrief,
    '{{动作镜头表}}': compactShotLines,
    '{{深度说明}}': depthNote,
    '{{人物描述}}': subjectFromVision || planDesc,
    '{{场景描述}}': scene,
    '{{风格描述}}': style,
    '{{分镜摘要}}': shotLines.length ? shotLines.join('；') : '动作与镜头逐段对齐参考视频',
    '{{约束}}': constraints,
  };
  const applyAll = (text, map) => {
    let o = String(text || '');
    for (const [k, v] of Object.entries(map)) o = o.split(k).join(v);
    return o;
  };

  const replacements = {
    '{{画幅}}': `${ratioText}竖屏`,
    '{{分辨率}}': '1080P',
    '{{生成模型}}': model || 'seedance',
    '{{总时长}}': String(dur),
    '{{模型时长}}': String(dur),
    '{{原片时间范围}}': `0-${dur}秒`,
    '{{视频类型与风格定位}}': `爆款视频复刻：${coreRule} ${videoNote} ${videoDesc}`.replace(/[。\s]+$/, ''),
    '{{人物/主体固定描述，含配饰与全程保留的标识物}}': subject,
    '{{场景清单与贯穿全片的环境规则}}': scene,
    '{{色调、光源、光影变化与收尾处理}}': `${style}，收尾与参考视频一致自然淡出`,
    '{{机位、构图、焦段、景深、运镜规则}}': `${depthNote}${shots.length ? '；镜头顺序：' + shotLines.slice(0, 8).join(' → ') : '；主体替换后保持相同取景比例'}`,
    '{{切换频率、转场触发动作、与节拍的同步规则}}': `与参考视频逐镜对齐切换频率、转场触发动作与BGM节拍卡点${videoInfo.pace ? '；节奏：' + videoInfo.pace : ''}`,
    '{{BGM、转场音效、对白与字幕规则}}': '沿用参考视频的BGM、转场音效、对白与字幕节奏',
    '{{人脸/体型/服装特征一致性、转场逻辑、声音与环境的连续性}}': '主体人脸、体型、服装与配饰跨镜头全程一致，转场逻辑、声音与环境严格跟随参考视频',
    '{{人物/主体固有资产描述，含全程保留的前景标识}}': subject,
    '{{风格、光线、机位、环境、转场与声音的固定锚点}}': `${style}；${videoNote}；主体资产：${planDesc}`,
    '{{开篇第一帧的画面落点}}': '开篇第一帧与参考视频构图对齐，画面主体替换为参考素材中的人物与穿搭',
    '{{收尾画面与声音状态}}': '收尾画面与声音状态与参考视频保持一致',
    '{{无 / 特殊限制}}': `不改变参考视频的镜头顺序与节拍；不新增参考素材之外的主体与商品；避免面部变形与服装错乱；${constraints}`,
  };

  const allReplacements = { ...replacements, ...extraReplacements };

  // 模板渲染（支持 DNA 按时间分镜展开）。fieldClip/actionClip 等用于在字符上限内自适应压缩，模板结构保持不变
  const renderTemplateWith = (opt = {}) => {
    if (!String(tpl || '').trim()) return '';
    const fc = opt.fieldClip || 0;
    const fit = (t) => (fc ? clip(t, fc) : String(t == null ? '' : t));
    const map = {};
    for (const [k, v] of Object.entries(allReplacements)) map[k] = fit(v);
    let o = applyAll(tpl, map);
    if (o && tpl.includes('全局视听DNA')) {
      const segMatch = o.match(/\{\{起止时间\}\}｜真实镜头\/控制变化[\s\S]*?(?=\n【结束交接状态】)/);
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
        const blocks = spans.map(({ a, b, shot }) => {
          const actionText = shot?.action
            ? `${clip(shot.action, actionClip)}${shot.transition && shot.transition !== '无' ? '，结尾' + clip(shot.transition, opt.transClip || 40) : ''}`
            : `复刻参考视频同时间点的动作与表演${briefText ? '；重点体现：' + clip(briefText, 60) : ''}`;
          const cameraText = shot?.camera ? clip(shot.camera, cameraClip) : '对齐参考视频同时间点机位、构图、焦段、景深与运镜';
          return segRaw
            .replace(/\{\{起止时间\}\}/g, `${fmt(a)}-${fmt(b)}秒`)
            .replace(/\{\{本段穿搭\/动作\/姿态\/表情\/前景触发动作\/切向的下一画面\}\}/g, `${fc ? clip(planDesc, fc) : planDesc}；${actionText}`)
            .replace(/\{\{机位、构图、焦段、景深、运镜\}\}/g, cameraText)
            .replace(/\{\{材质、光影、色彩与氛围细节\}\}/g, `${fc ? clip(style, fc) : style}，面料材质按参考素材细节还原`)
            .replace(/\{\{BGM推进与转场音效\}\}/g, '与参考视频同时间点BGM与转场音效同步');
        });
        o = o.replace(segRaw, blocks.join('\n\n'));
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
      `- 动作参考：${depthNote}。${videoSummary ? `参考视频内容：${clip(String(videoSummary).replace(/[。.]+$/, ''), 120)}。` : ''}${videoInfo.duration ? `参考视频约 ${videoInfo.duration} 秒，` : ''}画幅 ${ratioText}。`,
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
      `4. 画幅 ${ratioText}，时长约 ${dur} 秒，画面清晰、光线自然、人体结构正确。`,
    ].filter(Boolean).join('\n');
    return { prompt: compactOut, subject, scene, style, types, rolePlan, tone, compact: true };
  }

  // 未加载模板时的紧凑兜底
  if (!out) {
    out = `全局视听DNA：
画幅与载体：${ratioText}，总时长约${dur}秒。
视频类型与媒介：爆款视频复刻，${coreRule}
核心主体资产：${subject}。
场景与世界规则：${scene}。
全片色调与光影弧线：${style}。
影像质感与镜头语法：${videoNote}。
剪辑与节奏：与参考视频逐镜对齐切换频率、转场触发与BGM节拍卡点。
声音基调：沿用参考视频的BGM、转场音效、对白与字幕节奏。
跨片段连续规则：主体人脸、体型、服装与配饰跨镜头全程一致，转场逻辑、声音与环境严格跟随参考视频。
特殊约束：${constraints}

0-${dur}秒｜真实镜头/控制变化
画面主体与表演：${planDesc}，复刻参考视频的动作与表演，${briefText || '服装细节与配饰保持参考素材一致'}。
镜头调度：对齐参考视频同时间点机位、构图、焦段、景深与运镜。
影像渲染：${style}，面料材质按参考素材细节还原。
声音叙事：与参考视频同时间点BGM与转场音效同步。`;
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

module.exports = { analyzeAssets, autoDuration, clampDuration, imageRefLimit, buildClonePrompt, compactPrompt, loadTemplate };
