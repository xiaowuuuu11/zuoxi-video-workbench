// RunningHub「剧本还原」(drama-script) 接入：
// 上传本地视频 -> media/upload/binary 拿 download_url -> 提交 drama-script -> 轮询 query
// 文档：https://www.runninghub.cn/call-api/api-detail/2138277475023198976
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RH_BASE = 'https://www.runninghub.cn';
const DRAMA_PATH = '/openapi/v2/drama-script';
const QUERY_PATH = '/openapi/v2/query';
const UPLOAD_PATH = '/openapi/v2/media/upload/binary';

function rhKey(cfg) {
  const ds = cfg?.featureClone?.dramaScript || {};
  const pa = cfg?.featureClone?.promptAI || {};
  return String(ds.apiKey || pa.apiKey || '').trim();
}

function dramaReady(cfg) {
  return !!rhKey(cfg);
}

function maskKey(key) {
  return key ? key.slice(0, 4) + '***' + key.slice(-4) : '';
}

async function rhPost(key, apiPath, bodyObj, timeoutMs = 30000) {
  const res = await fetch(RH_BASE + apiPath, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(bodyObj || {}),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* keep raw */ }
  return { status: res.status, data, raw: text };
}

// multipart 上传本地文件，返回 { downloadUrl, fileName }
async function rhUploadFile(key, filePath, timeoutMs = 300000) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('本地文件不存在：' + filePath);
  const stat = fs.statSync(filePath);
  if (stat.size > 1024 * 1024 * 1024) throw new Error('文件超过 1GB，RunningHub 不支持');

  const boundary = crypto.randomBytes(16).toString('hex');
  const fileName = path.basename(filePath);
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${encodeURIComponent(fileName)}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');

  const res = await fetch(RH_BASE + UPLOAD_PATH, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + key,
      'Content-Type': 'multipart/form-data; boundary=' + boundary
    },
    body: Buffer.concat([head, fs.readFileSync(filePath), tail]),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* keep raw */ }
  const ok = data && (data.code === 0 || data.code === 200) && data.data;
  const url = ok ? (data.data.download_url || data.data.downloadUrl) : null;
  if (!url) {
    throw new Error('RunningHub 上传失败：' + (data?.msg || data?.message || text.slice(0, 200)));
  }
  return { downloadUrl: url, fileName: data.data.filename || data.data.fileName || fileName, size: stat.size };
}

// 提交剧本还原任务。videoUrls: 公网可访问 URL 数组
async function submitDrama(key, { videoUrls, outputLanguage, scriptFormatInstructions, scriptFormatExample, returnPkg }) {
  if (!Array.isArray(videoUrls) || !videoUrls.length) throw new Error('videoUrls 不能为空');
  const body = { videoUrls };
  const lang = String(outputLanguage || '').trim();
  if (lang) body.outputLanguage = lang;
  if (scriptFormatInstructions) body.scriptFormatInstructions = scriptFormatInstructions;
  if (scriptFormatExample) body.scriptFormatExample = scriptFormatExample;
  if (returnPkg !== undefined) body.returnPkg = !!returnPkg;
  const r = await rhPost(key, DRAMA_PATH, body, 30000);
  const d = r.data;
  if (!d) throw new Error('RunningHub 返回异常：' + r.raw.slice(0, 200));
  if (d.errorCode || !d.taskId) {
    throw new Error('RunningHub 提交失败：' + (d.errorMessage || d.errorCode || '未知错误'));
  }
  return { taskId: d.taskId, status: d.status || 'QUEUED' };
}

// 查询任务
async function queryDrama(key, taskId) {
  const r = await rhPost(key, QUERY_PATH, { taskId }, 30000);
  const d = r.data;
  if (!d) throw new Error('RunningHub 返回异常：' + r.raw.slice(0, 200));
  const usage = d.usage || (Array.isArray(d.taskUsageList) ? d.taskUsageList[0]?.usage : null) || null;
  const out = {
    taskId: d.taskId || taskId,
    status: d.status || '',
    errorCode: d.errorCode || '',
    errorMessage: d.errorMessage || '',
    usage: usage ? {
      costMoney: usage.thirdPartyConsumeMoney != null ? Number(usage.thirdPartyConsumeMoney) : null,
      costCoins: usage.consumeCoins != null ? Number(usage.consumeCoins) : null,
      billingSeconds: usage.billingSeconds != null ? Number(usage.billingSeconds) : null
    } : null
  };
  if (d.status === 'SUCCESS' && Array.isArray(d.results)) {
    const texts = [];
    const files = [];
    for (const item of d.results) {
      if (item && item.outputType === 'text' && item.text) texts.push(item.text);
      else if (item && item.url) files.push(item.url);
    }
    out.text = texts.join('\n\n---\n\n') || null;
    out.files = files;
  }
  return out;
}

