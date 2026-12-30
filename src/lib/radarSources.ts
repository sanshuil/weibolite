// 关注列表定律信号源矩阵（111 位博主，移植自 valid-studio/weibo-follow-law v1.6.4 radar_engine.js）
// 9 大领域 × T1/T2/T3 三档灯色；weight 为经验权重，tier 决定计分与封顶策略

export type RadarTier = "T1" | "T2" | "T3";

export interface RadarSource {
  id: string;
  name: string;
  uid: string;
  category: string;
  tier: RadarTier;
  weight: number;
  aliases: string[];
  aliasUids: string[];
  note?: string;
}

export const RADAR_CATEGORY_META: Record<
  string,
  { id?: string; label: string; shortLabel: string; color: string }
> ={"hard_politics":{"id":"hard_politics","label":"国内时政与舆论","shortLabel":"国内时政","color":"#dc2626"},"geopolitics":{"id":"geopolitics","label":"国际地缘与外交","shortLabel":"地缘外交","color":"#d97706"},"military":{"id":"military","label":"军事防务与航天","shortLabel":"军武航天","color":"#4d7c0f"},"macro_tech_econ":{"id":"macro_tech_econ","label":"宏观财经与产业","shortLabel":"财经产业","color":"#2563eb"},"law_civic":{"id":"law_civic","label":"法治政经与调查","shortLabel":"法治调查","color":"#0891b2"},"history_culture":{"id":"history_culture","label":"历史文史与影视","shortLabel":"文史影视","color":"#78716c"},"overseas_life":{"id":"overseas_life","label":"海外观察与人文","shortLabel":"海外观察","color":"#7c3aed"},"social_commentary":{"id":"social_commentary","label":"社会热点与民生","shortLabel":"社会热点","color":"#db2777"},"acg_game":{"id":"acg_game","label":"游戏电竞与二次元","shortLabel":"游戏ACG","color":"#4f46e5"}};

export const RADAR_TIER_META: Record<RadarTier, { signalColor: string; badgeLabel: string; desc: string }> = {
  T1: { signalColor: "red", badgeLabel: "红灯核心", desc: "纯路人命中极低的核心强锚点源头，全额计分且免疫关注数稀释" },
  T2: { signalColor: "yellow", badgeLabel: "黄灯中坚", desc: "高区分度老牌大V与垂直中坚源头，采用温和对数饱和与轻度关注数阻尼" },
  T3: { signalColor: "gray", badgeLabel: "灰灯伴生", desc: "破圈泛媒体/高粉跨界/停更老牌源（含司马南、观察者网、玉渊谭天、食贫道、金灿荣教授等），按真实 LLR 赋低权并强封顶，单凭灰灯永不触发预警" },
};

export const RADAR_BASELINE_EXCLUSIONS: string[] = ["t0mbkeeper","tombkeeper","中国新闻周刊","中国新闻网","中国警方在线","人民日报","人民网","央视新闻","头条文章","宝玉xp","开心鸭","微博会员小秘书","微博客服","微博智搜","微博社交会员","微博红包","新华社","新浪新闻","新浪热点","来去之间","梁斌penny","楚团长聊聊天","阑夕","高飞"];

