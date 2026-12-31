/**
 * 剧情短视频引擎（本地规则版）
 *
 * 输入：主题词、时长、比例、风格方向、商品名、卖点/金句、主角描述
 * 输出：可直接上即梦短剧画布的剧情方案 —— 角色卡 prompt、空镜场景卡 prompt、
 *      分镜（时间段 / 画面与表演 / 镜头 / 台词 / 声音 / 商品露出级别），
 *      以及按视频模型时长上限自动分组的片段 prompt 与字幕 SRT。
 *
 * 不调用任何付费接口，也不需要 CLI；后续交给 story-service 走 jimeng-novel。
 */

const VIDEO_MODELS = [
  { key: 'Seedance_2.0_mini', name: '即梦 Seedance 2.0 mini', minDur: 4, maxDur: 15, res: ['480p', '720p'], defaultRes: '720p', priceHint: '约 24 积分/4 秒（720p）' },
  { key: 'Seedance_2.6_flash', name: '即梦 Seedance 2.6 Flash', minDur: 4, maxDur: 30, res: ['480p', '720p', '1080p'], defaultRes: '720p', priceHint: '约 70 积分/10 秒' },
  { key: 'Seedance_2.5_flash', name: '即梦 Seedance 2.5 Flash', minDur: 4, maxDur: 30, res: ['480p', '720p'], defaultRes: '720p', priceHint: '约 150 积分/10 秒' },
  { key: 'Seedance_2.5', name: '即梦 Seedance 2.5', minDur: 4, maxDur: 30, res: ['480p', '720p', '1080p', '4k'], defaultRes: '720p', priceHint: '约 200 积分/10 秒' },
  { key: 'Seedance_2.6', name: '即梦 Seedance 2.6', minDur: 4, maxDur: 30, res: ['720p', '1080p', '4k'], defaultRes: '720p', priceHint: '约 260 积分/10 秒' },
  { key: 'kling_4.0', name: 'Kling 4.0', minDur: 3, maxDur: 30, res: ['720p', '1080p'], defaultRes: '720p', priceHint: '约 250 积分/10 秒' },
  { key: 'wan3.0', name: 'Wan 3.0', minDur: 4, maxDur: 30, res: ['480p', '720p', '1080p'], defaultRes: '720p', priceHint: '约 140 积分/10 秒' }
];

const IMAGE_MODEL = 'seedream_5.5';

const DURATIONS = [8, 10, 12, 15, 30, 45, 60];
const RATIOS = ['9:16', '16:9', '1:1'];

function normText(s, max) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max || 200);
}

function normalizeInput(body) {
  const b = body && typeof body === 'object' ? body : {};
  const duration = DURATIONS.includes(Number(b.duration)) ? Number(b.duration) : 15;
  const ratio = RATIOS.includes(b.ratio) ? b.ratio : '9:16';
  const style = 'family';
  const modelInfo = VIDEO_MODELS.find(m => m.key === b.model) || VIDEO_MODELS[0];
  const resolution = modelInfo.res.includes(b.resolution) ? b.resolution : modelInfo.defaultRes;
  const images = (Array.isArray(b.images) ? b.images : [])
    .map(x => ({ file: String(x.file || ''), name: normText(x.name || '商品图', 80) }))
    .filter(x => x.file);
  const roleImage = (b.roleImage && b.roleImage.file)
    ? { file: String(b.roleImage.file), name: normText(b.roleImage.name || '主角参考图', 80) }
    : null;
  const sceneImage = (b.sceneImage && b.sceneImage.file)
    ? { file: String(b.sceneImage.file), name: normText(b.sceneImage.name || '场景参考图', 80) }
    : null;
  return {
    title: normText(b.title, 40),
    theme: normText(b.theme, 12) || '日常',
    duration,
    ratio,
    style,
    productName: normText(b.productName, 24) || '童装',
    sellPoints: normText(b.sellPoints, 80),
    protagonist: normText(b.protagonist, 120) || (roleImage
      ? '以主角参考图为准，保持五官、发型、年龄与体型一致'
      : '8-10岁原创东亚男童，黑色短发，眉眼清秀、笑容阳光'),
    protagonistCustom: normText(b.protagonist, 120),
    roleImage,
    sceneImage,
    sceneDesc: normText(b.sceneDesc, 120),
    model: modelInfo.key,
    resolution,
    images
  };
}

function isNewYear(theme) {
  return /新年|春节|除夕|过年|元旦|马年|羊年|生肖/.test(theme || '');
}

function pickStyle() {
  return 'family';
}

function isKnitwear(input) {
  return /毛衣|针织|卫衣|开衫|毛线|羊绒/.test(`${input.productName || ''} ${input.sellPoints || ''}`);
}

// 商品图案/工艺描述：有卖点用卖点，没有就用通用描述，绝不硬编码某个具体图案
function productLook(input) {
  return input.sellPoints || '商品正面图案、颜色、版型等细节清晰完整';
}

function productHero(input) {
  return input.productName || '这件童装';
}

