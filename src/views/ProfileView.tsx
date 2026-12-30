import { useCallback, useEffect, useRef, useState } from "react";
import { api, imgProxy, sortByTimeDesc } from "../lib/api";
import { followCheck, type CheckRecord } from "../lib/followCheck";
import type { UserProfile, WeiboItem } from "../lib/types";
import { IconChevronLeft } from "../components/Icons";
import type { LightboxState } from "../components/Lightbox";
import WeiboCard from "../components/WeiboCard";

const DEFAULT_AVATAR = "https://h5.sinaimg.cn/upload/108/1866/2022/11/02/default_avatar_male_180.png";

interface Props {
  uid: string;
  onClose: () => void;
  onToast: (msg: string) => void;
  onFollowChange?: () => void;
  onOpenUser: (uid: string) => void;
  onOpenUserByName: (name: string) => void;
  onOpenTopic: (topic: string) => void;
  onOpenUrl?: (url: string) => void;
  onOpenLightbox?: (state: LightboxState) => void;
}

/** 用户主页浮层：资料卡 + 微博流（since_id 瀑布流翻页） */
export default function ProfileView({
  uid,
  onClose,
  onToast,
  onFollowChange,
  onOpenUser,
  onOpenUserByName,
  onOpenTopic,
  onOpenUrl,
  onOpenLightbox,
}: Props) {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [items, setItems] = useState<WeiboItem[]>([]);
  const [sinceId, setSinceId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [followBusy, setFollowBusy] = useState(false);
  const [insight, setInsight] = useState<CheckRecord | null>(null);
  const [insightLoading, setInsightLoading] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);

  // 首次（或切换用户）加载：资料 + 第一页微博
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setProfile(null);
    setItems([]);
    setSinceId("");
    api
      .getUserPage(uid)
      .then((p) => {
        if (!alive) return;
        setProfile(p.profile ?? null);
        setItems(sortByTimeDesc(p.items));
        setSinceId(p.since_id);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [uid]);

  // 关注画像：扫描该用户的可见关注列表，统计话题浓度（后台排队，约需几十秒）
  useEffect(() => {
    let alive = true;
    setInsight(null);
    if (!uid) return () => {
      alive = false;
    };
    setInsightLoading(true);
    followCheck
      .checkOnce(uid)
      .then((rec) => {
        if (alive) setInsight(rec ?? null);
      })
      .finally(() => {
        if (alive) setInsightLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [uid]);

  const loadMore = useCallback(async () => {
    if (!sinceId || loadingMore || loading) return;
    setLoadingMore(true);
    try {
      const p = await api.getUserTimeline(uid, sinceId);
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return sortByTimeDesc([...prev, ...p.items.filter((i) => !seen.has(i.id))]);
      });
      setSinceId(p.since_id);
    } catch (e) {
      onToast(`加载更多失败：${e}`);
    } finally {
      setLoadingMore(false);
    }
  }, [uid, sinceId, loadingMore, loading, onToast]);

  // 瀑布流哨兵（同 Timeline）
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const ob = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && sinceId && !loading && !loadingMore) {
          loadMore();
        }
      },
      { rootMargin: "400px" }
    );
    ob.observe(el);
    return () => ob.disconnect();
  }, [sinceId, loading, loadingMore, loadMore]);

  async function toggleFollow() {
    if (!profile || followBusy) return;
    setFollowBusy(true);
    const next = !profile.following;
    try {
      await api.setFollow(profile.uid, next);
      setProfile({ ...profile, following: next });
      onToast(next ? `已关注 @${profile.screen_name}` : `已取消关注 @${profile.screen_name}`);
      onFollowChange?.();
    } catch (e) {
      onToast(String(e));
    } finally {
      setFollowBusy(false);
    }
  }

  // 监听 ESC 键关闭主页浮层（冒泡阶段，确保灯箱开启时先关灯箱）
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="profile-view mac-push-overlay">
      <div className="profile-topbar" data-tauri-drag-region>
        <button className="back-btn" onClick={onClose} title="返回 (Esc / ⌘[)">
          <IconChevronLeft size={15} />
          <span>返回</span>
        </button>
        <span className="profile-topname" data-tauri-drag-region>{profile?.screen_name ?? "用户主页"}</span>
      </div>

      <div className="profile-scroll">
        {error && <div className="error card">{error}</div>}
        {loading && <div className="hint-center">主页加载中…</div>}

        {!loading && profile && (
          <div className="profile-head card">
            {profile.cover && (
              <img
                className="profile-cover"
                src={imgProxy(profile.cover)}
                alt=""
                referrerPolicy="no-referrer"
              />
            )}
            <div className="profile-row">
              <img
                className="profile-avatar"
                src={imgProxy(profile.avatar || DEFAULT_AVATAR)}
                alt=""
                referrerPolicy="no-referrer"
                onError={(e) => {
                  const img = e.currentTarget;
                  if (img.dataset.fbk) return;
                  img.dataset.fbk = "1";
                  img.src = imgProxy(DEFAULT_AVATAR);
                }}
              />
              <div className="profile-names">
                <div className="profile-uname">
                  {profile.screen_name}
                  {profile.verified_reason && (
                    <span className="v-badge" title={profile.verified_reason}>
                      ✔
                    </span>
                  )}
                </div>
                {profile.description && (
                  <div className="profile-desc">{profile.description}</div>
                )}
              </div>
              <button
                className={`follow-btn big ${profile.following ? "following" : ""}`}
                onClick={toggleFollow}
                disabled={followBusy}
              >
                {profile.following ? "已关注" : profile.followed_me ? "回关" : "+ 关注"}
              </button>
            </div>
            <div className="profile-stats">
              <span>
                <b>{profile.statuses_count || "0"}</b> 微博
              </span>
              <span>
                <b>{profile.follow_count || "0"}</b> 关注
              </span>
              <span>
                <b>{profile.followers_count || "0"}</b> 粉丝
              </span>
            </div>

            {/* 关注画像：话题浓度（关键词分类，只描述样本） */}
            {insightLoading && (
              <div className="profile-insight">
                <div className="profile-insight-title">关注画像 · 扫描中…</div>
                <div className="profile-insight-note">
                  正在逐页读取可见关注列表（限流扫描，约需几十秒）
                </div>
              </div>
            )}
            {!insightLoading && insight && (insight.concentration || insight.radar) && (
              <div className="profile-insight">
                <div className="profile-insight-title">
                  关注画像 · 已扫 {insight.scanned} 位可见关注
                  {insight.radar && insight.radar.hits.length > 0 && (
                    <span className={`profile-insight-radar ${insight.radar.level}`}>
                      {insight.radar.level === "high" ? "高倾向" : "倾向参考"} {insight.radar.score}
                    </span>
                  )}
                </div>
                {insight.concentration &&
                insight.concentration.categories.length > 0 ? (
                  <div className="profile-insight-bars">
                    {insight.concentration.categories.map((c) => (
                      <div key={c.id} className="insight-bar-row" title={`${c.label}：${c.members.map((m) => m.name).slice(0, 8).join("、")}${c.members.length > 8 ? " 等" : ""}`}>
                        <span className="insight-bar-label">{c.label}</span>
                        <div className="insight-bar-track">
                          <div
                            className="insight-bar-fill"
                            style={{ width: `${Math.max(2, Math.min(100, c.ratio * 100))}%` }}
                          />
                        </div>
                        <span className="insight-bar-value">
                          {(c.ratio * 100).toFixed(1)}% · {c.count} 人
                        </span>
                      </div>
                    ))}
                    {insight.concentration.media.count > 0 && (
                      <div className="profile-insight-note">
                        另有综合媒体 {insight.concentration.media.count} 人（
                        {(insight.concentration.media.ratio * 100).toFixed(1)}%，灰灯单列不计入浓度）
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="profile-insight-note">
                    五类时政领域命中 0 人
                    {insight.radar && insight.radar.hits.length > 0
                      ? `；信号源命中 ${insight.radar.hits.length} 人（共同关注免计分 ${insight.radar.sharedCount}）`
                      : ""}
                  </div>
                )}
                {insight.radar && insight.radar.hits.length > 0 && (
                  <div className="profile-insight-note">
                    信号源：{insight.radar.hits.map((h) => h.name).join("、")}
                    {insight.radar.sharedCount > 0
                      ? `（另 ${insight.radar.sharedCount} 位共同关注免计分）`
                      : ""}
                  </div>
                )}
                <div className="profile-insight-note">
                  {insight.reason} · 关键词会误判，仅作参考
                </div>
              </div>
            )}
          </div>
        )}

        {items.map((w) => (
          <WeiboCard
            key={`${w.id}-${w.created_at}`}
            w={w}
            onToast={onToast}
            onFollowChange={onFollowChange}
            onOpenUser={onOpenUser}
            onOpenUserByName={onOpenUserByName}
            onOpenTopic={onOpenTopic}
            onUrl={onOpenUrl}
            onOpenLightbox={onOpenLightbox}
          />
        ))}

        <div ref={sentinelRef} className="load-more-sentinel">
          {loadingMore && <span className="hint-center">正在加载更多…</span>}
          {!loadingMore && !sinceId && items.length > 0 && (
            <span className="hint-center">— 到底啦，没有更多微博了喵 —</span>
          )}
        </div>
      </div>
    </div>
  );
}
