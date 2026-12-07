// data/shops.json を検証し、dist/ に以下を出力する
//   - 地図サイト一式（site/ + Leaflet）
//   - shops.json  … サイトが読む公開データ（active かつ座標ありのみ）
//   - shops.csv   … Google マイマップのインポート用
// 緯度経度が空の店舗は、国土地理院の住所検索APIで自動補完して data/shops.json に書き戻す。
// オフラインで動かすときは `npm run build -- --no-geocode`
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("../", import.meta.url);
const SRC = new URL("data/shops.json", root);
const DIST = new URL("dist/", root);
const NO_GEOCODE = process.argv.includes("--no-geocode");

const CABINET_TYPES = ["ピカピカポップ君モデル", "旧筐体", "混在", "不明"];
const STATUSES = ["active", "closed", "removed", "unconfirmed"];

const rawText = readFileSync(SRC, "utf8");
const data = JSON.parse(rawText);
const { shops } = data;

// ---- 検証 ----
const errors = [];
const warnings = [];
const ids = new Set();

shops.forEach((s, i) => {
  const at = `shops[${i}] (${s.id ?? "idなし"})`;
  for (const key of ["id", "name", "address", "prefecture", "status"]) {
    if (!s[key]) errors.push(`${at}: ${key} がありません`);
  }
  if (s.id && !/^[a-z0-9-]+$/.test(s.id)) errors.push(`${at}: id は英小文字・数字・ハイフンのみ`);
  if (ids.has(s.id)) errors.push(`${at}: id が重複しています`);
  ids.add(s.id);
  if (s.status && !STATUSES.includes(s.status)) errors.push(`${at}: status が不正 (${s.status})`);
  if (s.cabinetType && !CABINET_TYPES.includes(s.cabinetType)) errors.push(`${at}: cabinetType が不正 (${s.cabinetType})`);
  for (const key of ["firstSeen", "updatedAt"]) {
    if (s[key] && !/^\d{4}-\d{2}-\d{2}$/.test(s[key])) errors.push(`${at}: ${key} は YYYY-MM-DD`);
  }
  if ((s.lat == null) !== (s.lng == null)) errors.push(`${at}: lat と lng は両方入れるか両方空に`);
});

if (errors.length) {
  console.error("❌ エラー:\n  " + errors.join("\n  "));
  process.exit(1);
}

const active = shops.filter((s) => s.status === "active");

// ---- 緯度経度の自動補完（国土地理院 住所検索API）----
async function geocode(address) {
  const url = "https://msearch.gsi.go.jp/address-search/AddressSearch?q=" + encodeURIComponent(address);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const results = await res.json();
  if (!results.length) return null;
  const [lng, lat] = results[0].geometry.coordinates;
  return { lat, lng, matched: results[0].properties.title };
}

const missing = active.filter((s) => s.lat == null);
if (missing.length && !NO_GEOCODE) {
  console.log(`📍 緯度経度が空の店舗 ${missing.length}件 を住所から補完します…`);
  let filled = 0;
  for (const s of missing) {
    try {
      const r = await geocode(s.address);
      if (r) {
        s.lat = r.lat;
        s.lng = r.lng;
        filled++;
        console.log(`   ${s.id}: ${r.matched} → ${r.lat}, ${r.lng}`);
      } else {
        warnings.push(`${s.id}: 住所から位置が見つかりません（lat/lng を手入力してください）`);
      }
    } catch (e) {
      warnings.push(`${s.id}: 位置の取得に失敗 (${e.message})`);
    }
    await new Promise((r) => setTimeout(r, 300)); // API に負荷をかけないよう間隔をあける
  }
  if (filled) {
    writeFileSync(SRC, JSON.stringify(data, null, 2) + "\n");
    console.log(`   → data/shops.json に ${filled}件 書き戻しました（位置がずれていたら手で直してください）`);
  }
}

// ---- 出力 ----
rmSync(DIST, { recursive: true, force: true });
mkdirSync(DIST, { recursive: true });

// サイト本体とライブラリ
cpSync(new URL("site/", root), DIST, { recursive: true });
const vendor = new URL("vendor/", DIST);
cpSync(new URL("node_modules/leaflet/dist/leaflet.js", root), new URL("leaflet.js", vendor));
cpSync(new URL("node_modules/leaflet/dist/leaflet.css", root), new URL("leaflet.css", vendor));
cpSync(new URL("node_modules/leaflet/dist/images/", root), new URL("images/", vendor), { recursive: true });
cpSync(new URL("node_modules/leaflet.markercluster/dist/leaflet.markercluster-global.js", root), new URL("markercluster.js", vendor));
cpSync(new URL("node_modules/leaflet.markercluster/dist/MarkerCluster.Default.css", root), new URL("markercluster.css", vendor));

