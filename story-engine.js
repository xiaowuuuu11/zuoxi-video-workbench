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
  const style = STORY_STYLES[String(b.style || '').trim()] ? String(b.style).trim() : 'family';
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
  // 配角（多人剧情）：每个配角 = 称呼 + 外形描述 / 参考图 / 留空由 AI 原创生成（形象不参照对标视频演员）
  const characters = (Array.isArray(b.characters) ? b.characters : [])
    .slice(0, 4)
    .map(c => ({
      name: normText(c && c.name, 12),
      desc: normText(c && c.desc, 120),
      image: (c && c.image && c.image.file)
        ? { file: String(c.image.file), name: normText(c.image.name || '配角参考图', 80) }
        : null
    }))
    .filter(c => c.name || c.desc || c.image);
  const theme = normText(b.theme, 12) || '日常';
  const productName = normText(b.productName, 24) || '童装';
  return {
    // 标题缺省时按「主题·商品·时长」生成（CLI init --title 不接受空串）
    title: normText(b.title, 40) || normText(`${theme}·${productName}·${duration}秒`, 40),
    theme,
    duration,
    ratio,
    style,
    productName,
    sellPoints: normText(b.sellPoints, 80),
    protagonist: normText(b.protagonist, 120) || (roleImage
      ? '以主角参考图为准，保持五官、发型、年龄与体型一致'
      : '8-10岁原创东亚男童，黑色短发，眉眼清秀、笑容阳光'),
    protagonistCustom: normText(b.protagonist, 120),
    roleImage,
    sceneImage,
    characters,
    sceneDesc: normText(b.sceneDesc, 120),
    // 还原剧本（RunningHub 剧本还原 Markdown）：提供时替换内置四拍剧情，按官方「导入剧本」路径走
    scriptText: String(b.scriptText || '').trim().slice(0, 40000),
    model: modelInfo.key,
    resolution,
    images
  };
}

function isNewYear(theme) {
  return /新年|春节|除夕|过年|元旦|马年|羊年|生肖/.test(theme || '');
}

function pickStyle(input) {
  const s = String((input && input.style) || '').trim();
  return STORY_STYLES[s] ? s : 'family';
}

// 内置剧情风格库：与即梦官方「创作风格参考预设库」8 套一一对应（jimeng-drama: references/ecommerce/story-and-genre.md 第 2 节）
// 预设1 小人物反讽逆袭流→comeback｜预设2 东方人情与餐桌暗流→family｜预设3 悬疑信息差→suspense｜预设4 黑色幽默→comedy
// 预设5 强仪式感美学与古装/史诗→ritual｜预设6 都市情绪拉扯→romance｜预设7 倒计时连锁危机→countdown｜预设8 清透生活烟火→heal
const STORY_STYLES = {
  family:    { name: '合家亲情', desc: '家人随口一句 → 换装亮相 → 细节讲究 → 合影追问（温和百搭）' },
  heal:      { name: '温馨治愈', desc: '暖灯等妈妈 → 惊喜换装 → 指尖的温度 → 温情收束（无冲突，靠感情）' },
  comedy:    { name: '乌龙喜剧', desc: '奶奶把毛衣当红灯笼 → 认出小羊 → 上手摸质感 → 拉去拜年（笑点轻松）' },
  romance:   { name: '情绪拉扯', desc: '嘴硬心软拦着换衣 → 撞见偷偷排练惊喜 → 领口一整 → 情感释放（官方预设6）' },
  ritual:    { name: '古装仪式', desc: '强仪式感：拜年礼数立规矩 → 换装行礼 → 讲究入微 → 长辈认可（官方预设5）' },
  comeback:  { name: '打脸逆袭', desc: '旧衣被调侃 → 换装亮相 → 细节服人 → 追问同款（冲突最强）' },
  countdown: { name: '直播救场', desc: '开播前旧衣出状况 → 换装救场 → 镜头怼近也稳 → 弹幕追问（带货感强）' },
  suspense:  { name: '悬疑反转', desc: '日常反常举动引猜忌 → 真相改写伏笔（好奇心驱动）' }
};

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

