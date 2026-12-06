// 複数のソースから店舗を取得して data/shops.json にマージする
//   npm run fetch -- 神奈川県        （都道府県名 または JP-14 形式。複数指定可）
//
// ソース:
//   eagate-pmpm   … e-amusement 設置店舗検索（KONAMI 公式。今の設置状況。座標・営業時間あり）
//   popn29-tenpo  … pop'n music 公式サイトの設置店舗情報（近日設置予定を含む。店名と住所のみ）
//   popdoko       … ぽぷどこ（有志の投稿サイト。旧筐体も含む。台ごとのバージョン・料金・筐体あり）
//
// 動作:
//   - 同じ店舗かどうかは「取得元の店舗ID」→「住所」→「店名」の順で判定する
//   - 1つの店舗が複数のソースに載っていれば、shop.sources にすべて記録する
//   - 店名・住所・座標は e-amusement を優先。台の情報（machines）はぽぷどこから
//   - 筐体（cabinetType）は全ソースの情報から自動で決める
//   - 手で入力した項目（cabinets・price・note など）は上書きしない
//   - 取得した都道府県で、あるソースから消えた店舗はそのソースの記録を外す。
//     どのソースにも載らなくなった店舗は status を "unconfirmed" にする
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const SOURCES = {
  "eagate-pmpm": {
    name: "e-amusement 設置店舗検索（pop'n music ピカピカポップ君モデル）",
    shortName: "e-amusement",
    url: "https://p.eagate.573.jp/game/facility/search/p/index.html?gkey=PMPM",
    favicon: "https://p.eagate.573.jp/img/p/favicon.ico",
    notes:
      "KONAMI 公式の設置店舗検索。gkey=PMPM はピカピカポップ君モデル。公式サイトでは「最新の設置状況」はこちらで確認するよう案内されている。座標・営業時間・PASELI 対応あり、台数・料金はなし。",
  },
  "popn29-tenpo": {
    name: "pop'n music High☆Cheers!! 公式サイト 設置店舗情報",
    shortName: "公式店舗ページ",
    url: "https://p.eagate.573.jp/game/popn/popn29/tenpo/index.html",
    dataUrl: "https://p.eagate.573.jp/game/popn/popn29/tenpo/data/tenpo.html",
    favicon: "https://eacache.s.konaminet.jp/game/popn/popn29/images/s/common/btn_shop.png",
    notes:
      "pop'n music 公式サイトの店舗ページ。2025/12/23 のお知らせで「近々遊べるようになるお店」のリストとして公開された。今後の予定店舗も含まれるため、ここにしか載っていない店舗は取り込まず、他のソースで設置が確認できた店舗の出典としてだけ使う。店名と住所のみ（全角表記）。",
  },
  popdoko: {
    name: "ぽぷどこ（ポップン設置店舗情報）",
    shortName: "ぽぷどこ",
    url: "http://popdoko.net/",
    favicon: "http://popdoko.net/img/pop-r.gif",
    notes:
      "有志がユーザー投稿で運営しているポップン設置店舗サイト（試験運用中）。台ごとのバージョン・料金・曲数・筐体・PASELI、住所（建物名なし）、営業時間、行き方あり。旧筐体・液晶筐体の店舗も載っているが、筐体が「ピカピカ」の台がある店舗だけを取り込む。投稿情報なので古い場合がある。",
  },
  "sheet-pikapo": {
    name: "ピカピカポップ君モデル 入荷情報まとめ（Google スプレッドシート）",
    shortName: "入荷情報スプレッドシート",
    url: "https://docs.google.com/spreadsheets/d/1FzrZ-n_iWRnjKKQqafNckGnkh6T0Uw9yBKvM9Rt1K-o/edit",
    favicon: "https://ssl.gstatic.com/docs/spreadsheets/favicon3.ico",
    notes:
      "有志がまとめているピカピカポップ君モデルの入荷情報。地方ごとのタブに、入荷日（または「稼働中」）・店名・備考・情報ソース（店舗の公式 X など）が載っている。入荷予定の店舗も含まれ、住所もないため、店名で既存の店舗と照合して出典としてだけ使う（入荷日・備考などの予定情報は取り込まない）。",
    // 地方ごとのタブ（gid）と、そこに載っている都道府県
    tabs: [{ gid: "1219015804", label: "南関東", prefectures: ["埼玉県", "千葉県", "東京都", "神奈川県"] }],
  },
};
const SOURCE_ORDER = Object.keys(SOURCES);
// 設置予定の店舗も含むソース。ここにしか載っていない店舗は追加せず、既存の店舗の出典としてだけ使う
const CONFIRM_ONLY = new Set(["popn29-tenpo", "sheet-pikapo"]);