export const RADAR_SOURCES: RadarSource[] = [
  { id: "pol_shuyu", name: "树语treetalk", uid: "7942871901", category: "overseas_life", tier: "T1", weight: 1.12, aliases: [], aliasUids: [], note: "前NHK中国籍员工，日本社会文化深度批判" },
  { id: "pol_2049world", name: "2049年的世界", uid: "1158166641", category: "hard_politics", tier: "T1", weight: 1.07, aliases: [], aliasUids: [], note: "国内政治与反公知体制评论" },
  { id: "pol_daiyuxiao", name: "戴雨潇Dai", uid: "1686096655", category: "hard_politics", tier: "T1", weight: 1.1, aliases: [], aliasUids: [], note: "在野御史、涉台与国内时政评论（关联小号 左右逢源戴南山）" },
  { id: "pol_creamy", name: "Creamy蕉", uid: "7690478167", category: "hard_politics", tier: "T1", weight: 0.99, aliases: [], aliasUids: [], note: "时事舆论博主，“殖人”词源作者" },
  { id: "pol_zhiyaojun", name: "止谣君", uid: "1837234894", category: "hard_politics", tier: "T1", weight: 1.05, aliases: [], aliasUids: [], note: "反启蒙舆论辟谣与政法对比评论" },
  { id: "pol_leige", name: "正直的磊哥", uid: "1771474495", category: "hard_politics", tier: "T1", weight: 1.1, aliases: [], aliasUids: [], note: "强立场时政评论与舆论反击" },
  { id: "pol_shuita", name: "水獭一般编-阿怡", uid: "6285204404", category: "hard_politics", tier: "T1", weight: 1.06, aliases: [], aliasUids: [], note: "观察者网编辑，政治文化与军武装备" },
  { id: "pol_fanyongpeng", name: "范勇鹏-", uid: "7508191062", category: "geopolitics", tier: "T2", weight: 0.78, aliases: [], aliasUids: [], note: "复旦大学教授，中美制度与国际政治比较" },
  { id: "pol_faguopiao", name: "法国漂", uid: "2323101850", category: "overseas_life", tier: "T1", weight: 1.03, aliases: [], aliasUids: [], note: "法国生活收入译制与欧美社会观察" },
  { id: "pol_huaitudou", name: "一个坏土豆", uid: "7384186077", category: "hard_politics", tier: "T1", weight: 1.04, aliases: [], aliasUids: [], note: "国内时政舆论主力长文博主" },
  { id: "pol_gaozhikai", name: "高志凯频道", uid: "7795630224", category: "geopolitics", tier: "T2", weight: 0.72, aliases: [], aliasUids: [], note: "国际问题学者，大国博弈与全球治理" },
  { id: "pol_wuxin", name: "无心简影", uid: "5564927603", category: "hard_politics", tier: "T1", weight: 1.04, aliases: [], aliasUids: [], note: "时事视频与涉外舆论反击" },
  { id: "pol_pingyuan", name: "平原公子赵胜", uid: "1564834725", category: "hard_politics", tier: "T1", weight: 1.15, aliases: [], aliasUids: [], note: "国内时政与热点话题评论大V" },
  { id: "pol_xiangligang", name: "飞象网项立刚", uid: "1481944214", category: "macro_tech_econ", tier: "T2", weight: 0.89, aliases: [], aliasUids: [], note: "通信产业、华为硬件与AI算力基建" },
  { id: "pol_nanya", name: "南亚研究通讯", uid: "5528109788", category: "geopolitics", tier: "T1", weight: 1.04, aliases: [], aliasUids: [], note: "南亚与印度地缘政经专业观察" },
  { id: "pol_xiping", name: "西平郡御史", uid: "1863031164", category: "history_culture", tier: "T1", weight: 1.03, aliases: [], aliasUids: [], note: "历史科普博主（另一半历史超话主持）" },
  { id: "pol_jinxue", name: "金靴RedBoy", uid: "7255302319", category: "hard_politics", tier: "T2", weight: 0.71, aliases: [], aliasUids: [], note: "强立场长篇政论与历史/体育时评" },
  { id: "pol_zhaozheng", name: "赵铮-同志", uid: "5365769881", category: "hard_politics", tier: "T1", weight: 0.99, aliases: [], aliasUids: [], note: "左翼政治博主、理论键政手" },
  { id: "pol_boston", name: "波士顿圆脸", uid: "3903189121", category: "geopolitics", tier: "T2", weight: 0.71, aliases: [], aliasUids: [], note: "美洲政治与国际时政访谈视频博主" },
  { id: "pol_chaitai", name: "拆台CT", uid: "6059492811", category: "law_civic", tier: "T2", weight: 0.8, aliases: [], aliasUids: [], note: "司法热案（王双欢案等）与公共舆情事件拆解" },
  { id: "pol_lijianqiu", name: "李建秋的世界", uid: "1687813073", category: "geopolitics", tier: "T2", weight: 0.94, aliases: ["李建秋的窝窝"], aliasUids: ["7991337010"], note: "欧洲与西方地缘政经观察（含小号 李建秋的窝窝）" },
  { id: "pol_baorong", name: "包容万物恒河水", uid: "1671109627", category: "geopolitics", tier: "T2", weight: 0.86, aliases: [], aliasUids: [], note: "开源情报搬运与国际地缘政经分析" },
  { id: "pol_xudezhi", name: "徐德智不在UN", uid: "1830834613", category: "geopolitics", tier: "T2", weight: 0.8, aliases: [], aliasUids: [], note: "驻联合国记者，多边外交与国际新闻" },
  { id: "pol_diba", name: "帝吧官微", uid: "7010131150", category: "hard_politics", tier: "T2", weight: 0.67, aliases: [], aliasUids: [], note: "爱国舆论阵地与涉台涉日反击大号" },
  { id: "pol_huanxiangkuang", name: "幻想狂劉先生", uid: "2155926845", category: "history_culture", tier: "T2", weight: 0.79, aliases: [], aliasUids: [], note: "历史博主，历史小说《兵者不祥》《甲申前夜》作者" },
  { id: "pol_lukewen", name: "卢克文", uid: "1875293522", category: "geopolitics", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "国际地缘与区域政经长文（灰灯泛破圈大V）" },
  { id: "pol_zhangbeihai", name: "胜利主义章北海", uid: "2281157913", category: "social_commentary", tier: "T2", weight: 0.83, aliases: [], aliasUids: [], note: "乒乓体育饭圈、数码物价与民生短评" },
  { id: "pol_ziwuxiashi", name: "子午侠士", uid: "5067914848", category: "hard_politics", tier: "T1", weight: 0.98, aliases: [], aliasUids: [], note: "国内时政评论与社会热点舆论辨析" },
  { id: "pol_jincanrong", name: "金灿荣教授", uid: "7264589101", category: "geopolitics", tier: "T3", weight: 0.32, aliases: [], aliasUids: [], note: "著名国际问题专家（灰灯泛破圈大V）" },
  { id: "pol_shenyi", name: "沈逸", uid: "1157864602", category: "geopolitics", tier: "T2", weight: 0.74, aliases: [], aliasUids: [], note: "复旦国政系教授，大国关系与网络空间治理" },
  { id: "pol_nanguiguyi", name: "南归孤夷", uid: "7782884695", category: "geopolitics", tier: "T2", weight: 0.81, aliases: [], aliasUids: [], note: "涉台与海外国际资讯评论" },
  { id: "pol_xuji", name: "徐记观察", uid: "1895859130", category: "hard_politics", tier: "T2", weight: 0.76, aliases: [], aliasUids: [], note: "建政舆论观察兼评足坛与影视行业" },
  { id: "pol_yuyuan", name: "玉渊谭天", uid: "7040797671", category: "geopolitics", tier: "T3", weight: 0.32, aliases: [], aliasUids: [], note: "资深政经外交与经贸博弈解读（灰灯泛媒体）" },
  { id: "pol_tuzhuxi", name: "兔主席", uid: "1221171697", category: "macro_tech_econ", tier: "T3", weight: 0.34, aliases: [], aliasUids: [], note: "投行视角宏观政经、救市政策与中美半导体博弈" },
  { id: "pol_taiwanshashi", name: "台湾傻事", uid: "5721376081", category: "hard_politics", tier: "T3", weight: 0.32, aliases: [], aliasUids: [], note: "台湾政治新闻与岛内舆论搬运" },
  { id: "pol_wangxiao", name: "王骁Albert", uid: "5649624264", category: "geopolitics", tier: "T3", weight: 0.35, aliases: [], aliasUids: [], note: "国际地缘与历史政经长视频主讲" },
  { id: "pol_shipindao", name: "食贫道", uid: "6420726021", category: "overseas_life", tier: "T3", weight: 0.33, aliases: [], aliasUids: [], note: "全球人文美食纪录片VLOG（灰灯泛破圈博主）" },
  { id: "pol_guyan", name: "孤烟暮蝉", uid: "2150758415", category: "hard_politics", tier: "T3", weight: 0.34, aliases: [], aliasUids: [], note: "老牌国内爱国时政大V" },
  { id: "pol_simanan", name: "司马南", uid: "1263406744", category: "hard_politics", tier: "T3", weight: 0.26, aliases: [], aliasUids: [], note: "老牌国内时政舆论大V" },
  { id: "pol_guancha", name: "观察者网", uid: "1887344341", category: "geopolitics", tier: "T3", weight: 0.33, aliases: ["观察者网出行中心"], aliasUids: ["6060307497"], note: "综合政经与时事官媒（含关联号 观察者网出行中心，灰灯泛媒体）" },
  { id: "pol_sputnik", name: "俄罗斯卫星通讯社", uid: "2181597154", category: "geopolitics", tier: "T3", weight: 0.37, aliases: [], aliasUids: [], note: "俄方国际新闻专线官媒（灰灯泛媒体）" },
  { id: "pol_diguaxiong", name: "地瓜熊老六", uid: "3939426052", category: "hard_politics", tier: "T3", weight: 0.34, aliases: [], aliasUids: [], note: "时政漫画家与舆论吐槽大V" },
  { id: "pol_simapingbang", name: "司马平邦", uid: "1400887105", category: "hard_politics", tier: "T3", weight: 0.35, aliases: [], aliasUids: [], note: "老牌时政评论人兼影视评论" },
  { id: "soc_caozijian", name: "曹子建同学2000", uid: "2290414064", category: "social_commentary", tier: "T1", weight: 1.08, aliases: [], aliasUids: [], note: "生活段子、方言文化与日常医疗杂谈" },
  { id: "soc_ximen", name: "西门大妈", uid: "6154203482", category: "social_commentary", tier: "T2", weight: 0.96, aliases: ["西门大妈没走丢","西城大娘"], aliasUids: ["7755237035","3626282805"], note: "情感生活随笔与社会民生吐槽（含小号 西门大妈没走丢 / 西城大娘）" },
  { id: "soc_tutou", name: "兔头学姐张铁根", uid: "6994770449", category: "social_commentary", tier: "T1", weight: 0.97, aliases: [], aliasUids: [], note: "社会议题、影视消费与两性争论吐槽" },
  { id: "soc_chenlan", name: "作家陈岚", uid: "1463707815", category: "social_commentary", tier: "T1", weight: 1.01, aliases: [], aliasUids: [], note: "两性婚姻伦理与社会热点评论" },
  { id: "soc_naiba", name: "奶霸知道", uid: "1004853823", category: "social_commentary", tier: "T3", weight: 0.38, aliases: ["是奶霸"], aliasUids: ["5646157925"], note: "社会热点吃瓜、反NGO与日常杂谈（含小号 是奶霸）" },
  { id: "soc_lushihan", name: "卢诗翰", uid: "3276099007", category: "macro_tech_econ", tier: "T3", weight: 0.35, aliases: [], aliasUids: [], note: "互联网AI产品、具身机器人与微短剧商业观察" },
  { id: "soc_xionglvshi", name: "专业戳轮胎熊律师", uid: "1471143571", category: "law_civic", tier: "T2", weight: 0.77, aliases: [], aliasUids: [], note: "执业律师兼独立游戏开发；刑民热案评析" },
  { id: "soc_sven_shi", name: "sven_shi", uid: "2382064902", category: "macro_tech_econ", tier: "T2", weight: 0.83, aliases: [], aliasUids: [], note: "房地产乘数效应、学区教育与城市经济分析" },
  { id: "soc_daobili", name: "皇城根下刀笔吏", uid: "2032759640", category: "law_civic", tier: "T2", weight: 0.76, aliases: [], aliasUids: [], note: "法律博主，司法实务与婚姻法律分析" },
  { id: "soc_wanghailin", name: "汪海林", uid: "1497714867", category: "history_culture", tier: "T2", weight: 0.75, aliases: [], aliasUids: [], note: "著名编剧，影视创作批评与行业热评" },
  { id: "soc_kailei", name: "凯雷", uid: "1496883514", category: "law_civic", tier: "T3", weight: 0.34, aliases: [], aliasUids: [], note: "资深媒体人，港闻与公共事件追踪" },
  { id: "soc_liji", name: "理记", uid: "1907166177", category: "law_civic", tier: "T3", weight: 0.32, aliases: [], aliasUids: [], note: "硬核时评调查与热点案件追踪" },
  { id: "soc_situka98", name: "斯图卡98", uid: "3279710155", category: "social_commentary", tier: "T1", weight: 1.05, aliases: [], aliasUids: [], note: "社会民生奇闻与生活热瓜聚合大号" },
  { id: "tacg_theresa", name: "泰蕾莎泰斯塔羅莎", uid: "2621045097", category: "acg_game", tier: "T1", weight: 1, aliases: [], aliasUids: [], note: "动漫博主，ACG与网络舆论吐槽" },
  { id: "tacg_yili", name: "伊利达雷之怒", uid: "3089487123", category: "acg_game", tier: "T1", weight: 1.04, aliases: ["见谏"], aliasUids: ["6872497783"], note: "魔兽世界公会会长与游戏杂谈（含关联小号 见谏）" },
  { id: "tacg_minv", name: "谜之免女郎X", uid: "3689493785", category: "acg_game", tier: "T1", weight: 1.02, aliases: [], aliasUids: [], note: "动漫博主、OC超话主持与ACG二创" },
  { id: "tacg_lishenle", name: "里神楽", uid: "1842706721", category: "acg_game", tier: "T3", weight: 0.33, aliases: ["里神楽喵"], aliasUids: ["7971101702"], note: "动漫博主与ACG日常（含小号 里神楽喵）" },
  { id: "mil_muxing", name: "牧星观海天", uid: "1638620395", category: "military", tier: "T1", weight: 1.11, aliases: ["牧星观天海"], aliasUids: ["6080390942"], note: "美国航母与西太军力开源情报（含关联号 牧星观天海）" },
  { id: "mil_wanghu", name: "王虎的舰桥", uid: "6545577536", category: "military", tier: "T1", weight: 1.1, aliases: [], aliasUids: [], note: "海空军装备与防务段子锐评" },
  { id: "mil_zhangzhidong", name: "洋务先驱张之洞", uid: "1914919243", category: "military", tier: "T2", weight: 0.74, aliases: [], aliasUids: [], note: "中国航展与人民空军军机实拍" },
  { id: "mil_huanya", name: "寰亚SYHP", uid: "5393135816", category: "geopolitics", tier: "T3", weight: 0.33, aliases: [], aliasUids: [], note: "美俄欧中东国际政治快讯" },
  { id: "mil_nanhai", name: "南海的浪涛", uid: "1142487595", category: "military", tier: "T1", weight: 1.09, aliases: [], aliasUids: [], note: "南海态势感知专家与军工科普" },
  { id: "mil_shamu", name: "沙姆雄狮_EL", uid: "7399894004", category: "military", tier: "T1", weight: 1, aliases: [], aliasUids: [], note: "中东、北非、东欧军事冲突开源情报" },
  { id: "mil_feiyang", name: "飞扬军事铁背心", uid: "2139949234", category: "military", tier: "T2", weight: 0.85, aliases: ["飞扬军事"], aliasUids: ["1759354161"], note: "老牌军事论坛代表账号（含原名 飞扬军事）" },
  { id: "mil_zhanjia", name: "战甲装研菌", uid: "5035763146", category: "military", tier: "T2", weight: 0.7, aliases: [], aliasUids: [], note: "军品战术装备与警务实战科普" },
  { id: "ovs_wanshiwu", name: "纯洁的万事屋", uid: "3359389864", category: "social_commentary", tier: "T1", weight: 1.04, aliases: [], aliasUids: [], note: "消费维权、家电团购与社会吐槽" },
  { id: "ovs_jokie", name: "Jokielicious", uid: "1930723113", category: "overseas_life", tier: "T1", weight: 1.12, aliases: [], aliasUids: [], note: "跨文化翻译科普与海外社会观察" },
  { id: "ovs_hailanzhu", name: "海兰珠阿婶", uid: "8013891733", category: "overseas_life", tier: "T1", weight: 1.13, aliases: [], aliasUids: [], note: "推特海外华人与日美舆情观察吐槽" },
  { id: "ovs_yujiaolong", name: "盖世英雄玉椒龙", uid: "5230132970", category: "overseas_life", tier: "T1", weight: 1.03, aliases: [], aliasUids: [], note: "欧美社会文化吐槽与海外新鲜事" },
  { id: "ovs_laoa", name: "斯奎奇大王牢A", uid: "9133646850", category: "overseas_life", tier: "T2", weight: 0.83, aliases: [], aliasUids: [], note: "北美新教伦理与美国社会生态长视频" },
  { id: "ovs_feizhouqiuzhang", name: "某非洲酋长2", uid: "7881210242", category: "overseas_life", tier: "T3", weight: 0.35, aliases: [], aliasUids: [], note: "日本社会物价与网右话术剖析" },
  { id: "ovs_xiaobaitu", name: "你的充气小白兔", uid: "1676492475", category: "overseas_life", tier: "T1", weight: 1.05, aliases: [], aliasUids: [], note: "北美社会医疗与高华生态观察" },
  { id: "ovs_huangbin", name: "黄斌", uid: "1604224063", category: "overseas_life", tier: "T2", weight: 0.82, aliases: [], aliasUids: [], note: "海外国际教育与非洲生活观察" },
  { id: "ovs_paingod", name: "paingod", uid: "1433680664", category: "overseas_life", tier: "T2", weight: 0.82, aliases: [], aliasUids: [], note: "海外新鲜事视频搬运与航展实拍" },
  { id: "pol_jiangyuxingzhou", name: "江宇行舟", uid: "5971014716", category: "hard_politics", tier: "T1", weight: 1.09, aliases: [], aliasUids: [], note: "中外政经与历史文化时评" },
  { id: "eco_haoqian", name: "郝倩在欧洲", uid: "1660925262", category: "macro_tech_econ", tier: "T1", weight: 1.07, aliases: [], aliasUids: [], note: "新浪财经M+Lady，欧洲财经与商业观察" },
  { id: "soc_xieneng", name: "邪能之槌", uid: "6284371042", category: "social_commentary", tier: "T1", weight: 1.06, aliases: [], aliasUids: [], note: "两性议题与劳动社会热案吐槽" },
  { id: "soc_jienigui", name: "杰尼龟说", uid: "7844581127", category: "social_commentary", tier: "T1", weight: 1.05, aliases: [], aliasUids: [], note: "婚恋民生与社会热榜问答搬运" },
  { id: "soc_zhtttyzh", name: "zhtttyzh", uid: "7766315775", category: "social_commentary", tier: "T1", weight: 1.04, aliases: [], aliasUids: [], note: "家庭日常、婚恋热点与AI社会吐槽" },
  { id: "mil_woniukeji", name: "蜗牛柯基", uid: "1015206261", category: "military", tier: "T1", weight: 1.03, aliases: [], aliasUids: [], note: "美伊俄乌战区军力部署图解开源情报" },
  { id: "eco_jiaoqiu", name: "持续低熵喜欢胶球", uid: "7823553961", category: "macro_tech_econ", tier: "T1", weight: 1.02, aliases: [], aliasUids: [], note: "AI数学推理、算力电力经济与地缘推演" },
  { id: "his_fangwu", name: "防务的避风港", uid: "2003059572", category: "history_culture", tier: "T1", weight: 1.02, aliases: [], aliasUids: [], note: "历史博主，南北朝/明宋史剧吐槽与文化杂谈" },
  { id: "mil_menghujing", name: "萌虎鲸", uid: "7304230503", category: "military", tier: "T1", weight: 1.02, aliases: [], aliasUids: [], note: "航空、航天与核武器科普博主" },
  { id: "eco_chengyichong", name: "成一虫", uid: "1400921537", category: "macro_tech_econ", tier: "T1", weight: 1.02, aliases: [], aliasUids: [], note: "财政预算背景，价值投资与铜业芯片宏观分析" },
  { id: "mil_mengyin", name: "萌音新视界", uid: "5374609030", category: "military", tier: "T1", weight: 1.01, aliases: [], aliasUids: [], note: "解放军与俄军军武阅兵防务视频" },
  { id: "his_xixihelaozhuo", name: "西西河老拙", uid: "1615141935", category: "history_culture", tier: "T1", weight: 1, aliases: [], aliasUids: [], note: "党史军史《回望人民军队百年历程》长篇连载" },
  { id: "pol_dainanshan", name: "左右逢源戴南山", uid: "6266820603", category: "hard_politics", tier: "T1", weight: 0.99, aliases: [], aliasUids: [], note: "戴雨潇小号，国内时政与社会热点评论" },
  { id: "eco_tianxingliangduan", name: "天行两端", uid: "7785029799", category: "macro_tech_econ", tier: "T1", weight: 1, aliases: [], aliasUids: [], note: "宏观PMI、外贸钢材、AI算力与新能源产业分析" },
  { id: "pol_xixisifu", name: "西西厮福", uid: "7229616073", category: "hard_politics", tier: "T1", weight: 0.96, aliases: [], aliasUids: [], note: "舆论战场对线与社会性别议题吐槽" },
  { id: "soc_dapiaoliang", name: "大漂亮傻事", uid: "7375654205", category: "social_commentary", tier: "T1", weight: 0.96, aliases: [], aliasUids: [], note: "社会热点吃瓜与文娱民生短评" },
  { id: "geo_wangmengyuan", name: "王孟源dudu", uid: "7004651876", category: "geopolitics", tier: "T2", weight: 0.76, aliases: [], aliasUids: [], note: "国际战略、外交博弈与俄乌/金融史观长文" },
  { id: "geo_lingshi", name: "领事闲谈", uid: "1444313404", category: "geopolitics", tier: "T2", weight: 0.74, aliases: [], aliasUids: [], note: "前驻外外事人员，中美关系与外媒译评" },
  { id: "soc_waxili", name: "二逼瓦西里", uid: "2742786365", category: "social_commentary", tier: "T2", weight: 0.76, aliases: [], aliasUids: [], note: "中年生活随笔、饮食健康与日常吐槽" },
  { id: "eco_hanfulai", name: "大英良心汉弗莱", uid: "5205312904", category: "macro_tech_econ", tier: "T2", weight: 0.76, aliases: [], aliasUids: [], note: "地方财政循环、AI就业替代与国产产业观察" },
  { id: "ovs_joken", name: "Joken是个runner", uid: "5371314996", category: "overseas_life", tier: "T2", weight: 0.82, aliases: [], aliasUids: [], note: "NYT/经济学人/卫报外刊编译与书评" },
  { id: "soc_chiming", name: "驰名双标菌", uid: "6190405002", category: "social_commentary", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "两性婚姻热点与家庭伦理吐槽" },
  { id: "ovs_huanya", name: "寰亚看世界", uid: "6571526548", category: "overseas_life", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "海外新鲜事综合资讯搬运" },
  { id: "mil_shenhailieren", name: "深海猎人Enterprise-CVN80", uid: "7945835335", category: "military", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "军武防务资讯与战机追踪" },
  { id: "his_wuweiliye", name: "无为李爷", uid: "3812400789", category: "history_culture", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "党史军史历史博主" },
  { id: "law_wangjiangyu", name: "王江雨Law", uid: "1068248497", category: "law_civic", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "香港城大法学院教授，国际法与AI治理法律" },
  { id: "his_yipinghaian", name: "一玶海岸", uid: "2464323931", category: "history_culture", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "历史博主，新加坡建国史、历史与文化评论" },
  { id: "eco_qianhr", name: "前HR随笔", uid: "6178081953", category: "macro_tech_econ", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "新能源汽车出海、芯片AI与宏观经济观察" },
  { id: "geo_housha", name: "后沙月光本尊", uid: "2624755655", category: "geopolitics", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "国际政治史料与美俄印外媒评论" },
  { id: "geo_chenping", name: "眉山论剑陈平", uid: "6616523296", category: "geopolitics", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "国际地缘与大国战略格局评论" },
  { id: "soc_yushizaiye", name: "御史在野", uid: "2264713730", category: "social_commentary", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "汽车消费、社会热梗与民生吐槽" },
  { id: "mil_china_hangtian", name: "China航天", uid: "5616492130", category: "military", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "载人航天与火箭发射航天博主" },
  { id: "his_yishiweijian", name: "以史为鉴V", uid: "5410945006", category: "history_culture", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "影响力历史大V，《北京的中轴线》文史作者" },
  { id: "soc_leisilin", name: "雷斯林Raist", uid: "2216334181", category: "social_commentary", tier: "T3", weight: 0.38, aliases: [], aliasUids: [], note: "生活美食、体育旅行与社会文化随笔" },
];