// 官方场景设定图规范（jimeng-drama: references/assets/cast-scene-prop-prompts.md + templates/cast-scene.photoreal.md）：
// 16:9 横版母版（竖屏片也直接挂它）、3/4 斜角相邻两面墙、纯空镜、三层纵深、1-2 锚点物、单一主光源；固定布局段逐字不改
const SCENE_LAYOUT_FIXED_INDOOR = `【交付形态】单张 16:9 横版完整场景画面，一次成图。画面里是上文描述的这个空间本身：墙体、地面、天花与空气连成一个可走进去的完整空间；空间的结构、材质、陈设、时段光源与画风全部按上文描述呈现。
【满幅边缘】画幅是完整的 16:9 矩形。画面最顶端一行像素是这个空间里确实存在的天花或屋檐，最底端一行像素是这个空间里确实存在的地面或地面铺装，左右最外侧一行像素是墙体或相邻结构的延续；四条边上都是这个空间本身。
【视角与构图】3/4 斜角空间取景：观察方向与主要墙面成约 45 度夹角，同一画面里同时看到相邻的两面墙，两条墙角线斜向延伸。视点略偏一侧并略高于视平线，地面出现汇聚的斜向透视引导线；墙角线落在偏离画幅中线的一侧，左右两半各是不同的内容；中景主体落在画面三分线附近。前景由一件近处结构或器物切入画幅边沿，中景是核心空间与主要陈设，远景是更深处的门洞、窗口或走道；三层各由具体物件占住，远景保留可辨的轮廓与细节。
【锚点物】上文写到的锚点物完整入画、清晰可辨，处在中景可认读的位置，数量、排布、朝向与所在墙面逐项照做。空间里只有上文写到的陈设与器物。
【光与表面】整个空间只由上文写到的一个主光源照亮，所有阴影朝同一个方向倾倒、随距离自然衰减，暗部由墙面与地面的反弹光柔和托起，每一件陈设与地面相接处压着一道紧贴的接触阴影。每一种表面都带着与自身材料相符的微观纹理，最亮处的高光仍保留纹理层次；画面整体是中等反差、低饱和的自然色。
【空间常态】画面主体是空置的空间本身：墙面、地面、陈设与空气处于稳定可持续的日常静态常态，看到的每一样都是这个空间里长期存在的固定陈设。空间里平时会被人握住、坐上或占用的位置此刻都空着，各自只连着自身结构；整幅画面里能看到的只有建筑结构、固定陈设与空气。所有招牌、标牌、屏幕、纸面与包装是空白的平整表面或纯色块，画面无任何文字。`;

const SCENE_LAYOUT_FIXED_OUTDOOR = SCENE_LAYOUT_FIXED_INDOOR
  .replace('同一画面里同时看到相邻的两面墙，两条墙角线斜向延伸', '同一画面里同时看到两组相邻的建筑立面或地形面，远景是街道尽头的建筑轮廓，边线斜向延伸')
  .replace('远景是更深处的门洞、窗口或走道', '远景是街道尽头与天际线')
  .replace('墙体、地面、天花与空气', '建筑立面、地面、天空与空气')
  .replace('最顶端一行像素是这个空间里确实存在的天花或屋檐', '最顶端一行像素是这个空间里确实存在的天空或屋檐')
  .replace('暗部由墙面与地面的反弹光柔和托起', '暗部由地面与立面的反弹光柔和托起');

