export const WORLD = {
  title: '江市',
  subtitle: '开放世界 AI 文字情感游戏',
  startDate: '2026-09-01T09:00:00+08:00',
  galaDay: 30,
  softCapPerNpc: 3,
  dailyLivingCost: 150,
  startMoney: 5000,
  idleSimulationEnabled: true,
  idleSimulationMinMinutes: 360,
  advanceOptions: [
    { id: 'hour', label: '推进 1 小时', minutes: 60 },
    { id: 'day', label: '推进 1 天', minutes: 24 * 60 },
    { id: 'week', label: '推进 1 周', minutes: 7 * 24 * 60 },
    { id: 'month', label: '推进 1 个月', minutes: 30 * 24 * 60 },
  ],
};

export const GIFT_ITEMS = {
  flower: {
    id: 'flower',
    name: '一束白玫瑰',
    cost: 88,
    description: '南栖巷花店包好的白玫瑰，适合送给在意的人。',
    effects: { affinity: 2 },
  },
  book: {
    id: 'book',
    name: '一本旧书',
    cost: 66,
    description: '旧书店里淘到的文学旧书，适合愿意慢下来聊天的人。',
    effects: { trust: 2 },
  },
  coffee: {
    id: 'coffee',
    name: '一杯热咖啡',
    cost: 32,
    description: '南栖巷咖啡馆的外带杯，冬天里很实用。',
    effects: { affinity: 1 },
  },
};

export const LOCATIONS = [
  {
    id: 'nanqi_alley',
    name: '南栖巷',
    area: '老城',
    description:
      '早餐铺、古着店、花店和工作室挤在一条窄巷里。温以宁、姜栀、苏眠、夏晚都与这里有联系，顾听澜的养母也住在这附近。',
    jobs: [
      { id: 'cafe_shift', label: '咖啡店兼职', pay: 120, cooldownDays: 1 },
    ],
    giftItems: ['flower', 'book', 'coffee'],
  },
  {
    id: 'art_museum',
    name: '江城市美术馆',
    area: '老城',
    description:
      '温以宁工作的地方。修复室里常年有旧画、灰尘和松节油的气味；慈善拍卖的拍品也在这里集中修复。',
    jobs: [
      { id: 'restore_assistant', label: '修复助理', pay: 220, cooldownDays: 1 },
    ],
    giftItems: ['book'],
  },
  {
    id: 'hospital',
    name: '江市第一人民医院',
    area: '江北新区',
    description:
      '顾家的医疗产业核心之一。顾听澜在康复科工作，23 年前的旧案也与这里的档案有关。',
    jobs: [
      { id: 'rehab_assistant', label: '康复助理', pay: 160, cooldownDays: 1 },
    ],
    giftItems: ['coffee'],
  },
  {
    id: 'law_firm',
    name: '衡正律师事务所',
    area: '江北新区',
    description:
      '夏晚实习的小律所；谢知远的知衡律所也在同一栋写字楼里。走廊里总有人在谈合同、案子与保密协议。',
    jobs: [
      { id: 'legal_clerk', label: '律所文员', pay: 180, cooldownDays: 1 },
    ],
    giftItems: ['coffee'],
  },
  {
    id: 'jiangda',
    name: '江市大学',
    area: '江北新区',
    description:
      '宋予安读研的学校。图书馆、建筑系教学楼和操场之间，是这座城市少有的、还可以慢下来的地方。',
    jobs: [
      { id: 'library_shift', label: '图书馆兼职', pay: 100, cooldownDays: 1 },
    ],
    giftItems: ['book', 'coffee'],
  },
  {
    id: 'art_center',
    name: '江畔艺术中心',
    area: '江畔',
    description:
      '贺氏拍卖与「江畔慈善夜」的主场地。舞台、预展厅、花艺工作间和后台通道彼此相连，慈善夜前一个月这里最忙。',
    jobs: [
      { id: 'event_assistant', label: '活动执行兼职', pay: 200, cooldownDays: 1 },
    ],
    giftItems: ['flower', 'coffee'],
  },
  {
    id: 'financial_street',
    name: '江北金融街',
    area: '江北新区',
    description:
      '陆氏集团、沈氏写字楼、高档公寓和咖啡馆密集林立。电梯里的人都认识彼此，却都假装不认识。',
    jobs: [
      { id: 'office_temp', label: '写字楼临时工', pay: 150, cooldownDays: 1 },
    ],
    giftItems: ['coffee'],
  },
  {
    id: 'shen_house',
    name: '半山别墅区',
    area: '半山',
    description:
      '沈家老宅和贺家私人艺术馆都在这一片。慈善夜前，沈家的灯常常亮到很晚。',
    jobs: [],
    giftItems: ['flower'],
  },
  {
    id: 'song_hotel',
    name: '宋氏「江畔」酒店',
    area: '江畔',
    description:
      '宋家新贵的地标项目：酒店、宴会厅和江景套房。许多关于南栖巷改造的合同与酒局都发生在这栋楼里。',
    jobs: [
      { id: 'hotel_banquet', label: '酒店宴会帮工', pay: 140, cooldownDays: 1 },
    ],
    giftItems: ['coffee', 'flower'],
  },
  {
    id: 'media_center',
    name: '江市融媒体中心',
    area: '江北新区',
    description:
      '闻笙工作的地方。选题会上每个人都在追热点，只有少数人愿意去追一条旧案的线。',
    jobs: [
      { id: 'writer', label: '专题撰稿', pay: 220, cooldownDays: 1 },
    ],
    giftItems: ['coffee'],
  },
];