// RH LLM 网关（OpenAI 兼容，仅企业级-共享 Key；实测 2026-12-31）
const LLM_BASE = 'https://llm.runninghub.cn';
const LLM_MODEL_DEFAULT = 'qwen/qwen3.8-flash-next';

// AI 写剧本：按用户大致需求生成平台标准 Markdown 剧本（梗概+场景环境+△镜头行）
async function aiScript(key, opts) {
  const {
    requirement, theme, productName, duration = 15, ratio = '9:16',
    characters = [], protagonist = '', model, style = 'family', currentScript = ''
  } = opts || {};
  if (!requirement || !String(requirement).trim()) throw new Error('请先填写大致需求（想讲什么故事）');
  const dur = Math.max(8, Math.min(60, Number(duration) || 15));
  const beats = Math.max(3, Math.min(6, Math.round(dur / 4)));
  const extras = Array.isArray(characters) ? characters.filter(c => c && c.name) : [];
  // 温馨档（生活反差/情感，不强冲突）vs 冲突档（质疑打脸/救场/悬疑）
  const warm = !['comeback', 'countdown', 'suspense'].includes(style);
  // 修改模式：有原稿时按意见改稿，而不是重新生成
  const revising = !!(currentScript && String(currentScript).trim().includes('△'));
  const userLines = [
    `【视频主题】${theme || '新年'}（商品：${productName || '童装'}，${dur} 秒，${ratio} 竖屏/横屏皆可，剧情风格：${warm ? '温馨轻松' : '冲突反转'}）`,
    protagonist ? `【主角设定】${protagonist}` : '',
    extras.length ? `【配角设定】${extras.map(c => `${c.name}：${c.desc || '形象由你原创'}`).join('；')}` : '',
    revising ? `【原剧本】\n${String(currentScript).trim()}` : '',
    revising ? `【修改意见】${String(requirement).trim()}` : `【大致需求】${String(requirement).trim()}`
  ].filter(Boolean).join('\n');

  const system = [
    '你是爆款带货短剧编导，写「商品凭真实特点自然融入剧情」的带货短剧，不是产品展示片。只输出剧本 Markdown 本体，不要任何解释、开场白或代码块标记。',
    ...(revising ? [
      '== 本单是修改任务，不是重新创作 ==',
      '1. 先读懂【原剧本】，再逐条执行【修改意见】；没被意见提到的部分尽量保留（尤其用户手写的台词和细节）。',
      '2. 修改后整体仍必须是完整可拍的剧本（不是 diff、不是解释），格式与原稿一致；镜头数、时长与原稿相当，除非意见要求增删。',
      '3. 意见与创作规则冲突时，按意见执行；但台词口语化、具体细节、无 AI 套话这些底线仍然守住。',
      ''
    ] : []),
    '格式（严格遵守）：',
    '## 故事梗概',
    '（两三句话：谁在什么场合遇到什么，商品怎么自然成为关键，结尾停在哪个画面）',
    '【场景环境】（一句完整场景描述，单一物理空间，生活化）',
    '△景别：动作与画面描述，需要说话时在句中写 角色称呼说"台词内容"',
    '',
    warm ? '== 温馨档戏剧策略（本单走这条）==' : '== 冲突档戏剧策略（本单走这条）==',
    warm ? [
      '1. 开场 0~2 秒用「生活反差或小窘境」抓人：一个意料之外的小场面、一句让人会心的话，或一个看得见的等待/期待瞬间。严禁平淡流水账开场（起床、吃饭、介绍人物），但也不写挑衅、嫌弃、打脸——没有人被贬低。',
      '2. 商品是「情感信物或顺势上手」：自然出现在剧情里（准备的礼物、递过去的关心、自己拿起来试），靠可见的真实细节立住品质，不念参数、不硬夸。',
      '3. 见证者反应走温情坡度：意外 → 凑近细看 → 会心一笑/眼眶一热 → 用行动表达（抚平领口、搂进怀里、拉去分享），不写夸张吹捧。',
      '4. 结尾温情收束但留余韵：停在一个有余味的画面或一句让人记住的话上，可以温馨，不写空泛总结抒情。',
      '5. 感官细节是主角：热气、绒面手感、灯光、笑声、小动作——每镜至少一个看得见/听得着的具体细节；台词量宁少勿多，允许留静默。'
    ].join('\n') : [
      '1. 开场 0~2 秒直入冲突：第 1 个 △ 必须是挑衅、质疑、出糗或异常事件，严禁寒暄、风景、节日介绍开场。',
      '2. 由商品长出情节，不硬塞：先想商品真实解决什么窘境 → 挑一个会当众暴露的压力场合 → 给质疑者一个「他自己觉得自己有理」的立场，绝不写无脑找茬的脸谱反派。',
      '3. 商品四身份四选一（写进梗概）：破局证物/情感信物/争夺赌注/职业刚需。做同类替换测试：换成普通物件剧情必须不成立。',
      '4. 情绪曲线：前 60% 压力上升，60%~85% 兑现（破局结果肉眼可见，见证者走「不屑→一怔→凑近细看→改口追问」坡度，禁突然降智猛夸），最后一拍留钩子，停在最高点，严禁大团圆客套收尾。'
    ].join('\n'),
    '== 共同硬规矩 ==',
    '5. 商品露出克制：全集只在最关键的一拍给商品正面高光特写（写清可见的真实物理细节），其余镜头商品自然在场不入焦，严禁每个镜头都塞商品。',
    '6. 每 3~5 秒一个冲击点：改变局面的动作、有意思的台词或新信息；每镜至少一个可拍的物理动作（递东西、凑近摸、转身展示、回头笑），纯说话的镜头是废戏。',
    '7. 台词硬规矩：单句 ≤15 字，一句一件事；口语化带人味，有潜台词；遮住名字也能认出是谁说的；全集至少 1 句能被截图传播的台词（金句/反差/反问/温情点睛，命中一型即可）。',
    '8. 严禁 AI 套话：眼底闪过一丝、嘴角勾起一抹、空气仿佛凝固、心中五味杂陈、意味深长地，以及「真好看」「好漂亮呀」这类空心夸奖。夸要夸得具体（这针脚，比我给你买的那件还密）。',
    '9. 具体物件代替抽象词：写「吊牌还没剪」「袖口起了球」这种看得见的细节，不写「质量很好」「很显气质」。',
    '',
    `要求：共 ${beats} 个 △ 镜头行（总时长 ${dur} 秒，平均每镜 3~4 秒）；台词总量约 ${Math.round(dur * (warm ? 2.5 : 3))}~${Math.round(dur * (warm ? 3.5 : 4))} 字，宁缺勿满；`,
    `${productName || '商品'}的颜色款式特征不得写错，商品特写必须与「商品凭什么立住」的理由一致；`,
    '角色称呼必须与【配角设定】中的名字完全一致（没有配角就只写主角）；不要出现品牌名、水印、字幕提示。'
  ].join('\n');

  const res = await fetch(LLM_BASE + '/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({
      model: model || LLM_MODEL_DEFAULT,
      stream: false,
      // 关闭思考模式：写作类任务不需要 reasoning，开启时空 content 概率高且 token 消耗大 10 倍
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userLines }
      ]
    }),
    signal: AbortSignal.timeout(120000)
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* keep raw */ }
  const content = data?.choices?.[0]?.message?.content;
  if (!res.ok || !content) {
    throw new Error('RH LLM 调用失败：' + (data?.error?.message || data?.msg || text.slice(0, 200)));
  }
  return { text: String(content).trim(), model: data.model || model || LLM_MODEL_DEFAULT, usage: data.usage || null };
}

module.exports = { rhKey, dramaReady, maskKey, rhUploadFile, submitDrama, queryDrama, aiScript, LLM_BASE, DRAMA_PATH };
