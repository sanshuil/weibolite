// 关注列表检查引擎（参考 weibo-following-law-label 油猴脚本的策略）
//
// 对时间线/转发里出现的用户，逐个排队检查其「可见关注列表」是否包含名单博主：
// - 单队列串行发请求，相邻请求间隔 ≥1.5 秒（避免触发微博风控）
// - 单用户最多检查 watch_max_pages 页（每页约 20 人），全部名单命中即提前结束
// - 缓存：命中名单 6 小时，未命中/部分可见 1 小时，失败 10 分钟后可重试
// - 白名单用户直接跳过，不检查也不打标

import { api } from "./api";
import {
  matchRadarSources,
  scoreRadarHits,
  analyzeConcentration,
  type Concentration,
  type RadarHit,
  type RadarResult,
  type RadarSensitivity,
  type TopicUser,
} from "./radar";

export interface WatchTarget {
  uid: string;
  name: string;
}

export interface FollowingUser {
  uid: string;
  name: string;
  verified_reason?: string;
  description?: string;
}

export type CheckStatus = "pending" | "done" | "partial" | "error";

export interface CheckRecord {
  uid: string;
  status: CheckStatus;
  /** 状态说明（为什么结束 / 错误原因） */
  reason: string;
  /** 已扫描的可见关注人数 */
  scanned: number;
  /** 已翻页数 */
  pages: number;
  /** 命中的名单博主 */
  matches: FollowingUser[];
  /** 微博仅返回部分可见关注 */
  filtered: boolean;
  /** 查成分打分结果（radar_enabled 时） */
  radar?: RadarResult;
  /** 话题浓度画像（五类时政领域占比，任何扫描过的用户都有） */
  concentration?: Concentration;
  checkedAt: number;
}

export interface WatchConfig {
  enabled: boolean;
  /** 自动检测：true=卡片挂载即排队检查；false=悬停用户名时才检查 */
  auto: boolean;
  targets: WatchTarget[];
  whitelist: Set<string>;
  maxPages: number;
  /** 当前登录用户 uid（豁免本人） */
  selfUid: string;
  /** 查成分信号源打分开关 */
  radarEnabled: boolean;
  /** 打分敏感度 */
  sensitivity: RadarSensitivity;
  /** 本地屏蔽名单（uid → 昵称），卡片折叠降噪用 */
  blockList: Map<string, string>;
}

const PAGE_INTERVAL_MS = 1500;
const TTL_MATCH = 6 * 3600_000;
const TTL_NO_MATCH = 3600_000;
const TTL_ERROR = 10 * 60_000;
/** 本地持久化缓存（localStorage），重启后未过期的记录不重扫 */
const CACHE_STORAGE_KEY = "wbr_follow_cache_v1";
const CACHE_MAX_ENTRIES = 300;
const CACHE_PERSIST_DELAY_MS = 2000;

/** 从设置文本解析名单：每行「UID [昵称]」或数字主页链接，与油猴脚本同规则 */
export function parseTargets(text: string): { targets: WatchTarget[]; error?: string } {
  const map = new Map<string, WatchTarget>();
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const [value, ...name] = line.trim().split(/[\s,，]+/);
    let uid: string | null = null;
    if (/^\d{5,20}$/.test(value)) {
      uid = value;
    } else {
      const m = value.match(/weibo\.(?:com|cn)\/(?:u\/|profile\/)?(\d{5,20})\/?$/);
      if (m) uid = m[1];
    }
    if (!uid) {
      return { targets: [], error: `第 ${index + 1} 行需要 UID 或微博主页链接` };
    }
    map.set(uid, { uid, name: name.join(" ") || uid });
  }
  return { targets: [...map.values()] };
}

/** 名单序列化为每行一条的文本（设置页编辑用） */
export function targetsToText(targets: WatchTarget[]): string {
  return targets.map((t) => `${t.uid} ${t.name === t.uid ? "" : t.name}`.trim()).join("\n");
}

/** 白名单序列化 */
export function whitelistToText(list: string[]): string {
  return [...list].join("\n");
}