const FACILITY_BASE = "https://p.eagate.573.jp/game/facility/search/p/";
const POPDOKO_BASE = "http://popdoko.net/";
const UA = { "User-Agent": "popn-map-fetcher" };

// このマップはピカピカポップ君モデル（ハイチア）の設置店だけを扱う
const PIKAPO = "ピカピカポップ君モデル";
const POPDOKO_PIKAPO = "ピカピカ"; // ぽぷどこでの筐体表記

const PREFS = [
  "北海道", "青森県", "岩手県", "宮城県", "秋田県", "山形県", "福島県",
  "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京都", "神奈川県",
  "新潟県", "富山県", "石川県", "福井県", "山梨県", "長野県", "岐阜県",
  "静岡県", "愛知県", "三重県", "滋賀県", "京都府", "大阪府", "兵庫県",
  "奈良県", "和歌山県", "鳥取県", "島根県", "岡山県", "広島県", "山口県",
  "徳島県", "香川県", "愛媛県", "高知県", "福岡県", "佐賀県", "長崎県",
  "熊本県", "大分県", "宮崎県", "鹿児島県", "沖縄県",
];
const prefIndex = (name) => PREFS.indexOf(name) + 1;
const prefCode = (name) => `JP-${String(prefIndex(name)).padStart(2, "0")}`;

function resolvePref(arg) {
  const m = /^JP-(\d{2})$/i.exec(arg);
  if (m && PREFS[Number(m[1]) - 1]) return PREFS[Number(m[1]) - 1];
  if (PREFS.includes(arg)) return arg;
  const loose = PREFS.find((p) => p.replace(/[都道府県]$/, "") === arg);
  if (loose) return loose;
  throw new Error(`都道府県が分かりません: ${arg}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (s) => createHash("sha1").update(s).digest("hex").slice(0, 10);

// ---- 表記ゆれの吸収 ----
const normalizeText = (s) => s.normalize("NFKC").replace(/[\s　]+/g, " ").trim();
const normalizeAddress = (s) =>
  s.normalize("NFKC").replace(/[\s　]+/g, "").replace(/[‐‑‒–—―−ｰ]/g, "-")
    .replace(/(\d+)丁目/g, "$1-").replace(/(\d+)番地?/g, "$1-").replace(/(\d+)号/g, "$1").replace(/-+/g, "-");
// 建物名を除いた番地までの部分（例: 神奈川県厚木市中町3-4-22）
const coreAddress = (s) => {
  const m = /^(.*?\d+(?:-\d+)*)/.exec(normalizeAddress(s));
  return m ? m[1] : normalizeAddress(s);
};
// 店名の比較用（空白・「店」・記号を除く）
const normalizeName = (s) => s.normalize("NFKC").replace(/[\s　・･]/g, "").replace(/店$/, "").toLowerCase();

const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e) => {
    const map = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    if (map[e.toLowerCase()]) return map[e.toLowerCase()];
    return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
const stripTags = (s) =>
  decode(s.replace(/\r/g, "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).replace(/\n{2,}/g, "\n").trim();

// ==== e-amusement 設置店舗検索 ====
function parseFacilityList(html) {
  return html.split('<div class="cl_shop_bloc"').slice(1).map((block) => {
    const tag = block.slice(0, block.indexOf(">"));
    const attr = (name) => {
      const m = new RegExp(`data-${name}="([^"]*)"`).exec(tag);
      return m ? decode(m[1]).trim() : "";
    };
    return {
      ref: attr("fdesc"),
      name: attr("name"),
      address: attr("address"),
      access: attr("access"),
      tel: attr("telno"),
      hours: attr("operationtime"),
      holiday: attr("holiday"),
      lat: Number(attr("latitude")) || null,
      lng: Number(attr("longitude")) || null,
      paseli: block.split("<hr")[0].includes("ico_paseli"),
    };
  });
}

