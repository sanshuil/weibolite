// 关注列表定律打分引擎（移植自 valid-studio/weibo-follow-law v1.6.4 radar_engine.js）
//
// 输入：被查用户可见关注列表里命中的信号源（RADAR_SOURCES，111 位博主）
// 输出：红/黄/灰三层得分 → 综合 score → warn/high 等级
//
// 核心公式（与扩展逐行对齐）：
// - 同领域内多个命中按权重排序递减计分（T1: 1.0/1.0/0.85/0.7…）
// - 黄灯 log 饱和：2.8·ln(1+x/2.8)；灰灯 0.8·ln(1+x/0.8)
// - 高关注数阻尼：logRatio = max(0, ln(max(friends,150)/350))，
//   黄灯 ÷(1+0.1·logRatio)，灰灯 ÷(1+0.35·logRatio)
// - Specificity Gate：纯灰灯或浅黄灯（无红灯锚点）不得超过 warn 阈值-0.2
// - 共同关注免计分：观众本人也关注的信号源不计分

import {
  RADAR_SOURCES,
  RADAR_BASELINE_EXCLUSIONS,
  RADAR_CATEGORY_META,
  type RadarSource,
  type RadarTier,
} from "./radarSources";

/** 敏感度三档（与扩展 SENSITIVITY_PRESETS 一致） */
export const RADAR_SENSITIVITY = {
  loose: { id: "loose", label: "宽松", warn: 3.25, high: 5.0 },
  standard: { id: "standard", label: "标准", warn: 2.85, high: 4.5 },
  strict: { id: "strict", label: "严格", warn: 2.5, high: 4.0 },
} as const;

export type RadarSensitivity = keyof typeof RADAR_SENSITIVITY;

export interface RadarHit {
  sourceId: string;
  uid: string;
  name: string;
  category: string;
  categoryLabel: string;
  tier: RadarTier;
  weight: number;
  /** 共同关注免计分（观众本人也关注了该信号源） */
  shared: boolean;
  /** 经昵称别名命中（UID 精确命中为 false） */
  viaAlias: boolean;
}

export interface RadarResult {
  score: number;
  rawScore: number;
  level: "none" | "low" | "warn" | "high";
  /** 概率参考（扩展的经验拟合：100/(1+e^(-1.35·(score-2.75)))） */
  probability: number;
  counts: { red: number; yellow: number; gray: number };
  breakdown: { redSum: number; yellowEff: number; grayEff: number };
  hits: RadarHit[];
  /** 被共同关注豁免的命中数 */
  sharedCount: number;
}

function normalizeKey(s: string): string {
  return (s || "").toLowerCase().replace(/[\s\u200b\ufeff]+/g, "");
}

/** uid → source 与 规范化昵称 → source 两张查找表（模块级单例） */
let lookupCache: {
  byUid: Map<string, RadarSource>;
  byName: Map<string, RadarSource>;
} | null = null;

function lookup(): { byUid: Map<string, RadarSource>; byName: Map<string, RadarSource> } {
  if (lookupCache) return lookupCache;
  const byUid = new Map<string, RadarSource>();
  const byName = new Map<string, RadarSource>();
  for (const s of RADAR_SOURCES) {
    if (s.uid) byUid.set(s.uid, s);
    byName.set(normalizeKey(s.name), s);
    for (const a of s.aliases || []) byName.set(normalizeKey(a), s);
    for (const au of s.aliasUids || []) if (!byUid.has(au)) byUid.set(au, s);
  }
  for (const ex of RADAR_BASELINE_EXCLUSIONS) {
    byName.delete(normalizeKey(ex));
  }
  lookupCache = { byUid, byName };
  return lookupCache;
}

/**
 * 对一页/一批关注用户做信号源匹配。
 * users: { uid, name }；viewerFollowing: 观众本人关注的 uid 集合（共同关注免计分）
 */
export function matchRadarSources(
  users: { uid: string; name: string }[],
  viewerFollowing: Set<string>
): RadarHit[] {
  const { byUid, byName } = lookup();
  const hits = new Map<string, RadarHit>();
  for (const u of users) {
    const uid = String(u.uid || "");
    const nameKey = normalizeKey(u.name);
    let source: RadarSource | undefined;
    let viaAlias = false;
    if (uid && byUid.has(uid)) {
      source = byUid.get(uid);
    } else if (nameKey && byName.has(nameKey)) {
      source = byName.get(nameKey);
      viaAlias = true;
    }
    if (!source || hits.has(source.id)) continue;
    hits.set(source.id, {
      sourceId: source.id,
      uid: source.uid,
      name: u.name || source.name,
      category: source.category,
      categoryLabel: RADAR_CATEGORY_META[source.category]?.shortLabel || source.category,
      tier: source.tier,
      weight: source.weight,
      shared: viewerFollowing.has(source.uid),
      viaAlias,
    });
  }
  return [...hits.values()];
}