export const PLAYER_IDENTITIES = [
  {
    id: 'wensheng',
    name: '闻笙',
    role: '记录者',
    age: 27,
    defaultName: '闻笙',
    startLocation: 'nanqi_alley',
    summary: '江市融媒体中心社会新闻记者，刚从外地回到江市，租住在南栖巷。',
    advantages: ['能进发布会、医院、法院外、活动现场', '能挖真相'],
    weaknesses: ['写出去会毁掉人', '有过一次“报道伤人”的旧事'],
    hook: '与姜栀是旧识/老同学；因为报道慈善夜和顾家的寻亲线索进入故事。',
    initialBonus: {
      jiang_zhi: { affinity: 10, trust: 5 },
    },
  },
  {
    id: 'baiyu',
    name: '白屿',
    role: '场内人',
    age: 28,
    defaultName: '白屿',
    startLocation: 'art_center',
    summary: '映川文化项目总监，负责四大家族的大型活动；母亲在沈家做了十二年管家。',
    advantages: ['消息灵通', '能接近豪门内部、能调动活动资源'],
    weaknesses: ['保密协议', '人情债', '很多事“知道但不能说”'],
    hook: '从小进过沈家后厨，认识沈砚，却被提醒“别越界”。',
    initialBonus: {
      wen_yining: { affinity: 3 },
      shen_yan: { affinity: 2 },
    },
  },
  {
    id: 'custom',
    name: '自定义',
    role: '自由身份',
    age: 26,
    defaultName: '林澈',
    startLocation: 'nanqi_alley',
    summary: '由玩家定义职业与来历的新江市人；通过开局问卷与这座城市建立一小段关系。',
    advantages: ['自由定义职业与资源', '可与一位女主建立初始关系'],
    weaknesses: ['没有固定人脉', '需要自己建立信任'],
    hook: '可以自由选择与某位女主的关系，但不能覆盖核心设定。',
    initialBonus: {},
  },
];

export const DEFAULT_MODEL_SLOTS = {
  wen_yining: 'deepseek',
  gu_tinglan: 'claude',
  jiang_zhi: 'gemini',
  su_mian: 'claude',
  xia_wan: 'deepseek',
  story: 'deepseek',
  cheap: 'deepseek',
};

export const PROVIDER_DEFAULTS = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    kind: 'openai',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-2.5-flash',
    kind: 'gemini',
  },
  claude: {
    id: 'claude',
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
    kind: 'anthropic',
  },
  custom: {
    id: 'custom',
    label: 'OpenAI-compatible',
    baseUrl: '',
    model: '',
    kind: 'openai',
  },
};

// bge-m3 向量检索默认配置：云端优先，本地运行可切换；失败由检索层回退关键词。
export const DEFAULT_EMBEDDING_SETTINGS = {
  enabled: true,
  mode: 'cloud',
  cloud: {
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'BAAI/bge-m3',
    apiKey: '',
  },
  local: {
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'bge-m3',
    apiKey: '',
  },
  timeoutMs: 20000,
  batchSize: 16,
  minScore: 0.1,
};

export const WEATHER_TYPES = [
  { id: 'sunny', name: '晴', description: '江面上有薄薄的反光，适合在外面走走。' },
  { id: 'cloudy', name: '多云', description: '云层压着江面，风里有一点潮气。' },
  { id: 'overcast', name: '阴', description: '天色发灰，老城区的路灯会比平时早亮。' },
  { id: 'rain', name: '小雨', description: '细雨落在南栖巷的石板上，路人不约而同加快了脚步。' },
  { id: 'wind', name: '起风', description: '江风穿过高楼，把树叶和广告牌吹得很响。' },
];

export const FESTIVALS = [
  { day: 9, name: '教师节' },
  { day: 24, name: '中秋节' },
  { day: 30, name: '国庆节' },
];

// 礼物契合度：喜欢的礼物额外增加好感，不喜欢的礼物会增加紧张。
export const NPC_GIFT_TASTES = {
  wen_yining: { likes: ['book', 'flower'] },
  gu_tinglan: { likes: ['coffee', 'flower'] },
  jiang_zhi: { likes: ['coffee', 'flower'] },
  su_mian: { likes: ['flower'] },
  xia_wan: { likes: ['book', 'coffee'] },
  shen_yan: { likes: ['coffee'] },
  xu_ci: { likes: ['flower', 'book'] },
  xie_zhiyuan: { likes: ['coffee'] },
  gu_nian: { likes: ['flower', 'book'] },
  zhou_lan: { likes: ['coffee'] },
  song_yu_an: { likes: ['coffee'] },
  song_mingyuan: { likes: ['book'] },
  su_apo: { likes: ['flower'] },
  he_xingye: { likes: ['book'] },
  lu_tingshen: { likes: ['coffee'] },
  xia_chen: { likes: ['book'] },
  chen_guifang: { likes: ['flower'] },
};