async function fetchFacility(pref) {
  const results = [];
  for (let page = 1; page <= 20; page++) {
    const params = new URLSearchParams({ gkey: "PMPM", paselif: "false", pref: prefCode(pref), finder: "area" });
    if (page > 1) params.set("page", String(page));
    const res = await fetch(`${FACILITY_BASE}list.html?${params}`, { headers: { ...UA, Cookie: "facility_dspcount=50" } });
    if (!res.ok) throw new Error(`e-amusement ${pref}: HTTP ${res.status}`);
    const html = await res.text();
    const total = Number(/([\d,]+)件の店舗が見つかりました/.exec(html)?.[1]?.replace(/,/g, "") ?? 0);
    results.push(...parseFacilityList(html));
    if (results.length >= total || !html.includes(`page=${page + 1}`)) {
      if (results.length !== total) console.warn(`⚠️ e-amusement ${pref}: 件数が合いません（取得 ${results.length} / 表示 ${total}）`);
      return results.map((r) => ({
        ...r,
        address: r.address.startsWith(pref) ? r.address : pref + r.address,
        url: `${FACILITY_BASE}detail.html?gkey=PMPM&fdesc=${r.ref}`,
        types: [PIKAPO],
      }));
    }
    await sleep(1000);
  }
  throw new Error(`e-amusement ${pref}: ページ数が多すぎます`);
}

// ==== pop'n music 公式 店舗ページ（全国分が1つの JSON）====
let tenpoCache;
async function fetchTenpo(pref) {
  if (!tenpoCache) {
    const res = await fetch(SOURCES["popn29-tenpo"].dataUrl, { headers: UA });
    if (!res.ok) throw new Error(`店舗ページ: HTTP ${res.status}`);
    tenpoCache = JSON.parse((await res.text()).replace(/^﻿/, "")).tenpo;
  }
  const seen = new Set();
  return tenpoCache
    .filter((t) => Number(t.prefecture) === prefIndex(pref))
    .map((t) => ({ name: normalizeText(t.name), address: normalizeText(t.address) }))
    .filter((t) => {
      const key = normalizeAddress(t.address); // 同じ住所の重複掲載をまとめる
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((t) => ({ ...t, ref: normalizeAddress(t.address), url: SOURCES["popn29-tenpo"].url, types: [PIKAPO] }));
}

// ==== ぽぷどこ ====
function parsePopdokoSpot(html, id) {
  const field = (label) => {
    const m = new RegExp(`<font[^>]*>${label}</font>[\\s\\S]*?<td width="450">([\\s\\S]*?)</td>`).exec(html);
    return m ? stripTags(m[1]) : "";
  };
  const title = /<td class="b-title"[^>]*>([\s\S]*?)<\/td>/.exec(html)?.[1] ?? "";
  const name = normalizeText(stripTags(title.replace(/<a[\s\S]*?<\/a>/g, "")));
  const homepage = /<a href="([^"]+)"[^>]*>\[HP\]<\/a>/.exec(title)?.[1];

  const allMachines = [...html.matchAll(/<tr>\s*((?:<td class="mcn_info">[\s\S]*?<\/td>\s*){6})<\/tr>/g)].map((row) => {
    const cells = [...row[1].matchAll(/<td class="mcn_info">([\s\S]*?)<\/td>/g)].map((c) => c[1]);
    const text = cells.map((c) => normalizeText(stripTags(c)));
    return {
      version: text[1],
      price: text[2].replace(/\s+/g, ""),
      songs: text[3].replace(/\s+/g, ""),
      cabinet: text[4],
      paseli: cells[5].includes("paseli"),
    };
  });
  const machines = allMachines.filter((m) => m.cabinet === POPDOKO_PIKAPO);

  const updated = /最終更新\s*：\s*(\d{4})\/(\d{2})\/(\d{2})/.exec(html);
  return {
    ref: String(id),
    url: `${POPDOKO_BASE}spot.php?id=${id}`,
    name,
    homepage,
    address: normalizeText(field("住所")),
    hours: normalizeText(field("営業時間")),
    machines,
    updatedAt: updated ? `${updated[1]}-${updated[2]}-${updated[3]}` : undefined,
    types: machines.length ? [PIKAPO] : [],
  };
}