/**
 * 汇总打分。friendsCount：被查用户的关注总数（关注越多命中含金量越低）。
 * sensitivity：三档敏感度；viewerFollowingEnabled：是否启用共同关注免计分。
 */
export function scoreRadarHits(
  hits: RadarHit[],
  friendsCount: number,
  scannedCount: number,
  sensitivity: RadarSensitivity = "standard",
  viewerFollowingEnabled = true
): RadarResult {
  const preset = RADAR_SENSITIVITY[sensitivity];
  const scoring = viewerFollowingEnabled ? hits.filter((h) => !h.shared) : hits;
  const sharedCount = hits.length - scoring.length;

  const tierRank: Record<RadarTier, number> = { T1: 0, T2: 1, T3: 2 };
  const sorted = [...scoring].sort(
    (a, b) => tierRank[a.tier] - tierRank[b.tier] || b.weight - a.weight
  );

  const t1ByCat = new Map<string, number[]>();
  const t2ByCat = new Map<string, number[]>();
  const t3ByCat = new Map<string, number[]>();
  let redCount = 0;
  let yellowCount = 0;
  let grayCount = 0;
  const yellowCategories = new Set<string>();

  for (const h of sorted) {
    if (h.tier === "T1") {
      if (!t1ByCat.has(h.category)) t1ByCat.set(h.category, []);
      t1ByCat.get(h.category)!.push(h.weight);
      redCount += 1;
    } else if (h.tier === "T2") {
      if (!t2ByCat.has(h.category)) t2ByCat.set(h.category, []);
      t2ByCat.get(h.category)!.push(h.weight);
      yellowCategories.add(h.category);
      yellowCount += 1;
    } else {
      if (!t3ByCat.has(h.category)) t3ByCat.set(h.category, []);
      t3ByCat.get(h.category)!.push(h.weight);
      grayCount += 1;
    }
  }

  // 同领域多命中递减计分（与扩展计分循环一致）
  let redSum = 0;
  for (const weights of t1ByCat.values()) {
    weights.sort((a, b) => b - a);
    for (let i = 0; i < weights.length; i++) {
      const m = i < 2 ? 1.0 : i === 2 ? 0.85 : 0.7;
      redSum += weights[i] * m;
    }
  }
  let yellowRaw = 0;
  for (const weights of t2ByCat.values()) {
    weights.sort((a, b) => b - a);
    for (let i = 0; i < weights.length; i++) {
      const m = i === 0 ? 1.0 : i === 1 ? 0.88 : i === 2 ? 0.72 : 0.58;
      yellowRaw += weights[i] * m;
    }
  }
  let grayRaw = 0;
  for (const weights of t3ByCat.values()) {
    weights.sort((a, b) => b - a);
    for (let i = 0; i < weights.length; i++) {
      const m = i === 0 ? 1.0 : i === 1 ? 0.7 : 0.5;
      grayRaw += weights[i] * m;
    }
  }

  // 高关注数阻尼：关注别人越多，命中含金量越低
  const friends = Math.max(Number(friendsCount) || 0, scannedCount);
  const logRatio = Math.max(0, Math.log(Math.max(friends, 150) / 350));
  const yellowSat = yellowRaw > 0 ? 2.8 * Math.log(1 + yellowRaw / 2.8) : 0;
  const graySat = grayRaw > 0 ? 0.8 * Math.log(1 + grayRaw / 0.8) : 0;
  const yellowEff = yellowRaw > 0 ? yellowSat / (1 + 0.1 * logRatio) : 0;
  const grayEff = grayRaw > 0 ? graySat / (1 + 0.35 * logRatio) : 0;

  const rawScore = redSum + yellowSat + graySat;
  let score = redSum + yellowEff + grayEff;

  // Specificity Gate：无红灯锚点时，纯灰灯或浅黄灯（<4 黄灯跨 3 领域）不能越 warn 线
  if (score > 0 && redCount === 0 && !(yellowCount >= 4 && yellowCategories.size >= 3)) {
    score = Math.min(score, Math.max(0, preset.warn - 0.2));
  }
  score = Math.round(score * 100) / 100;

  const effectiveHitCount = scoring.filter((h) => h.weight > 0).length;
  let level: RadarResult["level"] = "none";
  if (effectiveHitCount > 0 && score > 0) {
    level = score >= preset.high ? "high" : score >= preset.warn ? "warn" : "low";
  }
  const probability =
    effectiveHitCount > 0 && score > 0
      ? Math.max(1, Math.min(99, Math.round(100 / (1 + Math.exp(-1.35 * (score - 2.75))))))
      : 0;

  return {
    score,
    rawScore: Math.round(rawScore * 100) / 100,
    level,
    probability,
    counts: { red: redCount, yellow: yellowCount, gray: grayCount },
    breakdown: {
      redSum: Math.round(redSum * 100) / 100,
      yellowEff: Math.round(yellowEff * 100) / 100,
      grayEff: Math.round(grayEff * 100) / 100,
    },
    hits,
    sharedCount,
  };
}