class FollowCheckEngine {
  private config: WatchConfig = {
    enabled: false,
    auto: true,
    targets: [],
    whitelist: new Set(),
    maxPages: 30,
    selfUid: "",
    radarEnabled: true,
    sensitivity: "standard",
    blockList: new Map(),
  };
  private configLoadedAt = 0;
  private configVersion = 0;
  private records = new Map<string, CheckRecord>();
  private queue: string[] = [];
  private queued = new Set<string>();
  private pumping = false;
  private lastRequestAt = 0;
  private listeners = new Set<() => void>();
  /** 观众本人关注列表（共同关注免计分），内存缓存 12 小时 */
  private viewerFollowing: Set<string> | null = null;
  private viewerFollowingAt = 0;
  private viewerFollowingLoading: Promise<Set<string>> | null = null;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadPersisted();
  }

  /** 从 localStorage 恢复未过期的检查记录（重启后避免重复扫描） */
  private loadPersisted(): void {
    try {
      const raw = localStorage.getItem(CACHE_STORAGE_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw) as CheckRecord[];
      if (!Array.isArray(arr)) return;
      const now = Date.now();
      for (const rec of arr) {
        if (!rec || !rec.uid) continue;
        const ttl =
          rec.status === "error"
            ? TTL_ERROR
            : (rec.matches?.length ?? 0) > 0
              ? TTL_MATCH
              : TTL_NO_MATCH;
        if (now - rec.checkedAt >= ttl) continue;
        this.records.set(rec.uid, rec);
      }
    } catch {
      // 缓存损坏时忽略，重扫即可
    }
  }

  /** 防抖持久化：只存已结束的记录（done/partial/error），封顶 300 条 */
  private persistSoon(): void {
    if (this.persistTimer !== null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        const arr = [...this.records.values()]
          .filter((r) => r.status !== "pending")
          .slice(-CACHE_MAX_ENTRIES);
        localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(arr));
      } catch {
        // 存储满了等场景忽略，内存缓存仍在
      }
    }, CACHE_PERSIST_DELAY_MS);
  }

  async ensureConfig(force = false): Promise<WatchConfig> {
    if (!force && Date.now() - this.configLoadedAt < 60_000) return this.config;
    try {
      const cfg = await api.getConfig();
      this.config = {
        enabled: Boolean(cfg.watch_enabled),
        auto: cfg.watch_auto !== false,
        targets: cfg.watch_list ?? [],
        whitelist: new Set(cfg.watch_whitelist ?? []),
        maxPages: Number(cfg.watch_max_pages) || 30,
        selfUid: cfg.uid || "",
        radarEnabled: cfg.radar_enabled !== false,
        sensitivity: (["loose", "standard", "strict"] as const).includes(
          cfg.radar_sensitivity as RadarSensitivity
        )
          ? (cfg.radar_sensitivity as RadarSensitivity)
          : "standard",
        blockList: new Map(
          (cfg.block_list ?? []).map((b) => [b.uid, b.name || b.uid])
        ),
      };
      this.configLoadedAt = Date.now();
    } catch {
      // 配置读取失败时保持旧值，不打断检查
    }
    return this.config;
  }

  /** 设置保存后调用：重读配置并清空缓存（名单可能已变化） */
  async refreshConfig(): Promise<void> {
    this.records.clear();
    this.persistSoon(); // 同步清空本地持久化缓存，避免重启后旧结果复活
    await this.ensureConfig(true);
    this.configVersion += 1;
    this.notifyAll();
  }

  getConfigVersion(): number {
    return this.configVersion;
  }

  getRecord(uid: string): CheckRecord | undefined {
    return this.records.get(uid);
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private notifyAll() {
    for (const cb of this.listeners) cb();
  }

  /** 由卡片触发：必要时把该用户排入检查队列（首次会先等配置加载完）。
   *  opts.following=true 表示已关注该作者，直接豁免（防误伤，不打标不检查）。
   *  opts.auto=true 表示这是「自动检测」触发（卡片挂载/翻页），手动模式下跳过；
   *  悬停用户名的手动触发不传 auto，两种模式下都生效。 */
  ensureCheck(
    uid: string,
    opts?: { following?: boolean; auto?: boolean }
  ): void {
    if (!uid || !/^\d{5,20}$/.test(uid)) return;
    // 配置未加载时先异步拉取再入队，避免启动早期 enabled=false 误跳过
    this.ensureConfig().then((cfg) =>
      this.maybeEnqueue(uid, cfg, opts?.following, opts?.auto)
    );
  }

  /** 手动模式是否开启（自动检测关闭时，前端改为悬停用户名触发） */
  isAuto(): boolean {
    return this.config.auto;
  }

  /** 应用启动时预加载配置（屏蔽折叠不依赖检查触发） */
  warmConfig(): void {
    void this.ensureConfig();
  }

  private maybeEnqueue(
    uid: string,
    cfg: WatchConfig,
    following?: boolean,
    autoTrigger?: boolean
  ): void {
    if (!cfg.enabled || cfg.targets.length === 0 || cfg.whitelist.has(uid)) return;
    if (autoTrigger && !cfg.auto) return;
    // 防误伤：豁免本人与已关注的作者
    if (following || (cfg.selfUid && uid === cfg.selfUid)) return;
    const rec = this.records.get(uid);
    if (rec) {
      const ttl =
        rec.status === "error"
          ? TTL_ERROR
          : rec.matches.length > 0
            ? TTL_MATCH
            : TTL_NO_MATCH;
      if (Date.now() - rec.checkedAt < ttl) return;
      if (rec.status === "pending") return;
    }
    this.records.set(uid, {
      uid,
      status: "pending",
      reason: "排队等待检查",
      scanned: 0,
      pages: 0,
      matches: [],
      filtered: false,
      checkedAt: Date.now(),
    });
    if (!this.queued.has(uid)) {
      this.queued.add(uid);
      this.queue.push(uid);
    }
    this.notifyAll();
    this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.length > 0) {
        const uid = this.queue.shift()!;
        this.queued.delete(uid);
        // 相邻请求间隔 ≥1.5s（含上一用户最后一页）
        const wait = PAGE_INTERVAL_MS - (Date.now() - this.lastRequestAt);
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        await this.checkUser(uid);
      }
    } finally {
      this.pumping = false;
    }
  }

  private async checkUser(uid: string): Promise<void> {
    const cfg = this.config;
    const targetIds = new Map(cfg.targets.map((t) => [t.uid, t.name]));
    const matches: FollowingUser[] = [];
    const seen = new Set<string>();
    const radarHits: RadarHit[] = [];
    const rawUsers: TopicUser[] = [];
    let scanned = 0;
    let pages = 0;
    let filtered = false;
    let total: number | null | undefined = null;

    // 查成分需要「观众本人关注列表」做共同关注免计分；后台并行拉取，不阻塞逐页扫描
    const viewerPromise: Promise<Set<string>> =
      cfg.radarEnabled && cfg.selfUid && uid !== cfg.selfUid
        ? this.ensureViewerFollowing().catch(() => new Set<string>())
        : Promise.resolve(new Set());

    for (let page = 1; page <= cfg.maxPages; page++) {
      const rec = this.records.get(uid);
      if (!rec) return; // 订阅者已清缓存（配置变更），放弃本次检查
      this.lastRequestAt = Date.now();
      let resp: Awaited<ReturnType<typeof api.getFollowingPage>>;
      try {
        resp = await api.getFollowingPage(uid, page);
      } catch (e) {
        this.records.set(uid, {
          uid,
          status: "error",
          reason: String(e),
          scanned,
          pages,
          matches,
          filtered,
          checkedAt: Date.now(),
        });
        this.persistSoon();
        this.notifyAll();
        return;
      }
      if (!resp.ok) {
        this.records.set(uid, {
          uid,
          status: "error",
          reason: resp.message || "微博接口返回异常",
          scanned,
          pages,
          matches,
          filtered,
          checkedAt: Date.now(),
        });
        this.persistSoon();
        this.notifyAll();
        return;
      }
      total = resp.total ?? total;

      let noNew = true;
      for (const u of resp.users) {
        if (seen.has(u.uid)) continue;
        seen.add(u.uid);
        noNew = false;
        rawUsers.push(u);
        if (cfg.whitelist.has(u.uid)) continue;
        if (targetIds.has(u.uid) && !matches.some((m) => m.uid === u.uid)) matches.push(u);
      }
      scanned = seen.size;
      pages = page;
      filtered = filtered || resp.has_filtered;
      if (cfg.radarEnabled) {
        // shared 标记先置空，扫描结束后统一按观众关注列表补标
        radarHits.push(
          ...matchRadarSources(
            resp.users.filter((u) => !cfg.whitelist.has(u.uid)),
            new Set()
          )
        );
      }
      this.lastRequestAt = Date.now();

      const allFound = matches.length === targetIds.size;
      const ended =
        resp.next_cursor === "0" ||
        resp.next_cursor === "" ||
        resp.users.length === 0 ||
        (resp.total !== null && resp.total !== undefined && seen.size >= resp.total);
      const capped = page >= cfg.maxPages;

      if (allFound || ended || noNew || capped) {
        const incomplete =
          filtered ||
          (resp.total !== null && resp.total !== undefined && seen.size < resp.total) ||
          (!ended && (noNew || capped));
        // 注意：名单提前命中结束时只扫了部分关注，radar 分数会偏低；
        // 全量结束（ended/capped）无此问题
        let viewerSet = new Set<string>();
        if (cfg.radarEnabled && radarHits.length > 0) {
          try {
            viewerSet = await viewerPromise;
          } catch {
            viewerSet = new Set<string>();
          }
          for (const h of radarHits) {
            h.shared = viewerSet.has(h.uid);
          }
        }
        const radar =
          cfg.radarEnabled && radarHits.length > 0
            ? scoreRadarHits(
                radarHits,
                Number(total) || 0,
                scanned,
                cfg.sensitivity,
                viewerSet.size > 0
              )
            : undefined;
        // 话题浓度画像：不依赖固定名单，任何扫描过的用户都能算
        const concentration =
          rawUsers.length > 0 ? analyzeConcentration(rawUsers) : undefined;
        this.records.set(uid, {
          uid,
          status: incomplete ? "partial" : "done",
          reason: allFound
            ? "名单博主均已查到"
            : noNew && resp.users.length
              ? "接口重复返回同一页"
              : capped && !ended
                ? `已到分页上限（${cfg.maxPages} 页）`
                : incomplete
                  ? "微博仅返回部分可见关注"
                  : "已检查全部可见关注",
          scanned,
          pages,
          matches,
          filtered,
          radar,
          concentration,
          checkedAt: Date.now(),
        });
        this.persistSoon();
        this.notifyAll();
        return;
      }
      // 边翻页边通知：命中即可显示标签
      this.records.set(uid, {
        uid,
        status: "pending",
        reason: `已检查 ${scanned} 位关注`,
        scanned,
        pages,
        matches,
        filtered,
        checkedAt: Date.now(),
      });
      this.notifyAll();
    }
  }

  /** 拉取观众本人关注列表（共同关注免计分用），内存缓存 12 小时 */
  private async ensureViewerFollowing(): Promise<Set<string>> {
    if (this.viewerFollowing && Date.now() - this.viewerFollowingAt < 12 * 3600_000) {
      return this.viewerFollowing;
    }
    if (this.viewerFollowingLoading) return this.viewerFollowingLoading;
    this.viewerFollowingLoading = (async () => {
      const out = new Set<string>();
      for (let page = 1; page <= 10; page++) {
        const resp = await api.getFollowingPage(this.config.selfUid, page);
        if (!resp.ok) break;
        for (const u of resp.users) out.add(u.uid);
        if (resp.next_cursor === "0" || resp.next_cursor === "" || resp.users.length === 0) break;
        if (page < 10) {
          await new Promise((r) => setTimeout(r, PAGE_INTERVAL_MS));
        }
      }
      this.viewerFollowing = out;
      this.viewerFollowingAt = Date.now();
      return out;
    })();
    try {
      return await this.viewerFollowingLoading;
    } finally {
      this.viewerFollowingLoading = null;
    }
  }

  /** 主动查询一位用户的成分（右键菜单/设置页/主页画像用）。
   *  缓存未过期时立即返回；否则入队检查并等扫描结束，超时返回 pending 中的最新记录。 */
  async checkOnce(uid: string, timeoutMs = 120_000): Promise<CheckRecord | undefined> {
    const existing = this.records.get(uid);
    if (existing && existing.status !== "pending") {
      const ttl =
        existing.status === "error"
          ? TTL_ERROR
          : existing.matches.length > 0
            ? TTL_MATCH
            : TTL_NO_MATCH;
      if (Date.now() - existing.checkedAt < ttl) return existing;
    }
    this.ensureCheck(uid);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        unsub();
        resolve(this.records.get(uid));
      }, timeoutMs);
      const unsub = this.subscribe(() => {
        const rec = this.records.get(uid);
        if (rec && rec.status !== "pending") {
          clearTimeout(timer);
          unsub();
          resolve(rec);
        }
      });
    });
  }

  /** 本地屏蔽名单（uid → 昵称） */
  getBlocked(): Map<string, string> {
    return this.config.blockList;
  }

  isBlocked(uid: string | undefined | null): boolean {
    return Boolean(uid && this.config.blockList.has(uid));
  }

  /** 增删本地屏蔽名单（写回 config.json；null 表示取消屏蔽） */
  async setBlocked(uid: string, name: string | null): Promise<void> {
    const cfg = await api.getConfig();
    const list = (cfg.block_list ?? []).filter((b) => b.uid !== uid);
    if (name !== null) list.push({ uid, name });
    await api.saveConfig({ ...cfg, block_list: list });
    await this.refreshConfig();
  }
}

export const followCheck = new FollowCheckEngine();
// 启动即拉一次配置，保证屏蔽折叠 / 查成分开关无需等第一次检查
followCheck.warmConfig();