function sceneSpec(theme, styleKey, sceneDesc) {
  if (sceneDesc) {
    return {
      key: 'cast/场景.自定义',
      name: '自定义场景',
      alias: '场景',
      prompt: `${sceneDesc}，纯空镜、绝对无人：${theme || '日常'}氛围，暖调明亮、自然生活光，写实实拍质感；3/4 斜角构图，前景、中景、背景三层纵深；画面干净整洁，无人物、无文字、无招牌、无杂乱装饰，不出现任何商品、包装或手写卡片。9:16 竖屏。`,
      desc: `${sceneDesc}（按场景描述生成，纯空镜）`
    };
  }
  if (styleKey === 'outfit') {
    return {
      key: 'cast/明亮卧室.默认',
      name: '明亮卧室',
      alias: '卧室',
      prompt: '新年氛围的明亮卧室纯空镜，绝对无人：浅色木质衣柜与穿衣镜、米白床品、床头暖光小台灯、窗台贴一张红色窗花、浅木地板；3/4 斜角构图，前景床尾、中景穿衣镜与衣柜、背景窗景三层纵深；暖调明亮、画面干净整洁，无人物、无文字、无招牌、无杂物。9:16 竖屏。',
      desc: '明亮卧室（穿衣镜、木质衣柜、暖光台灯、红窗花，纯空镜）'
    };
  }
  if (styleKey === 'street') {
    return {
      key: 'cast/年货市集.默认',
      name: '年货市集',
      alias: '市集',
      prompt: '新年年货市集街道纯空镜，绝对无人：两侧红色灯棚与成串红灯笼、摊位挂着春联福字、暖黄灯串、青石板路面延伸向远处；3/4 斜角构图，前景摊位一角、中景街道、背景灯棚人流通道三层纵深；暖调热闹但画面干净，无人物、无文字、无招牌、无杂乱垃圾。9:16 竖屏。',
      desc: '年货市集（红灯笼、灯棚摊位、青石板街，纯空镜）'
    };
  }
  if (isNewYear(theme)) {
    return {
      key: 'cast/新年客厅.默认',
      name: '新年客厅',
      alias: '客厅',
      prompt: '新年客厅纯空镜，绝对无人：米色布艺沙发、原木茶几（桌面空无一物，不放任何商品、包装或手写卡片）、暖黄色落地灯与两盏红灯笼点缀、浅木地板、落地窗透进傍晚暖光；3/4 斜角构图，前景沙发、中景茶几、背景窗景三层纵深；暖调明亮、画面干净整洁，无人物、无文字、无招牌、无杂乱装饰。9:16 竖屏。',
      desc: '新年客厅（红灯笼、暖黄灯、米色沙发、原木茶几，纯空镜）'
    };
  }
  return {
    key: 'cast/温馨客厅.默认',
    name: '温馨客厅',
    alias: '客厅',
    prompt: '温馨居家客厅纯空镜，绝对无人：米色布艺沙发、原木茶几（桌面空无一物，不放任何商品、包装或手写卡片）、暖色落地灯、浅木地板、落地窗透进柔和自然光；3/4 斜角构图，前景沙发、中景茶几、背景窗景三层纵深；画面干净整洁，无人物、无文字、无招牌。9:16 竖屏。',
    desc: '温馨客厅（暖光、米色沙发、原木茶几，纯空镜）'
  };
}