function sceneSpec(theme, styleKey, sceneDesc) {
  const media = '整张画面是一张真人实拍质感的空镜照片。';
  function sceneObj(key, name, alias, main, desc, outdoor) {
    return {
      key, name, alias,
      prompt: '真人实拍写实照片质感。\n\n' + main + '\n\n' + (outdoor ? SCENE_LAYOUT_FIXED_OUTDOOR : SCENE_LAYOUT_FIXED_INDOOR),
      desc
    };
  }
  if (sceneDesc) {
    return sceneObj('cast/场景.自定义', '自定义场景', '场景',
      `${sceneDesc}。时段与主光源：白天自然生活光，空间内只有这一个主光源。锚点物与固定陈设：按场景描述中自然存在的固定大件为准，数量、朝向与所在位置照描述呈现；空间结构与材质按日常生活合理呈现，陈设处于日常静态常态，画面无人物、不出现任何商品、包装或手写卡片。${media}`,
      `${sceneDesc}（按场景描述生成，纯空镜）`);
  }
  if (isNewYear(theme)) {
    return sceneObj('cast/新年客厅.默认', '新年客厅', '客厅',
      `傍晚时段，主光源为东墙落地窗透入的傍晚暖光，辅以沙发旁一盏暖黄色落地灯。普通住宅客厅约二十平方米：浅木地板哑光清漆，米色布艺沙发靠西墙摆放，原木茶几在沙发前方，桌面空置不放任何物品。锚点物：北墙正中一台浅木色电视柜，柜面居中一台黑色平板电视；东墙落地窗配米白纱帘，窗玻璃内侧各贴一张红色窗花。年代器物：窗台一盆绿萝、茶几旁一份折叠的报纸、墙角一只青瓷花瓶。在用痕迹：沙发坐垫有轻微坐凹，木茶几面留有一圈浅浅的水杯印。空间为日常静态常态，无人物。${media}`,
      '新年客厅（红灯笼窗花、暖黄灯、米色沙发、原木茶几，纯空镜）');
  }
  return sceneObj('cast/温馨客厅.默认', '温馨客厅', '客厅',
    `白天，主光源为东墙落地窗透入的自然生活光。普通住宅客厅约二十平方米：浅木地板哑光清漆，米色布艺沙发靠西墙摆放，原木茶几在沙发前方，桌面空置不放任何物品。锚点物：北墙正中一台浅木色电视柜，柜面居中一台黑色平板电视；东墙落地窗配米白纱帘。年代器物：窗台一盆绿萝、茶几旁一份折叠的报纸、墙角一只青瓷花瓶。在用痕迹：沙发坐垫有轻微坐凹，木茶几面留有一圈浅浅的水杯印。空间为日常静态常态，无人物。${media}`,
    '温馨客厅（暖光、米色沙发、原木茶几，纯空镜）');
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
  } else if (styleKey === 'ritual') {
    // 官方预设5「强仪式感美学」：严苛规矩与考核下的亮相破局，庄重不闹腾
    baseBeats.push({
      title: '开场立压 · 拜年礼数立规矩',
      action: `${festive}客厅，爷爷端坐主位，面前摆着一盏盖碗茶；男孩穿着旧灰卫衣被叫到客厅中央，爷爷放下茶盏开口立规矩，男孩低头看看起球的旧袖口，站得有些局促；一旁椅背上搭着${productName}（只露出红色一角）。`,
      camera: '固定中景，对称构图，庄重年味；末尾轻推男孩低头的旧袖口',
      dialogue: [{ speaker: '爷爷', text: '初一拜年，先正衣冠，再行礼。' }],
      sound: '盖碗轻放声、客厅环境声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 换装行礼',
      action: `男孩换上${productName}回到客厅中央站定，双手抱拳、腰背挺直行拜年礼；镜头正面中景缓慢推近，${hero}挺括合身，${look}清晰饱满，红色与身后灯笼春联相互呼应；爷爷抬眼打量，神色松动。`,
      camera: '正面中景，缓慢推近，平视，对称构图',
      dialogue: [{ speaker: '爷爷', text: '衣冠端正，这才像话。' }],
      sound: '针织物摩擦声、客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 礼数与讲究',
      action: `局部特写：男孩抬手作揖，罗纹袖口利落平整，${look}清晰不变形；爷爷起身近前，捏了捏肩线又抚过胸口提花，目光里透出认可，缓缓点头。`,
      camera: '局部特写（袖口罗纹 → 胸口图案），略微俯拍',
      dialogue: [{ speaker: '爷爷', text: '这身红，年礼够了。' }],
      sound: '轻缓客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 长辈认可',
      action: `爷爷从怀里取出红包双手递上，男孩双手接过、弯腰道谢；家人笑着围拢，镜头缓慢拉远成全家团圆构图，红灯笼暖光落在红衣上，画面定格 0.5 秒。`,
      camera: '中景缓慢拉远成全家构图，平视，定格 0.5 秒',
      dialogue: [{ speaker: '爷爷', text: '去，给全家拜年去吧。' }],
      sound: '家人笑声、远处爆竹声',
      exposure: 'L3',
      useProduct: true
    });
  } else if (styleKey === 'romance') {
    // 官方预设6「情绪拉扯」亲情版：嘴硬心软、被撞破的默默偏爱，攒足后一口气释放
    baseBeats.push({
      title: '开场 · 嘴硬的姐姐',
      action: `${festive}傍晚，客厅只开着一盏暖黄落地灯；男孩抱着叠好的${productName}（只露出红色一角）凑到沙发边，正在整理快递盒的姐姐头也不抬地摆手，男孩抿抿嘴，抱着毛衣慢慢走开，姐姐的余光却跟着他。`,
      camera: '固定中景，前景快递盒轻微遮挡，眼神回避构图；末尾轻推男孩走开的背影',
      dialogue: [{ speaker: '姐姐', text: '去年的还能穿，别折腾了。' }],
      sound: '纸盒摩擦声、挂钟滴答声',
      exposure: 'L1',
      useProduct: true
    });
    baseBeats.push({
      title: '正面高光 · 被撞破的偏爱',
      action: `姐姐出门倒完垃圾推门回屋，撞见男孩已经换上${productName}，正对着窗玻璃上的倒影小声排练；男孩挺括合身，${look}清晰饱满，红色在暖灯下很精神；姐姐停在门口没出声，眼神悄悄软化。`,
      camera: '门口主观视角转入正面中景，缓慢推近，平视',
      dialogue: [{ speaker: '男孩', text: '妈妈进门时，先说新年快乐……' }],
      sound: '开门声、男孩小声排练的话音',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '细节证效 · 领口一整',
      action: `姐姐走近，伸手替男孩抚平领口；手部与面料局部特写：指尖抚过平整细腻的针织纹理与罗纹袖口，${look}清晰不变形；男孩仰头冲她笑，姐姐别过脸，嘴角却压不住。`,
      camera: '局部特写（领口 → 袖口罗纹），略微俯拍',
      dialogue: [{ speaker: '姐姐', text: '……还行，没白买。' }],
      sound: '轻缓客厅环境声',
      exposure: 'L2',
      useProduct: true
    });
    baseBeats.push({
      title: '收束 · 一口气释放',
      action: `门锁轻响，妈妈拎着年货推门进来，男孩冲过去抱住她；姐姐举着手机把这一幕拍下来，嘴角的笑藏不住；镜头缓慢拉远，暖灯下三人笑作一团，画面定格 0.5 秒。`,
      camera: '中景缓慢拉远成客厅全景，平视，定格 0.5 秒',
      dialogue: [{ speaker: '姐姐', text: '这一幕，必须拍下来。' }],
      sound: '开门声、家人笑声、窗外爆竹声',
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

// 官方无头三视图固定布局段（templates/cast-character.photoreal.md，一字不改），角色卡/配角卡/穿商品三视图共用
const ROLE_LAYOUT_SECTIONS = `【角色与版式】上文的角色描述只决定人物的外貌、体型、服装、配饰与随身物；画面版式、视角、景别与姿态以下面各段为准。按角色的年龄与体型呈现自然的身高比例。
【构图与背景】16:9 横构图，三个展示从左到右依次是：放大的头肩肖像、隐形人台手法拍摄的正面着装身体、背面全身。中间展示采用服装摄影的隐形人台手法：衣服保持被身体撑起的立体形状，领口是一个空的开口，透过领口能看到后领内侧的织物，领口上方是与背景相同的连续灰色；头部、颈部、头发、帽子与头饰只属于左右两个展示。画面只有这三个展示，没有侧面视图或其他角度。三个展示共用同一片均匀平滑的中性灰无缝背景与地面，色值与亮度处处一致，间距清楚，没有边框、分割线、文字或标尺。
【左侧特写】正面看向镜头，神态克制自然，双唇自然闭合、目光平视。完整呈现发型、面部、下颌、颈部及两侧肩根与衣领；面部清晰焦内。
【正面与背面】中间的正面身体从空的领口、肩线一直展示到鞋底，袖口伸出自然的双手，裤脚或衣摆下是穿着鞋的双脚；肩线、腰线与鞋底的高度和右侧背面展示一一对应，人物尺寸与背面相同。右侧完全背对镜头，从头顶到鞋底完整入画，保留后脑发型与后颈，清楚呈现服装背面、下装与鞋跟。
【专业站姿与尺度】沉稳舒展的专业演员模卡站姿，双臂自然垂放、手指松弛；正面与背面是同一个站姿，人物尺寸、镜头高度相同，近似正交透视，承重脚的鞋底在同一条地面基线上。
【光照与材质】画面左前上方的大面积柔光塑造面部与衣物，少量正面补光保留暗部深度。皮肤是未经修饰的真实肤质。服装呈现与自身材料相符的织纹与褶皱。三个展示的光向、色温和反差一致，背景亮度均匀，脚下有柔和的接触阴影。`;

function buildPlan(rawInput) {
  const input = normalizeInput(rawInput);
  if (!input.title) input.title = `${input.theme}·${input.productName}短片`;
  const styleKey = pickStyle(input);
  const stylePreset = { name: STORY_STYLES[styleKey].name, key: styleKey, desc: STORY_STYLES[styleKey].desc };
  const scene = sceneSpec(input.theme, styleKey, input.sceneDesc);
  if (input.sceneImage) {
    scene.key = 'cast/场景.参考';
    scene.desc = '以上传的场景参考图为准，保持空间布局、陈设与光线一致';
  }
  const beats = beatsFor(styleKey, input, input.duration);

  const roleKey = input.roleImage ? 'cast/主角.定妆' : 'cast/小男主.默认';
  const roleName = '小男主';
  // 官方无头三视图版式：左头肩肖像（全图唯一一张脸）+ 中隐形人台正面着装 + 右背面全身（references/assets/cast-character-prompts.md）
  const bodyDesc = input.protagonistCustom
    ? `${input.protagonistCustom}（描述未写身高体型时，按其年龄的儿童自然身高比例呈现）`
    : '8-10 岁东亚男童，身高约 130cm 的匀称儿童体型，黑色短发，眉眼清秀、笑容阳光';
  const rolePrompt = `原创童装模特角色形象参考，真人实拍写实照片质感。
主体：${bodyDesc}；穿基础款素色上衣与长裤（避开商品同款颜色与款式，不穿商品同款服装），空手，不拿任何商品或包装，画面无文字、无商品。
${ROLE_LAYOUT_SECTIONS}`;
  const roleVoice = '8-10岁清亮童声，语速自然偏快';

  // 配角：传参考图直绑原图；否则 AI 按官方无头三视图生成（描述留空则完全原创，不参照对标视频演员）
  const extras = (input.characters || []).map((c, i) => {
    const alias = c.name || `配角${i + 1}`;
    const base = `原创童装配角「${alias}」角色形象参考，真人实拍写实照片质感。
主体：${c.desc || '按剧情需要自然生成的原创配角，大众化的亲切长相'}（描述未写身高体型时，按其年龄的自然身高比例呈现）；穿与商品不同色不同款的基础服装，空手，不拿任何商品或包装；这是完全原创的形象，不参照、不模仿任何影视作品角色或真实人物长相。`;
    return {
      idx: i + 1,
      name: alias,
      alias,
      desc: c.desc || '',
      image: c.image || null,
      key: (c.image && c.image.file) ? `cast/配角${i + 1}.参考` : `cast/配角${i + 1}.默认`,
      prompt: base + '\n' + ROLE_LAYOUT_SECTIONS
    };
  });

  const sellPoints = input.sellPoints;
  const productTruth = `${input.productName}（以商品原图为准，严禁改色、改图案、改结构）：${productHero(input)}，${isKnitwear(input) ? '正面' : ''}${productLook(input)}${isKnitwear(input) ? '，罗纹圆领/袖口/下摆' : ''}${sellPoints ? '；卖点：' + sellPoints : ''}。`;

  const storyLine = {
    comeback: `大年初一拜年合影前，男孩穿旧衣被表哥调侃；换上${input.productName}站到 C 位，表哥愣住改口追问链接。`,
    countdown: `新年市集直播开场前，旧毛衣起球被嫌；换上平整的${input.productName}，面料细节经得起镜头特写，弹幕追问。`,
    heal: `暖灯下等妈妈回家，男孩换上${input.productName}给妈妈一个新年惊喜，客厅都暖了起来。`,
    comedy: `奶奶把${input.productName}当成红灯笼要挂起来；男孩换上后奶奶笑翻，拉着他去拜年。`,
    romance: `姐姐嘴硬拦着不让换新衣；撞见男孩换上${input.productName}偷偷排练新年惊喜，姐姐替他整了整领口，笑藏不住。`,
    ritual: `爷爷立下拜年规矩「先正衣冠再行礼」；男孩换上${input.productName}拱手行礼，长辈取出红包连连点头。`,
    suspense: `沙发上的礼袋被动过，妈妈疑惑追问；灯亮后男孩穿着${input.productName}举着贺卡说“想第一个给你拜年”。`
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
    extras,
    beats,
    model: input.model,
    ratio: input.ratio,
    resolution: input.resolution,
    duration: input.duration
  };
  // 还原剧本模式：用对标视频还原出的剧本替换内置四拍（官方「导入剧本 → 拆分镜」路径）
  if (input.scriptText && input.scriptText.length > 40) applyScriptToPlan(plan);
  plan.scriptText = buildScriptText(plan);
  plan.promptPreview = buildSegmentPrompt(plan, { start: 0, end: plan.duration, beats: plan.beats });
  return plan;
}

// 把 RunningHub「剧本还原」Markdown 应用到 plan：梗概→一句话故事、【场景环境】→场景、△镜头行→分镜拍子
function applyScriptToPlan(plan) {
  const parsed = parseScriptMarkdown(plan.input.scriptText, plan.duration, plan);
  if (!parsed.beats.length) return;
  plan.logline = parsed.synopsis || plan.logline;
  // 场景优先级：① 用户上传的场景参考图 ② 用户改过的场景描述 ③ 剧本【场景环境】（对标视频默认场景）
  // 只有场景描述为空、或与剧本场景一致（预填未改）时，才视为「默认参照对标视频」并用剧本完整场景
  if (parsed.scene && !plan.input.sceneImage) {
    const userDesc = String(plan.input.sceneDesc || '').replace(/\s+/g, '');
    const scriptDesc = parsed.scene.replace(/\s+/g, '');
    if (!userDesc || scriptDesc.startsWith(userDesc) || userDesc.startsWith(scriptDesc)) {
      plan.scene.desc = parsed.scene;
    }
  }
  plan.beats = parsed.beats;
  plan.scriptSource = 'runninghub-drama-script';
}

function parseScriptMarkdown(scriptText, duration, plan) {
  const text = String(scriptText || '');
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  // 故事梗概
  const synM = /##\s*故事梗概\s*([\s\S]*?)(?=\n#{1,3}\s|\n##\s|$)/.exec(text);
  const synopsis = clean(synM ? synM[1] : '').slice(0, 160);
  // 场景环境
  const sceneM = /[△]?\s*【场景环境】([^\n]+)/.exec(text);
  const scene = sceneM ? clean(sceneM[1]).slice(0, 160) : '';
  // 镜头行：△ 开头且不是【场景环境】
  const shotLines = text.split('\n')
    .map(l => l.trim())
    .filter(l => l.startsWith('△') && !l.includes('【场景环境】'))
    .map(l => clean(l.replace(/^△\s*/, '')).replace(/^[:：\s]*/, ''))
    .filter(Boolean);
  // 台词提取：镜头行内引号里的话视为台词（硬字幕短剧的还原剧本把台词写在动作里）
  const camRe = /(大特写|特写|近景|中近景|中景|中全景|全景|远景|大远景|俯拍|仰拍|过肩|跟拍|环绕|推镜|拉镜|摇镜|移镜|手持|固定机位|跟随镜头|第一人称)/;
  // 按目标时长裁镜头数：每拍不小于 3 秒（短时长 2 秒起）
  const minSeg = duration >= 12 ? 3 : 2;
  const maxBeats = Math.max(2, Math.floor(duration / minSeg));
  const used = shotLines.length > maxBeats ? shotLines.slice(0, maxBeats) : shotLines;
  const n = used.length || 1;
  const seg = duration / n;
  const round1 = x => Math.round(Number(x) * 10) / 10;
  const beats = used.map((line, i) => {
    const camM = camRe.exec(line);
    // 引号内的台词抽出来作为 dialogue，其余部分仍是动作描述
    const dialogue = [];
    // 说话人启发式：取引号前最近的「X说/X问/X喊」引导，X 是配角称呼就归配角，否则归主角
    const pre = line.search(/[“"]/) >= 0 ? line.slice(0, line.search(/[“"]/)).trim() : '';
    const sm = /([^\s，。：:、“”（）()]{1,6}?)(?:笑着说|轻声说|小声说|大声说|接着说|又说|说道|说|问道|喊道|回答道|回答|答道|问|喊|叫道|道)[：:]?$/.exec(pre);
    const cand = sm ? sm[1].replace(/^(于是|然后|接着|马上|立刻|连忙|赶紧|这时)/, '') : '';
    const speaker = cand && (plan.extras || []).some(ex => ex.alias === cand) ? cand : '主角';
    const action = line.replace(/[“"]([^”"]{2,40})[”"]/g, (m, q) => {
      dialogue.push({ speaker, text: q });
      return '';
    }).replace(/\s{2,}/g, ' ').trim() || line;
    return {
      idx: i + 1,
      title: `镜头 ${i + 1}${camM ? '·' + camM[1] : ''}`,
      action: `${action}${dialogue.length ? '（说话内容见台词）' : ''}`,
      camera: camM ? `${camM[1]}，平视，构图稳定` : '平视固定镜头，构图稳定',
      dialogue,
      sound: dialogue.length ? '人物对白与环境声贴合画面' : '环境声贴合画面，无背景音乐',
      exposure: 'L2',
      useProduct: true,
      start: round1(i * seg),
      end: round1((i + 1) * seg),
      duration: round1(seg),
      key: ''
    };
  });
  return { synopsis, scene, beats };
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

// 该段实际出场的配角：动作/台词文本中出现其称呼才算出场（官方规则：{{别名}} 与 --ref 一一对应）
function segmentCast(plan, seg) {
  const beats = seg.beats || plan.beats;
  const text = beats.map(b => b.action + ' ' + (b.dialogue || []).map(d => `${d.speaker}：${d.text}`).join(' ')).join(' ');
  return (plan.extras || [])
    .filter(ex => ex.alias && ex.alias !== plan.role.alias && text.includes(ex.alias))
    .map(ex => ex.alias);
}

// 片段 prompt：把落在该片段时间段内的分镜合并成高信噪比电影指令
function buildSegmentPrompt(plan, seg) {
  const beats = seg.beats || plan.beats;
  const roleDesc = plan.role.desc;
  const lines = [];
  lines.push(`${plan.ratio === '9:16' ? '9:16竖屏' : plan.ratio === '16:9' ? '16:9横屏' : '1:1方形'}，${seg.end - seg.start}秒，${plan.input.theme}主题，真人童装实拍，写实生活质感、自然生活光，抖音童装宣传短视频风格，轻微手持呼吸感。`);
  lines.push(`固定空间：{{${plan.scene.alias}}}——${plan.scene.desc}。全程不换场景。`);
  lines.push(`主角：{{${plan.role.alias}}}，${roleDesc}；本片身穿{{商品}}（${productHero(plan.input)}，版型合身，双手自然垂放）。`);
  // 本段出场的配角逐一点名（{{别名}} 锚定形象，防换脸；没出场的配角不写、也不绑参考）
  const cast = seg.cast || segmentCast(plan, seg);
  for (const alias of cast) {
    const ex = (plan.extras || []).find(x => x.alias === alias);
    lines.push(`配角：{{${ex.alias}}}，${(ex.desc || '按剧情需要自然出场的原创配角').slice(0, 40)}；出现时保持其形象前后一致。`);
  }
  lines.push(`商品：{{商品}} 为真实商品原图，严禁改变商品原有颜色、图案与结构（${productLook(plan.input)}${isKnitwear(plan.input) ? '，罗纹结构' : ''}）；商品正面亮相时位于画面视觉中心。`);
  // 台词说话人用 {{别名}} 回指（官方：回指一律用 {{名字}}，严禁他/她，防换脸）
  const speakRef = sp => {
    if (!sp) return '';
    if (sp === '主角' || sp === plan.role.alias) return `{{${plan.role.alias}}}`;
    return (plan.extras || []).some(x => x.alias === sp) ? `{{${sp}}}` : sp;
  };
  for (const b of beats) {
    const start = Math.max(0, b.start - seg.start);
    const end = Math.min(seg.end - seg.start, b.end - seg.start);
    lines.push(`${start}-${end}秒｜${b.title}：${b.action}镜头：${b.camera}。`);
    const dlg = (b.dialogue || []).map(d => `${speakRef(d.speaker)}说“${d.text}”`).join('；');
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
    seg.cast = segmentCast(plan, seg);
    seg.prompt = buildSegmentPrompt(plan, seg);
    segments.push(seg);
  }
  return segments;
}

function buildShotsMarkdown(plan, segments) {
  // 官方要求：顶部分段表 + 生成参考注释（{{别名}} 与 --ref 逐字一致），下面每段一个 ## Sxx 小节
  const out = [`# 第 1 集 · 视频分段提示词（${plan.input.title}）`, ''];
  out.push('## 分段表');
  out.push('');
  out.push('| 段 | 时段 | 时长 | 内容概述 |');
  out.push('| --- | --- | --- | --- |');
  for (const seg of segments) {
    const overview = ((seg.beats || [])[0] || {}).action || plan.logline || '';
    out.push(`| ${seg.key.split('/').pop()} | ${seg.start}-${seg.end}秒 | ${seg.duration}秒 | ${String(overview).slice(0, 30)} |`);
  }
  out.push('');
  out.push('## 生成参考注释');
  out.push('');
  const refs = [`{{${plan.role.alias}}}=主角形象（三视图/角色卡/参考图直绑）`, `{{商品}}=product/商品.正面（商品原图直绑，绝不重画）`];
  for (const ex of (plan.extras || [])) {
    refs.push(`{{${ex.alias}}}=${ex.image ? '配角参考图直绑' : '配角形象卡（官方无头三视图）'}`);
  }
  refs.push(`{{${plan.scene.alias}}}=场景空镜母版（16:9，竖屏片也用 16:9 母版）`);
  for (const r of refs) out.push(`- ${r}`);
  out.push('');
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
    const ds = (b.dialogue || []).filter(d => d.text);
    if (!ds.length) continue;
    // 同一拍多条台词按序均分时间段，避免同轴字幕互相叠压
    const span = Math.max(ds.length * 0.6, b.end - b.start - 0.3);
    const each = span / ds.length;
    ds.forEach((d, i) => items.push({ start: Math.round((b.start + i * each) * 10) / 10, end: Math.round((b.start + (i + 1) * each) * 10) / 10, text: d.text }));
  }
  if (!items.length) return '';
  return items.map((it, i) => `${i + 1}\n${srtTime(it.start)} --> ${srtTime(it.end)}\n${it.text}\n`).join('\n');
}

// 「主角穿着商品」的官方无头三视图提示词：商品原图与（可选的）主角图都作参考，
// 人物长相/身材来自描述或主角图，服装就是商品本身，版式沿用官方固定段
function buildThreeViewPrompt(input) {
  const productName = input.productName || '商品';
  const bodyDesc = input.protagonistCustom
    ? `${input.protagonistCustom}（描述未写身高体型时，按其年龄的儿童自然身高比例呈现）`
    : '8-10 岁东亚男童，身高约 130cm 的匀称儿童体型，黑色短发，眉眼清秀、笑容阳光';
  const roleRefLine = input.roleImage && input.roleImage.file
    ? `\n{{主角原图}}是这个角色的外观来源：保留其中人物的长相、发型、体型与身份标记，把服装替换为上文${productName}；画面版式只按下面各段，不沿用参考图的构图、背景和姿势。`
    : '';
  return `原创童装模特角色形象参考（穿着商品版），真人实拍写实照片质感。
主体：${bodyDesc}；人物身穿${productName}，空手，不拿任何商品或包装，画面无文字。
{{商品}}是这件${productName}外观的唯一来源：严格保留其颜色、图案、版型与结构，穿在人物身上呈现自然的穿着褶皱与垂坠，严禁改色、改图案、改结构；不沿用参考图的构图、背景与拍摄角度。${roleRefLine}
${ROLE_LAYOUT_SECTIONS}`;
}

module.exports = {
  VIDEO_MODELS,
  IMAGE_MODEL,
  DURATIONS,
  RATIOS,
  normalizeInput,
  buildPlan,
  buildThreeViewPrompt,
  buildScriptText,
  groupSegments,
  buildSegmentPrompt,
  buildShotsMarkdown,
  buildSrt
};