// ---------- 话题浓度画像（移植自 weibo-following-law-label 油猴脚本的五类分类） ----------

export interface TopicUser {
  uid: string;
  name: string;
  verified_reason?: string;
  description?: string;
}

export interface ConcentrationCategory {
  id: string;
  label: string;
  count: number;
  /** 命中数 / 已快筛人数 */
  ratio: number;
  members: { uid: string; name: string; source: string }[];
}

export interface Concentration {
  /** 已快筛（去重）人数，作分母 */
  scanned: number;
  categories: ConcentrationCategory[];
  /** 灰灯：综合媒体单列，不进浓度分子 */
  media: ConcentrationCategory;
}

/** 五类话题领域（时政向）+ 灰灯综合媒体，关键词命中口径与油猴脚本一致 */
export const TOPIC_CATEGORIES: { id: string; label: string; pattern: RegExp }[] = [
  { id: "military", label: "军武航天", pattern: /军事|军武|航天|军情|军迷|航空航天|国防|军评|兵器/ },
  { id: "law", label: "法治调查", pattern: /法律|法治|律师|调查记者|普法|检察|司法/ },
  { id: "overseas", label: "海外观察", pattern: /国际新闻|国际关系|国际时事|国际政治|海外观察|国际观察|外交|全球观察|驻外记者/ },
  { id: "politics", label: "国内时政", pattern: /国内时政|时政|时事评论|政务|政策解读|政经评论/ },
  { id: "social", label: "社会热点", pattern: /社会新闻|社会热点|民生新闻|社会观察|热点评论|社会事件|民生观察/ },
];

const MEDIA_CATEGORY = { id: "media", label: "综合媒体", pattern: /新闻|日报|晚报|电视台|广播台|融媒体|通讯社/ };

/** 认证信息 → 简介 → 昵称，依序找第一个命中的领域（与油猴脚本 identify() 一致） */
function classifyUser(u: TopicUser): { id: string; label: string; source: string } | null {
  for (const [source, text] of [
    ["认证", u.verified_reason],
    ["简介", u.description],
    ["昵称", u.name],
  ] as const) {
    if (typeof text !== "string" || !text) continue;
    for (const cat of TOPIC_CATEGORIES) {
      if (cat.pattern.test(text)) return { id: cat.id, label: cat.label, source };
    }
    if (MEDIA_CATEGORY.pattern.test(text)) {
      return { id: MEDIA_CATEGORY.id, label: MEDIA_CATEGORY.label, source };
    }
  }
  return null;
}

/**
 * 话题浓度画像：对已扫描的关注用户按五类领域分类。
 * 浓度 = 该类命中人数 / 已快筛人数（灰灯综合媒体单列，不计入五类分子）。
 * 关键词会误判，结果只描述样本，不能推断用户立场。
 */
export function analyzeConcentration(users: TopicUser[]): Concentration {
  const scanned = users.length;
  const buckets = new Map<string, ConcentrationCategory>();
  for (const u of users) {
    const hit = classifyUser(u);
    if (!hit) continue;
    let bucket = buckets.get(hit.id);
    if (!bucket) {
      bucket = {
        id: hit.id,
        label: hit.label,
        count: 0,
        ratio: 0,
        members: [],
      };
      buckets.set(hit.id, bucket);
    }
    bucket.count += 1;
    bucket.members.push({ uid: u.uid, name: u.name, source: hit.source });
  }
  const categories = [...buckets.values()]
    .filter((b) => b.id !== MEDIA_CATEGORY.id)
    .map((b) => ({ ...b, ratio: scanned > 0 ? b.count / scanned : 0 }))
    .sort((a, b) => b.count - a.count);
  const media = buckets.has(MEDIA_CATEGORY.id)
    ? { ...buckets.get(MEDIA_CATEGORY.id)!, ratio: scanned > 0 ? buckets.get(MEDIA_CATEGORY.id)!.count / scanned : 0 }
    : { id: MEDIA_CATEGORY.id, label: MEDIA_CATEGORY.label, count: 0, ratio: 0, members: [] };
  return { scanned, categories, media };
}