async function fetchPopdoko(pref) {
  const res = await fetch(`${POPDOKO_BASE}pref_spot.php?id=${prefIndex(pref)}`, { headers: UA });
  if (!res.ok) throw new Error(`ぽぷどこ ${pref}: HTTP ${res.status}`);
  const html = await res.text();
  // 一覧の Ver 欄にハイチアがある店舗だけ詳細を見る（ピカポはハイチア専用）
  const ids = [];
  for (const m of html.matchAll(/spot\.php\?id=(\d+)">[^<]*<\/a>[\s\S]*?<td class="pref-info">([^<]*)<\/td>/g)) {
    if (m[2].includes("ハイチア") && !ids.includes(m[1])) ids.push(m[1]);
  }
  const results = [];
  for (const id of ids) {
    await sleep(1500); // 個人運営のサイトなので、ゆっくり取得する
    const r = await fetch(`${POPDOKO_BASE}spot.php?id=${id}`, { headers: UA });
    if (!r.ok) {
      console.warn(`⚠️ ぽぷどこ spot ${id}: HTTP ${r.status}`);
      continue;
    }
    const spot = parsePopdokoSpot(await r.text(), id);
    if (!spot.machines.length) continue; // ハイチアでもピカピカ筐体でなければ対象外
    if (!spot.address) {
      console.warn(`⚠️ ぽぷどこ spot ${id}: 住所が読めませんでした`);
      continue;
    }
    if (!spot.address.startsWith(pref)) spot.address = pref + spot.address;
    results.push(spot);
    process.stdout.write(".");
  }
  process.stdout.write("\n");
  return results;
}

// ==== 入荷情報スプレッドシート（公開シートを CSV で読む）====
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const sheetCache = new Map();
async function fetchSheet(pref) {
  const meta = SOURCES["sheet-pikapo"];
  const tab = meta.tabs.find((t) => t.prefectures.includes(pref));
  if (!tab) return null; // この都道府県のタブはまだ設定していない
  if (!sheetCache.has(tab.gid)) {
    const id = /\/d\/([^/]+)/.exec(meta.url)[1];
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${tab.gid}`, { headers: UA });
    if (!res.ok) throw new Error(`スプレッドシート: HTTP ${res.status}`);
    sheetCache.set(tab.gid, parseCsv(await res.text()));
  }
  // 列: [空, 入荷, 店舗名, 備考, 情報ソース, 情報URL]。都道府県名だけの行で区切られている。使うのは店名だけ
  const results = [];
  let current = null;
  for (const cols of sheetCache.get(tab.gid)) {
    const [, a = "", b = ""] = cols.map((x) => x.trim());
    if (PREFS.includes(a) && !b) { current = a; continue; }
    if (current !== pref || !b || a === "入荷") continue;
    const name = normalizeText(b);
    results.push({
      ref: normalizeName(name),
      name,
      url: `${meta.url}?gid=${tab.gid}#gid=${tab.gid}`,
      types: [PIKAPO],
    });
  }
  return results;
}