// キャッシュ対策: 自作の JS/CSS の参照に内容のハッシュを付ける（更新後に古いファイルが使われないように）
{
  const indexUrl = new URL("index.html", DIST);
  let html = readFileSync(indexUrl, "utf8");
  for (const file of ["app.js", "config.js", "style.css"]) {
    const hash = createHash("sha1").update(readFileSync(new URL(file, DIST))).digest("hex").slice(0, 8);
    html = html.replace(`"${file}"`, `"${file}?v=${hash}"`);
  }
  writeFileSync(indexUrl, html);
}

// サイト用の公開データ
const mapped = active.filter((s) => s.lat != null);
const publicShops = mapped.map(({ status, sources, ...rest }) => ({
  ...rest,
  sources: (sources ?? []).map((src) => {
    const meta = data.sources?.[src.id] ?? {};
    return { name: meta.name, shortName: meta.shortName ?? meta.name, url: src.url ?? meta.url, favicon: meta.favicon };
  }),
}));
writeFileSync(
  new URL("shops.json", DIST),
  JSON.stringify({ updatedAt: new Date().toISOString(), campaigns: data.campaigns ?? {}, shops: publicShops })
);

// サイト用の更新履歴（ソースIDを表示名に置き換える）
const HISTORY = new URL("data/history.json", root);
const history = existsSync(HISTORY) ? JSON.parse(readFileSync(HISTORY, "utf8")) : { entries: [] };
const sourceLabel = (id) => data.sources?.[id]?.shortName ?? id;
const campaignLabel = (id) => data.campaigns?.[id]?.label ?? id;
writeFileSync(
  new URL("history.json", DIST),
  JSON.stringify({
    entries: history.entries.map((e) => ({
      ...e,
      changes: e.changes.map((ch) => ({
        ...ch,
        ...(ch.sourcesAdded && { sourcesAdded: ch.sourcesAdded.map(sourceLabel) }),
        ...(ch.sourcesRemoved && { sourcesRemoved: ch.sourcesRemoved.map(sourceLabel) }),
        ...(ch.campaignsAdded && { campaignsAdded: ch.campaignsAdded.map(campaignLabel) }),
        ...(ch.campaignsRemoved && { campaignsRemoved: ch.campaignsRemoved.map(campaignLabel) }),
      })),
    })),
  })
);

// マイマップ用 CSV
const columns = [
  ["店舗名", (s) => s.name],
  ["住所", (s) => s.address],
  ["緯度", (s) => s.lat ?? ""],
  ["経度", (s) => s.lng ?? ""],
  ["都道府県", (s) => s.prefecture],
  ["台数", (s) => s.cabinets ?? ""],
  ["筐体", (s) => s.cabinetType ?? "不明"],
  ["料金", (s) => s.price ?? ""],
  ["PASELI", (s) => (s.paseli == null ? "" : s.paseli ? "○" : "×")],
  ["最終更新日", (s) => s.updatedAt ?? ""],
  ["営業時間", (s) => s.hours ?? ""],
  ["定休日", (s) => s.holiday ?? ""],
  ["アクセス", (s) => s.access ?? ""],
  ["備考", (s) => s.note ?? ""],
  ["出典", (s) => (s.sources ?? []).map((x) => data.sources?.[x.id]?.shortName ?? x.id).join(" / ")],
  ["ID", (s) => s.id],
];
const esc = (v) => {
  const str = String(v);
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
};
const csv =
  "﻿" +
  [columns.map(([h]) => h), ...active.map((s) => columns.map(([, f]) => f(s)))]
    .map((row) => row.map(esc).join(","))
    .join("\r\n") +
  "\r\n";
writeFileSync(new URL("shops.csv", DIST), csv);

// ---- 結果表示 ----
console.log(`✅ dist/ を出力しました`);
console.log(`   サイト: ${mapped.length}件 / CSV: ${active.length}件（全${shops.length}件中 active のみ）`);
if (mapped.length < active.length) {
  warnings.push(`${active.length - mapped.length}件は緯度経度がないためサイトに表示されません`);
}
if (active.length > 2000) warnings.push("2,000件を超えています。マイマップの1レイヤ上限に注意");
if (warnings.length) console.warn("⚠️ 要確認:\n  " + warnings.join("\n  "));
