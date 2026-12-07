// 取得スクリプト共通の関数（都道府県・表記ゆれの吸収・店名の照合）
import { createHash } from "node:crypto";

export const PREFS = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
  "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];
export const prefIndex = (name) => PREFS.indexOf(name) + 1;
export const prefCode = (name) => `JP-${String(prefIndex(name)).padStart(2, "0")}`;

export function resolvePref(arg) {
  const m = /^JP-(\d{2})$/i.exec(arg);
  if (m && PREFS[Number(m[1]) - 1]) return PREFS[Number(m[1]) - 1];
  if (PREFS.includes(arg)) return arg;
  const loose = PREFS.find((p) => p.replace(/[都道府県]$/, "") === arg);
  if (loose) return loose;
  throw new Error(`都道府県が分かりません: ${arg}`);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 10);

// ---- 表記ゆれの吸収 ----
export const normalizeText = (s) => s.normalize("NFKC").replace(/[\s　]+/g, " ").trim();
export const normalizeAddress = (s) =>
  s.normalize("NFKC").replace(/[\s　]+/g, "").replace(/[‐‑‒–—―−ｰ]/g, "-")
    .replace(/(\d+)丁目/g, "$1-").replace(/(\d+)番地?/g, "$1-").replace(/(\d+)号/g, "$1").replace(/-+/g, "-");
// 建物名を除いた番地までの部分（例: 神奈川県厚木市中町3-4-22）
export const coreAddress = (s) => {
  const m = /^(.*?\d+(?:-\d+)*)/.exec(normalizeAddress(s));
  return m ? m[1] : normalizeAddress(s);
};
// 店名の比較用（空白・「店」・記号を除く）
const KANJI_DIGIT = { 一: "1", 二: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
export const normalizeName = (s) =>
  s.normalize("NFKC")
    .replace(/[\s　・･()（）「」:：!！&＆\-ー〜~]/g, "")
    .replace(/([一二三四五六七八九])号/g, (_, k) => KANJI_DIGIT[k] + "号")
    .replace(/店$/, "")
    .toLowerCase();

// 店名のゆるい一致: 先頭の共通部分（系列名など）を除いた残りが、片方に含まれるか末尾3文字以上が同じ
// 例: ラウンドワン栗橋 ≈ ラウンドワンさいたま栗橋、ゲームスタジオCUBE高円寺 ≈ ゲームスタジオキューブ高円寺
export function looseNameMatch(a, b) {
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) >= 4;
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  if (p < 2) return false; // 系列名が違えば別の店
  const ra = a.slice(p), rb = b.slice(p);
  if (!ra || !rb) return false;
  if (ra.includes(rb) || rb.includes(ra)) return true;
  let q = 0;
  while (q < ra.length && q < rb.length && ra[ra.length - 1 - q] === rb[rb.length - 1 - q]) q++;
  return q >= 3;
}

export const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e) => {
    const map = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    if (map[e.toLowerCase()]) return map[e.toLowerCase()];
    return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
