// キャンペーン実施店舗のページを読み、店舗に campaigns タグを付ける
//   npm run campaigns     … タグだけ更新する（更新履歴には記録しない）
// 毎日の取得（fetch.mjs）からも呼ばれ、そのときはタグの増減が更新履歴に記録される。
// キャンペーンは出典（sources）には加えない。
// end を過ぎたら、そのキャンペーンのタグは更新しない（データには残す）。サイトでも表示しない。
//
// 実施店舗のページには店名しかないので、店名で既存の店舗と照合する。
// 一致しない店舗は追加せず、一覧として表示するだけ。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PREFS, normalizeText, normalizeName, looseNameMatch, decode } from "./lib.mjs";

export const CAMPAIGNS = {
  "original-goods-2026": {
    name: "pop'n music High☆Cheers!! オリジナルグッズキャンペーン",
    label: "グッズ",
    url: "https://p.eagate.573.jp/game/popn/popn29/campaign/original_goods2026/index.html",
    facilityUrl: "https://p.eagate.573.jp/game/popn/popn29/campaign/original_goods2026/facility/index.html",
    start: "2026-12-10", // PCP 獲得開始
    // この日まで毎日タグを更新し、サイトに表示する（PCP 獲得期間の最終日 2027/1/25）。
    // 翌日からはタグを更新せず、サイトでも非表示にする。タグのデータは消さない。
    end: "2027-01-25",
  },
};

const UA = { "User-Agent": "popn-map-fetcher" };

// 実施店舗ページ: <strong>都道府県</strong><ul><li>店名</li>...</ul> の繰り返し
async function fetchFacilities(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const byPref = new Map();
  for (const m of html.matchAll(/<strong>([^<]+)<\/strong>\s*<ul>([\s\S]*?)<\/ul>/g)) {
    const pref = normalizeText(decode(m[1]));
    if (!PREFS.includes(pref)) continue;
    const names = [...m[2].matchAll(/<li>([\s\S]*?)<\/li>/g)]
      .map((x) => normalizeText(decode(x[1].replace(/<[^>]+>/g, ""))))
      .filter((n) => n && !n.includes("実施している店舗はありません"));
    byPref.set(pref, names);
  }
  return byPref;
}

function matchShop(shops, name) {
  const names = (s) => [s.name, ...(s.sources ?? []).map((x) => x.name)].filter(Boolean).map(normalizeName);
  const target = normalizeName(name);
  const exact = shops.filter((s) => names(s).includes(target));
  if (exact.length === 1) return exact[0];
  const loose = shops.filter((s) => names(s).some((n) => looseNameMatch(n, target)));
  return loose.length === 1 ? loose[0] : undefined;
}

// data（shops.json の中身）を書き換える。戻り値はキャンペーンごとの結果
export async function applyCampaigns(data) {
  const results = [];
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  data.campaigns = {};
  for (const [id, meta] of Object.entries(CAMPAIGNS)) {
    data.campaigns[id] = meta;
    if (meta.end && today > meta.end) {
      console.log(`🎁 キャンペーン ${meta.label}: ${meta.end} で終了したため、タグは更新しません（データは残します）`);
      continue;
    }
    let byPref;
    try {
      byPref = await fetchFacilities(meta.facilityUrl);
    } catch (e) {
      console.warn(`⚠️ キャンペーン ${meta.label}: 取得に失敗したため、タグは前回のまま (${e.message})`);
      continue;
    }
    const total = [...byPref.values()].reduce((n, list) => n + list.length, 0);
    if (!total) {
      console.warn(`⚠️ キャンペーン ${meta.label}: 0件だったため、タグは前回のまま`);
      continue;
    }

    const tagged = new Set();
    const unmatched = [];
    for (const [pref, names] of byPref) {
      const inPref = data.shops.filter((s) => s.prefecture === pref && s.status === "active");
      for (const name of names) {
        const shop = matchShop(inPref, name);
        if (shop) tagged.add(shop);
        else unmatched.push({ prefecture: pref, name });
      }
    }
    for (const s of data.shops) {
      const set = new Set(s.campaigns ?? []);
      tagged.has(s) ? set.add(id) : set.delete(id);
      if (set.size) s.campaigns = [...set].sort();
      else delete s.campaigns;
    }
    results.push({ id, label: meta.label, total, tagged: tagged.size, unmatched });
  }
  // 使わなくなったキャンペーンのタグを消す
  for (const s of data.shops) {
    if (!s.campaigns) continue;
    s.campaigns = s.campaigns.filter((c) => CAMPAIGNS[c]);
    if (!s.campaigns.length) delete s.campaigns;
  }
  return results;
}

export function printCampaignResults(results) {
  for (const r of results) {
    console.log(`🎁 キャンペーン ${r.label}: 実施店舗 ${r.total}件 / タグ付け ${r.tagged}件 / 一致なし ${r.unmatched.length}件`);
    for (const u of r.unmatched) console.log(`   ・${u.prefecture} ${u.name}`);
  }
}

// 単体で実行したとき: タグだけ更新して保存（更新履歴には記録しない）
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const SRC = new URL("../data/shops.json", import.meta.url);
  const data = JSON.parse(readFileSync(SRC, "utf8"));
  const results = await applyCampaigns(data);
  writeFileSync(SRC, JSON.stringify(data, null, 2) + "\n");
  printCampaignResults(results);
}
