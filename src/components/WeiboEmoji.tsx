import { Fragment, useMemo } from "react";
import type { ReactNode } from "react";
import emojiImages from "../data/weiboEmojis.json";
import { imgProxy } from "../lib/api";

/**
 * 微博表情代码 → emoji 渲染。
 * 微博接口（时间线 / 私信 / 群聊 / 即刻）里表情均为 `[xxx]` 方括号文本，
 * 例如 [doge] [笑cry] [允悲] [赞] [心] [加油] ...
 * 这里做一张轻量映射表：命中则渲染为 emoji 小图标（带 title 保留原代码），
 * 未命中则原样展示方括号文本，绝不吞字。
 */
const EMOJI: Record<string, string> = {
  // 常用
  "笑cry": "😂", "doge": "🐶", "允悲": "😅", "哈哈": "😆", "哈哈哈哈": "🤣",
  "偷笑": "🤭", "笑": "😄", "微笑": "😊", "开心": "😃", "太开心": "🥰",
  "花心": "😍", "心": "❤️", "爱你": "😘", "亲亲": "😗", "害羞": "☺️",
  "赞": "👍", "good": "👌", "强": "💪", "加油": "💪", "奋斗": "✊",
  "惊讶": "😲", "惊恐": "😱", "吓到": "😨", "汗": "😓", "冷汗": "😰",
  "思考": "🤔", "疑问": "❓", "疑问脸": "🤔", "困惑": "😕", "晕": "😵",
  "泪": "😢", "哭": "😭", "委屈": "🥺", "悲伤": "😔", "难过": "😞",
  "怒": "😡", "生气": "😠", "鄙视": "😏", "白眼": "🙄", "哼": "😤",
  "困": "😪", "睡": "😴", "流感": "🤧", "生病": "🤒",
  "鼓掌": "👏", "庆祝": "🎉", "礼物": "🎁", "蛋糕": "🎂", "烟花": "🎆",
  "太阳": "☀️", "月亮": "🌙", "星星": "⭐", "彩虹": "🌈", "鲜花": "🌹",
  "玫瑰": "🌹", "樱花": "🌸", "草": "🌿", "落叶": "🍂",
  "Prince": "🤴", "喵喵": "🐱", "兔子": "🐰", "熊猫": "🐼", "柴犬": "🐕",
  "吃瓜": "🍉", "西瓜": "🍉", "咖啡": "☕", "奶茶": "🧋", "啤酒": "🍺", "干杯": "🍻",
  "钱": "💰", "款": "💵", "打脸": "🤕", "拳头": "👊", "OK": "👌",
  "胜利": "✌️", "抱拳": "🙏", "拜拜": "👋", "手指": "👉", "举手": "🙌",
  "医社": "⚕️", "福": "🧧", "福到了": "🧧", "nice": "👌",
  // 微博经典
  "二哈": "🐺", "二": "✌️", "坏笑": "😈", "嘿嘿": "😏", "酷": "😎",
  "废话": "🗯️", "吐槽": "💬", "话筒": "🎤", "话筒麦": "🎙️",
  "不许说话": "🤐", "闭嘴": "🤐", "嘘": "🤫", "抠鼻": "🤥",
  "吐": "🤮", "呕": "🤢", "喷": "🤬", "杀": "🔪", "刀": "🔪",
  "炸弹": "💣", "火": "🔥", "水": "💧", "闪电": "⚡", "风": "🌬️",
  "赞啊": "👍", "互赞": "🤝", "握手": "🤝", "拥抱": "🤗",
};

// 新版/别名代码：不在旧版官方表情包清单中时使用 Unicode fallback。
const EMOJI_ALIAS: Record<string, string> = {
  "手指比心": "🫰",
  "指尖比心": "🫰",
  "手指比心emoji": "🫰",
  "finger heart": "🫰",
};

/** 渲染一段可能包含微博表情代码的纯文本 */
export default function WeiboEmoji({ text }: { text: string }): ReactNode {
  const nodes = useMemo(() => {
    if (!text) return text;
    const re = /\[([^\[\]\n]{1,16})\]/g;
    const out: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(<Fragment key={`t${out.length}`}>{text.slice(last, m.index)}</Fragment>);
      const key = m[1];
      const token = m[0];
      const officialUrl = (emojiImages as Record<string, string>)[token];
      const fallback = EMOJI_ALIAS[key] || EMOJI[key] || EMOJI[key.toLowerCase()] || EMOJI[key.toUpperCase()];
      out.push(
        officialUrl ? (
          <img key={`e${out.length}`} className="wb-emoji-image" src={imgProxy(officialUrl)} title={token} alt={token} loading="lazy" />
        ) : fallback ? (
          <span key={`e${out.length}`} className="wb-emoji" title={`${token}（系统 emoji 代替）`} role="img" aria-label={key}>
            {fallback}
          </span>
        ) : (
          <Fragment key={`x${out.length}`}>{token}</Fragment>
        )
      );
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(<Fragment key={`tail${out.length}`}>{text.slice(last)}</Fragment>);
    return out.length ? out : text;
  }, [text]);
  return <>{nodes}</>;
}