// ==== マージ ====
const args = process.argv.slice(2);
if (!args.length) {
  console.error("使い方: npm run fetch -- 神奈川県 [東京都 ...]");
  process.exit(1);
}
const prefs = args.map(resolvePref);

const SRC = new URL("../data/shops.json", import.meta.url);
const data = JSON.parse(readFileSync(SRC, "utf8"));
const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }); // YYYY-MM-DD

// 旧形式（source: {...}）を新形式（sources: [...]）に移行
for (const s of data.shops) {
  if (s.source) {
    s.sources = [s.source];
    delete s.source;
  }
}

data.sources ??= {};
for (const [id, meta] of Object.entries(SOURCES)) {
  const prev = data.sources[id] ?? {};
  data.sources[id] = {
    ...meta,
    lastFetched: today,
    fetchedPrefectures: [...new Set([...(prev.fetchedPrefectures ?? []), ...prefs])].sort(
      (a, b) => PREFS.indexOf(a) - PREFS.indexOf(b)
    ),
  };
}

function findShop(sourceId, rec, pref) {
  const byRef = data.shops.find((s) => s.sources?.some((x) => x.id === sourceId && x.ref === rec.ref));
  if (byRef) return byRef;
  const inPref = data.shops.filter((s) => s.prefecture === pref);
  // 店名は、今の店名に加えて各ソースでの表記（旧店名など）とも比べる
  const names = (s) => [s.name, ...(s.sources ?? []).map((x) => x.name)].filter(Boolean).map(normalizeName);
  const target = normalizeName(rec.name);
  return (
    (rec.address && inPref.find((s) => normalizeAddress(s.address) === normalizeAddress(rec.address))) ||
    (rec.address && inPref.find((s) => coreAddress(s.address) === coreAddress(rec.address))) ||
    inPref.find((s) => names(s).includes(target))
  );
}

function attachSource(shop, sourceId, rec) {
  shop.sources = (shop.sources ?? []).filter((x) => x.id !== sourceId);
  shop.sources.push({
    id: sourceId,
    ref: rec.ref,
    name: rec.name, // そのソースでの店名（照合に使う）
    url: rec.url,
    fetchedAt: today,
    ...(rec.types?.length && { types: rec.types }),
    ...(rec.updatedAt && { updatedAt: rec.updatedAt }),
  });
  shop.sources.sort((a, b) => SOURCE_ORDER.indexOf(a.id) - SOURCE_ORDER.indexOf(b.id));
}

