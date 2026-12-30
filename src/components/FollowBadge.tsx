// 关注列表检查标签：用户名旁的「关注列表用户」/「查成分」徽标 + 悬停详情浮层
import { useEffect, useState } from "react";
import { followCheck, type CheckRecord } from "../lib/followCheck";
import { RADAR_TIER_META, type RadarTier } from "../lib/radarSources";

interface Props {
  /** 被检查的用户 uid */
  uid: string;
  /** 该用户昵称（浮层标题用） */
  name?: string;
  /** 已关注该作者时豁免检查（防误伤） */
  following?: boolean;
}

function prettyCheckedAt(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function tierBadge(tier: RadarTier): string {
  const meta = RADAR_TIER_META[tier];
  return meta ? meta.badgeLabel : tier;
}

const TIER_ORDER: Record<RadarTier, number> = { T1: 0, T2: 1, T3: 2 };

/**
 * 自动检测模式：挂载即排队检查（引擎内部去重/限流/缓存/豁免）。
 * 手动模式（watch_auto=false）：挂载不触发，由 WeiboCard 在用户名 hover 时调 ensureCheck。
 * 标签显示两类结果：名单命中（关注列表用户）+ 查成分高倾向（warn/high）。
 */
export default function FollowBadge({ uid, name, following }: Props) {
  const [record, setRecord] = useState<CheckRecord | undefined>(() => followCheck.getRecord(uid));
  const [version, setVersion] = useState(followCheck.getConfigVersion());
  const [hover, setHover] = useState(false);

  useEffect(() => {
    const unsub = followCheck.subscribe(() => {
      setRecord(followCheck.getRecord(uid));
      setVersion(followCheck.getConfigVersion());
    });
    setRecord(followCheck.getRecord(uid));
    if (!following) {
      // 自动检测触发（手动模式下引擎会跳过）；手动模式由用户名 hover 触发
      followCheck.ensureCheck(uid, { following, auto: true });
    }
    return () => unsub();
  }, [uid, version, following]);

  if (!uid || !record) return null;
  const watchHit = record.matches.length > 0;
  const radar = record.radar;
  const radarWarn = Boolean(radar && (radar.level === "warn" || radar.level === "high"));
  if (!watchHit && !radarWarn) return null;

  // 名单命中优先红色；仅查成分高倾向时用黄灯色
  const radarOnly = !watchHit;
  return (
    <span
      className="follow-label-wrap"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <span
        className={`follow-label ${radarOnly ? "radar-warn" : ""}`}
        title={watchHit ? "关注列表用户" : "查成分 · 倾向参考"}
      >
        {watchHit ? "关注列表用户" : `倾向参考 ${radar!.score}`}
      </span>
      {hover && (
        <div className="follow-pop card">
          {watchHit && (
            <>
              <div className="follow-pop-title">
                @{name || record.uid} 的可见关注含名单博主
              </div>
              {record.matches.map((m) => (
                <div key={m.uid} className="follow-pop-item">
                  <span className="follow-pop-name">{m.name}</span>
                  <span className="follow-pop-uid">UID {m.uid}</span>
                </div>
              ))}
            </>
          )}
          {radar && radar.hits.length > 0 && (
            <>
              {watchHit && <div className="follow-pop-divider" />}
              <div className="follow-pop-title">
                查成分：{radar.level === "high" ? "高倾向" : "倾向参考"} · 分数 {radar.score}
                {radar.probability > 0 ? `（约 ${radar.probability}%）` : ""}
              </div>
              {radar.hits
                .slice()
                .sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier])
                .map((h) => (
                  <div key={h.sourceId} className="follow-pop-item">
                    <span className={`follow-pop-name radar-${h.tier}`}>
                      {h.shared ? "[共同关注]" : ""} {h.name}
                    </span>
                    <span className="follow-pop-uid">
                      {h.categoryLabel} · {tierBadge(h.tier)}
                    </span>
                  </div>
                ))}
              {radar.sharedCount > 0 && (
                <div className="follow-pop-meta">
                  另有 {radar.sharedCount} 位共同关注已免计分
                </div>
              )}
            </>
          )}
          <div className="follow-pop-meta">
            {record.status === "pending"
              ? `检查中 · 已扫 ${record.scanned} 位关注`
              : `已扫 ${record.scanned} 位关注 · ${record.reason}`}
            <br />
            检查时间 {prettyCheckedAt(record.checkedAt)}
          </div>
        </div>
      )}
    </span>
  );
}