function beatsFor(styleKey, input, duration) {
  const theme = input.theme || '新年';
  const isNY = isNewYear(theme);
  const festive = isNY ? '新年' : theme;
  const productName = input.productName;
  const gold = (input.sellPoints || '').includes('小羊') ? '' : '';
  const look = productLook(input);
  const hero = productHero(input);

  const showDetail = `${productName}正面白色小羊戴金色皇冠、系黄色围巾、周围散落金色星星，罗纹圆领与袖口清晰平整`;
  const baseBeats = [];

  if (styleKey === 'comeback') {
    baseBeats.push({
      title: '开场立压 · 旧衣被吐槽',
      action: `大年初一拜年合影前，${festive}客厅里，男孩穿着洗得发灰的旧卫衣站在沙发边，表哥穿着崭新外套走进画面，上下打量他一眼，语带调侃地开口；男孩抿紧嘴、低头捏住衣角，沙发上叠放着一件红色针织毛衣（只露出小羊图案一角）。`,
      camera: '固定中景，平视，两人一左一右；末尾轻推男孩低头的手部',
      dialogue: [{ speaker: '表哥', text: '过年拜年，就穿这个呀？' }],
      sound: '客厅环境声、窗外隐约爆竹声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '广告正面高光 · 换衣亮相',
      action: `男孩转身换上${productName}，走回客厅暖灯下站定，双手自然垂在身侧；镜头正面中景缓慢推近，胸前白色小羊戴金色皇冠、黄色围巾与金色星星清晰饱满，红色针织在暖光下很精神；男孩抬起头，露出自信笑容。`,
      camera: '正面中景，缓慢推近至胸腹，平视',
      dialogue: [{ speaker: '妈妈（画外）', text: '新年穿红，才精神。' }],
      sound: '针织物轻微摩擦声、客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 小羊应景',
      action: `手部与面料局部特写：手指轻抚过平整细腻的针织纹理与罗纹袖口，小羊皇冠、星星图案清晰不变形；男孩抬臂转身展示侧面轮廓，下摆罗纹利落收住。表哥凑近半步，盯着小羊图案愣了一下。`,
      camera: '局部特写（胸口图案 → 袖口罗纹），略微俯拍',
      dialogue: [{ speaker: '表哥', text: '这是小羊？今年正好应景。' }],
      sound: '轻快客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '反转收束 · 追问同款',
      action: `快门倒计时声中，男孩穿着红色毛衣自然站到合影 C 位，双手垂放、挺直背脊，红色在人群里最亮眼；表哥放下手机凑过来，表情从愣住变成服气，家人笑着围拢，画面在合影定格瞬间结束。`,
      camera: '中景拉远成全家合影构图，平视，定格 0.5 秒',
      dialogue: [{ speaker: '表哥', text: '链接发我，我也来一件。' }],
      sound: '快门声、家人笑声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'countdown') {
    baseBeats.push({
      title: '开场立压 · 开场前出状况',
      action: `新年市集直播开场前 5 分钟，临时小模特身上那件旧毛衣沾了毛球、颜色发暗，负责人在一旁皱眉催促；男孩站在补光灯边攥着衣角，桌上叠放着一件${productName}（只露出红色边角）。`,
      camera: '手持中景，轻微晃动，平视；急推负责人皱眉特写',
      dialogue: [{ speaker: '负责人', text: '马上开场了，这样怎么上镜？' }],
      sound: '市集人声、直播设备调试声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 换上红毛衣',
      action: `男孩换上${productName}走进补光灯下，站定正面朝向镜头；红色圆领针织挺括合身，胸前白色小羊戴金色皇冠、黄色围巾与金色星星清晰亮眼，男孩抬头露出笑容，镜头正面中景缓慢推近。`,
      camera: '正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '负责人', text: '这件行，喜庆又上镜！' }],
      sound: '补光灯电流轻响、市集环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 面料特写下',
      action: `镜头切近：手指划过平整细腻的针织面料与罗纹袖口，没有乱毛球，小羊皇冠与星星提花清晰整齐；男孩自然抬手转身，红色在灯光下均匀饱满。负责人凑近看了一眼，点头。`,
      camera: '局部大特写（面料纹理 → 小羊图案 → 罗纹袖口）',
      dialogue: [{ speaker: '负责人', text: '这质感，镜头怼近也稳。' }],
      sound: '轻快环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 开场追问',
      action: `直播倒计时归零，男孩穿着红毛衣坐在镜头前，笑着挥手开场；负责人退到一旁看着弹幕，露出意外又满意的表情，画面停在男孩与红色毛衣正面。`,
      camera: '正面中近景，平视，缓慢拉远',
      dialogue: [{ speaker: '负责人', text: '弹幕都在问这件，链接挂上。' }],
      sound: '开场提示音、轻快环境声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'heal') {
    baseBeats.push({
      title: '开场 · 暖灯下等妈妈',
      action: `${festive}傍晚，客厅只开着一盏暖黄落地灯，窗外天色渐暗；男孩穿着洗旧的灰色家居服坐在沙发上，怀里抱着一件叠好的${productName}（只露出红色领口一角），不时望向玄关门口。`,
      camera: '固定中景，略低机位，暖调；末尾轻推男孩望向门口的眼神',
      dialogue: [{ speaker: '男孩', text: '妈妈今天又要很晚才回来吗……' }],
      sound: '挂钟滴答声、窗外零星爆竹声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 给妈妈的惊喜',
      action: `门锁轻响，妈妈拎着年货推门进来；男孩跑过去把她拉到客厅中央，转身换上${productName}再跑回来站定，双手自然垂在身侧；镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰饱满，红色在暖灯下很精神；男孩仰头笑，妈妈眼眶一热，蹲下伸手替他抚平领口。`,
      camera: '正面中景，缓慢推近至胸腹，平视',
      dialogue: [{ speaker: '妈妈', text: '这是给妈妈的新年惊喜呀？真好看。' }],
      sound: '开门声、针织物轻微摩擦声、客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 指尖的温度',
      action: `妈妈的手与面料局部特写：指尖轻抚过平整细腻的针织纹理和罗纹袖口，${look}清晰不变形；男孩抬手转身展示侧面轮廓，下摆罗纹利落收住；妈妈把男孩轻轻搂进怀里。`,
      camera: '局部特写（胸口图案 → 罗纹袖口），略微俯拍',
      dialogue: [{ speaker: '妈妈', text: '针脚真细，摸着就暖和。' }],
      sound: '轻缓客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 新年快乐',
      action: `母子俩并肩坐在暖灯下，妈妈剥橘子递给男孩，男孩穿着红色毛衣靠在她肩头笑；镜头缓慢拉远，画面停在温馨的客厅全景，定格 0.5 秒。`,
      camera: '中景缓慢拉远成客厅全景，平视，定格 0.5 秒',
      dialogue: [{ speaker: '男孩', text: '妈妈，新年快乐。' }],
      sound: '家人轻笑、窗外爆竹声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'comedy') {
    baseBeats.push({
      title: '开场 · 奶奶的乌龙',
      action: `${festive}客厅里，奶奶戴着老花镜，把沙发上叠着的${productName}当成新买的红灯笼，拎起袖子就要往灯绳上挂；男孩从房间冲出来，踮脚去够，急得直摆手。`,
      camera: '固定中景，平视，喜剧感构图；末尾快推奶奶举着毛衣的手',
      dialogue: [{ speaker: '奶奶', text: '这红灯笼怎么还长毛了？' }],
      sound: '客厅环境声、衣架轻碰声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 原来是小羊',
      action: `男孩换上${productName}，走到奶奶面前站定转了一圈；镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰醒目，红色在暖光下很喜庆；奶奶凑近看清，先愣住，随后笑出声。`,
      camera: '正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '奶奶', text: '哎哟，是小羊！不是灯笼，是给我大孙子买的新衣裳！' }],
      sound: '针织物摩擦声、奶奶笑声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 奶奶上手摸',
      action: `奶奶的手指与面料局部特写：捏了捏罗纹袖口又抚过胸口提花，${look}清晰不变形，针织纹理平整不起球；男孩配合地抬臂转身，下摆罗纹利落回弹。`,
      camera: '局部特写（袖口罗纹 → 胸口图案），略微俯拍',
      dialogue: [{ speaker: '爷爷（画外）', text: '这料子厚实，孩子穿着不扎吧？' }],
      sound: '轻快客厅环境声、家人轻笑',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '反转收束 · 拉去拜年',
      action: `奶奶笑眯眯地替男孩理好领口，拉着他往门口走，顺手拿起年货；男孩穿着红毛衣回头朝镜头笑，画面定格在祖孙俩出门的瞬间。`,
      camera: '中景跟随，平视，定格 0.5 秒',
      dialogue: [{ speaker: '奶奶', text: '走，跟奶奶拜年去，让他们看看我家小福星！' }],
      sound: '家人笑声、开门声、远处爆竹声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'festive') {
    baseBeats.push({
      title: '开场 · 贴不上的福字',
      action: `${festive}客厅里挂着红灯笼、桌上摆着春联和福字；男孩穿着旧灰卫衣踮脚去贴门上的福字，够不着，袖口还蹭了一道浆糊，有点泄气地低头；旁边椅背上搭着${productName}（只露出红色一角）。`,
      camera: '固定中景，平视，暖红年味；末尾轻推男孩沾着浆糊的袖口',
      dialogue: [{ speaker: '男孩', text: '够不到……袖子也弄脏了。' }],
      sound: '客厅环境声、纸页轻响',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 新年穿红',
      action: `男孩换上${productName}，踩着小板凳把福字贴正，转身面向客厅中央站定；镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰饱满，红色与灯笼、春联相互呼应，男孩抬手作揖拜年，笑容明亮。`,
      camera: '正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '爷爷（画外）', text: '新年穿红，福气自己来。' }],
      sound: '纸页抚平声、客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 红纸与红衣',
      action: `局部特写：男孩抬手抚过刚贴好的春联，罗纹袖口利落平整，${look}清晰不变形；镜头再切到胸口提花与下摆罗纹，红色饱满均匀，没有一处线头。`,
      camera: '局部特写（袖口罗纹 → 胸口小羊 → 下摆），略微俯拍',
      dialogue: [{ speaker: '男孩', text: '爷爷奶奶新年好，恭喜发财！' }],
      sound: '轻快环境声、远处爆竹声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 全家拜年',
      action: `奶奶递来红包，男孩穿着红毛衣双手接过、弯腰道谢；家人笑着围拢，镜头缓慢拉远成全家团圆构图，红灯笼暖光落在红衣上，画面定格 0.5 秒。`,
      camera: '中景缓慢拉远成全家构图，平视，定格 0.5 秒',
      dialogue: [{ speaker: '奶奶', text: '这红毛衣真喜庆，像年画里走出来的小福娃。' }],
      sound: '家人笑声、爆竹声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'outfit') {
    baseBeats.push({
      title: '开场 · 镜前选衣',
      action: `${festive}卧室穿衣镜前，男孩穿着普通灰色卫衣，对着镜子拉了拉衣角、摇摇头；床边叠着${productName}（只露出红色一角），床头暖灯亮着，窗上贴着红窗花。`,
      camera: '固定中景，平视，明亮暖调；末尾轻推男孩摇头的表情',
      dialogue: [{ speaker: '男孩', text: '今天拜年，穿哪件呀？' }],
      sound: '卧室环境声、衣料轻响',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 换装亮相',
      action: `男孩换上${productName}重新站到镜前，又转身正面朝向镜头，双手自然垂在身侧；镜头正面中景缓慢推近，${hero}版型合身、肩线利落，${look}清晰醒目，红色衬得脸色很精神；男孩对着镜子转了一圈，露出满意笑容。`,
      camera: '正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '男孩', text: '就它了，红色最喜庆！' }],
      sound: '针织物摩擦声、轻快卧室环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 一衣多穿',
      action: `快切三组穿搭（同一机位连续展示）：① 单穿${productName}配深色长裤；② 外搭浅色马甲叠穿；③ 领口加一条围巾。最后切到商品局部特写：手部整理罗纹圆领与袖口，${look}清晰不变形，下摆罗纹利落。`,
      camera: '中景快切 → 局部特写（领口 → 袖口 → 提花）',
      dialogue: [{ speaker: '妈妈（画外）', text: '单穿、叠穿都好看，一件能顶三套。' }],
      sound: '轻快环境声、衣料摩擦声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · OOTD 出门',
      action: `男孩穿着红毛衣、背着小包走到卧室门口，回头朝镜头挥了挥手；镜头缓慢拉远带出穿衣镜里的正面倒影，画面定格 0.5 秒。`,
      camera: '中近景缓慢拉远，平视，定格 0.5 秒',
      dialogue: [{ speaker: '男孩', text: '新年第一套，搞定！' }],
      sound: '轻快环境声、门把轻响',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'suspense') {
    baseBeats.push({
      title: '开场 · 神秘的红包裹',
      action: `${festive}傍晚，客厅只开了半边灯，沙发上放着一个被打开的红色礼袋；妈妈拎着菜进门，发现袋子被动过，脚步一顿，神情疑惑；男孩躲在房门后攥着旧灰色卫衣的衣角，袋口只露出${productName}的一角。`,
      camera: '固定中景，平视，偏暗暖调；末尾轻推妈妈疑惑的眼神',
      dialogue: [{ speaker: '妈妈', text: '谁动过这个袋子？' }],
      sound: '挂钟滴答、塑料袋轻响',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '反转揭晓 · 灯亮亮相',
      action: `男孩深吸一口气，从门后走出来，已经换上${productName}，站到客厅中央；妈妈伸手按亮主灯，镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰饱满，红色在灯下格外亮眼；男孩举起一张手绘贺卡，小声却认真地开口。`,
      camera: '正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '男孩', text: '是我……我想穿上它，第一个给你拜年。' }],
      sound: '开关轻响、纸卡轻响、客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 妈妈细看',
      action: `妈妈蹲下身，手指与面料局部特写：指腹抚过平整的针织纹理与罗纹袖口，${look}清晰不变形；男孩配合地抬臂转身展示，下摆罗纹利落收住，妈妈眼圈微红。`,
      camera: '局部特写（胸口图案 → 罗纹袖口），略微俯拍',
      dialogue: [{ speaker: '妈妈', text: '原来是给我的惊喜……这针织摸着手感真好。' }],
      sound: '轻缓客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 暖灯团圆',
      action: `客厅暖灯全亮，妈妈把男孩搂在怀里，两人挨着坐在沙发上翻看贺卡；镜头缓慢拉远带出红灯笼与暖灯，画面定格 0.5 秒。`,
      camera: '中景缓慢拉远成客厅全景，平视，定格 0.5 秒',
      dialogue: [{ speaker: '妈妈', text: '新年穿红，谢谢宝贝。' }],
      sound: '家人轻笑、窗外爆竹声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'street') {
    baseBeats.push({
      title: '开场 · 市集里没人注意',
      action: `${festive}年货市集，红灯笼灯棚下人来人往；男孩穿着旧灰卫衣站在摊位边，怀里抱着装${productName}的纸袋（只露出红色边角），踮脚张望却没人留意，有点失落。`,
      camera: '手持中景，轻微晃动，平视，市集纵深构图',
      dialogue: [{ speaker: '路人（画外）', text: '麻烦让一让，借过借过。' }],
      sound: '市集人声、摊位吆喝声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 灯笼摊前亮相',
      action: `男孩换上${productName}，走到灯笼摊前站定，转身正面朝向镜头；镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰饱满，红色在成串红灯笼下最亮眼；摊主阿姨抬头一看，眼睛一亮，放下手里的灯笼。`,
      camera: '正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '摊主阿姨', text: '哎哟，这红毛衣真精神！' }],
      sound: '市集人声、灯笼轻晃声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 摊主上手摸',
      action: `摊主阿姨与面料局部特写：她伸手捏了捏罗纹袖口、抚过胸口提花，${look}清晰不变形，针织纹理平整厚实；男孩配合地抬臂转了个圈，下摆罗纹利落。`,
      camera: '局部特写（袖口罗纹 → 胸口图案），略微俯拍',
      dialogue: [{ speaker: '摊主阿姨', text: '小羊戴皇冠，这提花手工不便宜吧？哪家店买的？' }],
      sound: '市集环境声、路人脚步',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 被围住追问',
      action: `周围路人纷纷回头围过来，有人弯腰问链接、有人举手机拍照；男孩穿着红毛衣被围在灯笼摊前，笑得有点不好意思，画面定格 0.5 秒。`,
      camera: '中景缓慢拉远成围观构图，平视，定格 0.5 秒',
      dialogue: [{ speaker: '路人', text: '小朋友，链接在哪？我也想给我家孩子买一件！' }],
      sound: '市集人声、笑声',
      exposure: 'L3',
      useProduct: true
    });
  } else {
    const casual = isNY ? '过年啦，就穿这个呀？' : '今天出门，就穿这个呀？';
    const spaceWord = input.sceneDesc ? (input.sceneDesc.replace(/[，,。;；].*$/, '').slice(0, 10) || '室内') : '客厅';
    const detailTip = isKnitwear(input) ? '平整细腻的针织纹理与罗纹袖口' : '平整的面料纹理与车线细节';
    const detailCam = isKnitwear(input) ? '正面图案 → 袖口/下摆罗纹' : '正面图案 → 袖口/下摆细节';
    baseBeats.push({
      title: '开场 · 亲戚随口一句',
      action: `${festive}，${spaceWord}里暖灯亮着；男孩穿着旧灰色家居卫衣站在一边，来做客的表姐端着水果随口一句，男孩低下头捏住衣角。一旁叠着刚拿出来的${productName}，只露出一点边角。`,
      camera: '固定中景，平视，暖调；末尾轻推男孩低头的手',
      dialogue: [{ speaker: '表姐', text: casual }],
      sound: isNY ? `${spaceWord}环境声、远处零星爆竹声` : `${spaceWord}环境声`,
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 换装亮相',
      action: `男孩换上${productName}，走到${spaceWord}暖灯下站定，双手自然垂在身侧；镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰饱满，整体颜色与版型在暖光下很精神；男孩抬头露出笑容。表姐端着果盘的手一顿，目光落在他身上。`,
      camera: '正面中景，缓慢推近至胸腹，平视',
      dialogue: [{ speaker: '妈妈（画外）', text: isNY ? '新年穿新衣，才精神。' : '换上这身，真精神。' }],
      sound: `衣物摩擦声、${spaceWord}环境声`,
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 近看质感',
      action: `手部与面料局部特写：手指抚过${detailTip}，${look}清晰不变形；男孩自然抬臂转身展示侧面轮廓，下摆利落。表姐凑近半步，指着商品细节笑着开口。`,
      camera: `局部特写（${detailCam}），略微俯拍`,
      dialogue: [{ speaker: '表姐', text: '细节还挺讲究，哪儿买的？' }],
      sound: `轻快${spaceWord}环境声、家人轻笑`,
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '反转收束 · 全家追问',
      action: `表姐举起手机要拍合影，男孩穿着${productName}被家人拉到中间站好，双手垂在身侧、背脊挺直，整体在暖灯下最亮眼；表姐一边按快门一边低头看手机，家人笑着围拢，画面在合影定格瞬间结束。`,
      camera: '中景缓慢拉远成全家合影构图，平视，定格 0.5 秒',
      dialogue: [{ speaker: '表姐', text: '链接发我，我也给我家孩子来一件。' }],
      sound: '快门声、家人笑声',
      exposure: 'L3',
      useProduct: true
    });
  }

  // 超短时长（8/10 秒）只保留 3 拍：开场立压 → 正面高光 → 反转收束，避免 4 拍挤成 2 秒一闪
  const short = duration < 12 && baseBeats.length === 4;
  const beats = short ? [baseBeats[0], baseBeats[1], baseBeats[3]] : baseBeats;

  // 按目标总时长缩放时间轴（整数秒；12 秒以上每拍不小于 3 秒，8/10 秒允许 2 秒起）
  const n = beats.length;
  const total = duration;
  const minSeg = total >= 12 ? 3 : 2;
  const fractions = n === 3 ? [0.35, 0.7, 1] : [0.27, 0.53, 0.8, 1];
  const raw = fractions.map(f => Math.round(total * f));
  const bounds = [0];
  for (let i = 0; i < n - 1; i++) {
    let t = raw[i];
    const minEnd = bounds[i] + minSeg;
    const maxEnd = total - (n - 1 - i) * minSeg;
    t = Math.max(minEnd, Math.min(maxEnd, t));
    bounds.push(t);
    if (bounds[i + 1] <= bounds[i]) bounds[i + 1] = bounds[i] + minSeg;
  }
  bounds.push(total);
  return beats.map((b, i) => Object.assign({}, b, {
    idx: i + 1,
    start: bounds[i],
    end: bounds[i + 1],
    duration: bounds[i + 1] - bounds[i],
    key: ''
  }));
}

function buildPlan(rawInput) {
  const input = normalizeInput(rawInput);
  if (!input.title) input.title = `${input.theme}·${input.productName}短片`;
  const styleKey = pickStyle(input);
  const stylePreset = { name: '情感家宴' };
  const scene = sceneSpec(input.theme, styleKey, input.sceneDesc);
  if (input.sceneImage) {
    scene.key = 'cast/场景.参考';
    scene.desc = '以上传的场景参考图为准，保持空间布局、陈设与光线一致';
  }
  const beats = beatsFor(styleKey, input, input.duration);

  const roleKey = input.roleImage ? 'cast/主角.定妆' : 'cast/小男主.默认';
  const roleName = '小男主';
  const rolePrompt = input.protagonistCustom
    ? `原创童装模特角色定妆照：${input.protagonistCustom}；穿基础款素色上衣与长裤（避开商品同款颜色与款式，不穿商品同款服装），双手自然垂放、空手，不拿任何商品或包装；浅暖灰纯色背景，柔和正面光；9:16 竖屏七分身居中构图，头顶留白约 18%，画面干净，无文字、无道具、无商品。`
    : `原创 8-10 岁东亚男童角色定妆照：黑色短发，眉眼清秀、笑容阳光；穿深蓝灰色圆领卫衣与深色长裤（避开商品同款颜色与款式，不穿商品同款服装），双手自然垂放、空手，不拿任何商品或包装；浅暖灰纯色背景，柔和正面光；9:16 竖屏七分身居中构图，头顶留白约 18%，画面干净，无文字、无道具、无商品。`;
  const roleVoice = '8-10岁清亮童声，语速自然偏快';

  const sellPoints = input.sellPoints;
  const productTruth = `${input.productName}（以商品原图为准，严禁改色、改图案、改结构）：${productHero(input)}，${isKnitwear(input) ? '正面' : ''}${productLook(input)}${isKnitwear(input) ? '，罗纹圆领/袖口/下摆' : ''}${sellPoints ? '；卖点：' + sellPoints : ''}。`;

  const storyLine = {
    comeback: `大年初一拜年合影前，男孩穿旧衣被表哥调侃；换上${input.productName}站到 C 位，表哥愣住改口追问链接。`,
    countdown: `新年市集直播开场前，旧毛衣起球被嫌；换上平整的${input.productName}，面料细节经得起镜头特写，弹幕追问。`,
    heal: `暖灯下等妈妈回家，男孩换上${input.productName}给妈妈一个新年惊喜，客厅都暖了起来。`,
    comedy: `奶奶把${input.productName}当成红灯笼要挂起来；男孩换上后奶奶笑翻，拉着他去拜年。`,
    festive: `除夕贴福字够不着，男孩换上${input.productName}踩凳把福字贴正，新衣与灯笼春联同框，全家拜年。`,
    outfit: `镜前纠结拜年穿什么，男孩换上${input.productName}，单穿、叠穿、配围巾三组 OOTD 一套搞定。`,
    suspense: `沙发上的礼袋被动过，妈妈疑惑追问；灯亮后男孩穿着${input.productName}举着贺卡说“想第一个给你拜年”。`,
    street: `年货市集里没人注意的旧衣男孩，换上${input.productName}后被摊主和路人围住追问链接。`
  }[styleKey] || `客厅里男孩穿旧衣被表姐随口一句压得低头；换上${input.productName}后整个人精神起来，全家目光齐转，表姐追问链接。`;

  const plan = {
    version: 1,
    createdAt: Date.now(),
    input,
    styleKey,
    styleName: stylePreset.name,
    logline: storyLine,
    product: { name: input.productName, truth: productTruth, sellPoints },
    role: {
      key: roleKey,
      name: roleName,
      alias: '小男主',
      voice: roleVoice,
      prompt: rolePrompt,
      desc: input.protagonist
    },
    scene: Object.assign({}, scene, { desc: scene.desc }),
    beats,
    model: input.model,
    ratio: input.ratio,
    resolution: input.resolution,
    duration: input.duration
  };
  plan.scriptText = buildScriptText(plan);
  plan.promptPreview = buildSegmentPrompt(plan, { start: 0, end: plan.duration, beats: plan.beats });
  return plan;
}

function buildScriptText(plan) {
  const lines = [];
  lines.push(`《${plan.input.title}》`);
  lines.push(`主题：${plan.input.theme}｜时长：${plan.duration} 秒｜比例：${plan.ratio}`);
  lines.push(`一句话故事：${plan.logline}`);
  lines.push('');
  lines.push(`【商品真值】${plan.product.truth}`);
  lines.push(`【主角】${plan.role.desc}（角色卡：${plan.role.name}，原创形象，不采用真实人物肖像）`);
  lines.push(`【固定空间】${plan.scene.desc}`);
  lines.push('');
  for (const b of plan.beats) {
    lines.push(`${b.start}-${b.end}秒｜${b.title}（商品露出 ${b.exposure}）`);
    lines.push(`  画面与表演：${b.action}`);
    lines.push(`  镜头调度：${b.camera}`);
    const dlg = (b.dialogue || []).map(d => `${d.speaker}：“${d.text}”`).join('；');
    lines.push(`  台词：${dlg || '（无）'}`);
    lines.push(`  声音：${b.sound}`);
  }
  return lines.join('\n');
}

// 片段 prompt：把落在该片段时间段内的分镜合并成高信噪比电影指令
function buildSegmentPrompt(plan, seg) {
  const beats = seg.beats || plan.beats;
  const roleDesc = plan.role.desc;
  const lines = [];
  lines.push(`${plan.ratio === '9:16' ? '9:16竖屏' : plan.ratio === '16:9' ? '16:9横屏' : '1:1方形'}，${seg.end - seg.start}秒，${plan.input.theme}主题，真人童装实拍，写实生活质感、自然生活光，抖音童装宣传短视频风格，轻微手持呼吸感。`);
  lines.push(`固定空间：{{${plan.scene.alias}}}——${plan.scene.desc}。全程不换场景。`);
  lines.push(`主角：{{${plan.role.alias}}}，${roleDesc}；本片身穿{{商品}}（${productHero(plan.input)}，版型合身，双手自然垂放）。`);
  lines.push(`商品：{{商品}} 为真实商品原图，严禁改变商品原有颜色、图案与结构（${productLook(plan.input)}${isKnitwear(plan.input) ? '，罗纹结构' : ''}）；商品正面亮相时位于画面视觉中心。`);
  for (const b of beats) {
    const start = Math.max(0, b.start - seg.start);
    const end = Math.min(seg.end - seg.start, b.end - seg.start);
    lines.push(`${start}-${end}秒｜${b.title}：${b.action}镜头：${b.camera}。`);
    const dlg = (b.dialogue || []).map(d => `${d.speaker}说“${d.text}”`).join('；');
    if (dlg) lines.push(`台词（自然口语，画面内人物说话时口型自然对上）：${dlg}。`);
    lines.push(`声音：${b.sound}。`);
  }
  lines.push('全程只保留人物对白与环境声，不生成背景音乐、不生成字幕、不生成水印；画面不出现任何乱码文字或额外品牌标识。');
  return lines.join('\n');
}

/**
 * 按视频模型时长上下限把整段时长切成若干视频片段。
 * 返回 [{ key:'E01/S01', name:'第 1 段', start, end, duration, prompt, beats, useProduct }]
 */
function groupSegments(plan, modelKey) {
  const info = VIDEO_MODELS.find(m => m.key === (modelKey || plan.model)) || VIDEO_MODELS[0];
  const total = plan.duration;
  const minDur = info.minDur || 4;
  const maxDur = info.maxDur || 15;
  let segCount = 1;
  if (total > maxDur) segCount = Math.ceil(total / maxDur);
  // 每段尽量均匀，且不小于 minDur
  let durations = [];
  if (segCount === 1) durations = [total];
  else {
    const base = Math.floor(total / segCount);
    let rem = total - base * segCount;
    for (let i = 0; i < segCount; i++) durations.push(base + (i < rem ? 1 : 0));
  }
  // 防止某段小于模型下限
  if (durations.some(d => d < minDur) && segCount > 1) {
    const avg = Math.ceil(total / Math.ceil(total / minDur));
    segCount = Math.ceil(total / Math.min(maxDur, Math.max(minDur, avg)));
    const b = Math.floor(total / segCount);
    let r = total - b * segCount;
    durations = Array.from({ length: segCount }, (_, i) => b + (i < r ? 1 : 0));
  }
  const segments = [];
  let cursor = 0;
  for (let i = 0; i < durations.length; i++) {
    const start = cursor;
    const end = cursor + durations[i];
    cursor = end;
    const beats = plan.beats.filter(b => b.start < end && b.end > start).map(b => ({
      start: Math.max(b.start, start),
      end: Math.min(b.end, end),
      title: b.title,
      action: b.action,
      camera: b.camera,
      dialogue: b.dialogue || [],
      sound: b.sound,
      exposure: b.exposure,
      useProduct: b.useProduct !== false
    }));
    const seg = {
      key: `E01/S${String(i + 1).padStart(2, '0')}`,
      name: `第 ${i + 1} 段`,
      start,
      end,
      duration: end - start,
      beats,
      useProduct: beats.some(b => b.useProduct !== false)
    };
    seg.prompt = buildSegmentPrompt(plan, seg);
    segments.push(seg);
  }
  return segments;
}

function buildShotsMarkdown(plan, segments) {
  const out = [`# 第 1 集 · 视频分段提示词（${plan.input.title}）`, ''];
  for (const seg of segments) {
    out.push(`## S${seg.key.split('S').pop()}`);
    out.push('');
    out.push(seg.prompt);
    out.push('');
  }
  return out.join('\n');
}

function srtTime(sec) {
  const t = Math.max(0, Number(sec) || 0);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const ms = Math.round((t - Math.floor(t)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function buildSrt(plan) {
  const items = [];
  for (const b of plan.beats) {
    for (const d of (b.dialogue || [])) {
      if (!d.text) continue;
      items.push({ start: b.start, end: Math.max(b.start + 0.8, b.end - 0.3), text: d.text });
    }
  }
  if (!items.length) return '';
  return items.map((it, i) => `${i + 1}\n${srtTime(it.start)} --> ${srtTime(it.end)}\n${it.text}\n`).join('\n');
}

module.exports = {
  VIDEO_MODELS,
  IMAGE_MODEL,
  DURATIONS,
  RATIOS,
  normalizeInput,
  buildPlan,
  buildScriptText,
  groupSegments,
  buildSegmentPrompt,
  buildShotsMarkdown,
  buildSrt
};