function mergeSource(sourceId, records, pref) {
  const stats = { added: 0, matched: 0, dropped: 0, unmatched: [] };
  const touched = new Set();

  for (const rec of records) {
    let shop = findShop(sourceId, rec, pref);
    if (!shop && CONFIRM_ONLY.has(sourceId)) {
      stats.unmatched.push(rec.name); // 設置予定の可能性があるので追加しない
      continue;
    }
    if (!shop) {
      shop = {
        id: sourceId === "eagate-pmpm" ? `eag-${rec.ref.slice(0, 10)}` : `${sourceId === "popdoko" ? "pdk" : "tnp"}-${hash(rec.ref)}`,
        name: rec.name,
        address: rec.address,
        lat: null,
        lng: null,
        prefecture: pref,
        cabinetType: "不明",
        status: "active",
        lastVerified: today,
        note: "",
      };
      data.shops.push(shop);
      stats.added++;
    } else {
      stats.matched++;
    }

    if (sourceId === "eagate-pmpm") {
      // 店名・住所・座標は e-amusement を正とする
      Object.assign(shop, {
        name: rec.name,
        address: rec.address,
        lat: rec.lat,
        lng: rec.lng,
        paseli: rec.paseli,
        ...(rec.access && { access: rec.access }),
        ...(rec.hours && { hours: rec.hours }),
        ...(rec.holiday && { holiday: rec.holiday }),
        ...(rec.tel && { tel: rec.tel }),
      });
    }
    if (sourceId === "popdoko") {
      shop.machines = rec.machines;
      if (rec.homepage) shop.homepage = rec.homepage;
      // 公式の情報がないときだけ補う
      if (!shop.hours && rec.hours) shop.hours = rec.hours;
      if (shop.paseli == null && rec.machines.length) shop.paseli = rec.machines.some((m) => m.paseli);
    }
    shop.status = "active";
    shop.lastVerified = today;
    attachSource(shop, sourceId, rec);
    touched.add(shop);
  }

  // このソースから消えた店舗
  for (const s of data.shops) {
    if (s.prefecture !== pref || touched.has(s) || !s.sources?.some((x) => x.id === sourceId)) continue;
    s.sources = s.sources.filter((x) => x.id !== sourceId);
    if (sourceId === "popdoko") delete s.machines;
    stats.dropped++;
    // 設置が確認できるソースがなくなった店舗（予定のソースだけ残った場合も含む）
    if (s.status === "active" && s.sources.every((x) => CONFIRM_ONLY.has(x.id))) {
      s.status = "unconfirmed";
      s.note = [s.note, `${today} どのソースにも載らなくなった`].filter(Boolean).join(" / ");
    }
  }
  return stats;
}

// 全ソースの筐体情報から cabinetType を決める（自動取得の店舗のみ）
function updateCabinetType(shop) {
  if (!shop.sources?.length) return;
  const types = new Set(shop.sources.flatMap((x) => x.types ?? []));
  shop.cabinetType = types.size === 0 ? "不明" : types.size === 1 ? [...types][0] : "混在";
}

for (const pref of prefs) {
  console.log(`🔎 ${pref}`);
  const facility = await fetchFacility(pref);
  const a = mergeSource("eagate-pmpm", facility, pref);
  console.log(`   e-amusement:    ${facility.length}件  追加 ${a.added} / 一致 ${a.matched} / 掲載なし ${a.dropped}`);

  const tenpo = await fetchTenpo(pref);
  const b = mergeSource("popn29-tenpo", tenpo, pref);
  console.log(`   公式店舗ページ: ${tenpo.length}件  一致 ${b.matched} / 掲載なし ${b.dropped}`);
  if (b.unmatched.length) console.log(`   （設置予定の可能性があるため追加しなかった: ${b.unmatched.join("、")}）`);

  process.stdout.write("   ぽぷどこ:       取得中");
  const popdoko = await fetchPopdoko(pref);
  const c = mergeSource("popdoko", popdoko, pref);
  console.log(`   ぽぷどこ:       ${popdoko.length}件  追加 ${c.added} / 一致 ${c.matched} / 掲載なし ${c.dropped}`);

  const sheet = await fetchSheet(pref);
  if (sheet) {
    const d = mergeSource("sheet-pikapo", sheet, pref);
    console.log(`   スプレッドシート: ${sheet.length}件  一致 ${d.matched} / 掲載なし ${d.dropped}`);
    if (d.unmatched.length) console.warn(`   ⚠️ 一致する店舗がなく取り込まなかった: ${d.unmatched.join("、")}`);
  } else {
    console.log(`   スプレッドシート: ${pref} のタブが未設定のためスキップ`);
  }

  data.shops.filter((s) => s.prefecture === pref).forEach(updateCabinetType);
  await sleep(1000);
}

writeFileSync(SRC, JSON.stringify(data, null, 2) + "\n");
const multi = data.shops.filter((s) => (s.sources?.length ?? 0) > 1).length;
console.log(`✅ data/shops.json を更新しました（全${data.shops.length}件 / 複数ソースに掲載 ${multi}件）`);
