// 複数のソースから店舗を取得して data/shops.json にマージする
//   npm run fetch                    （全国）
//   npm run fetch -- 神奈川県        （都道府県名 または JP-14 形式。複数指定可）
//
// ソース:
//   eagate-pmpm   … e-amusement 設置店舗検索（KONAMI 公式。今の設置状況。座標・営業時間あり）
//   popn29-tenpo  … pop'n music 公式サイトの設置店舗情報（近日設置予定を含む。店名と住所のみ）
//   sheet-pikapo  … 有志の入荷情報スプレッドシート（入荷予定を含む。店名のみ）
//
// 動作:
//   - 同じ店舗かどうかは「取得元の店舗ID」→「住所」→「店名」の順で判定する
//   - 1つの店舗が複数のソースに載っていれば、shop.sources にすべて記録する
//   - 店名・住所・座標などは e-amusement の情報を使う
//   - SOURCES にないソースの記録は、データから自動で消す
//   - 筐体（cabinetType）は全ソースの情報から自動で決める
//   - 手で入力した項目（cabinets・price・note など）は上書きしない
//   - 取得した都道府県で、あるソースから消えた店舗はそのソースの記録を外す。
//     どのソースにも載らなくなった店舗は status を "unconfirmed" にする
import { readFileSync, writeFileSync, existsSync } from "node:fs";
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
  "sheet-pikapo": {
    name: "ピカピカポップ君モデル 入荷情報まとめ（Google スプレッドシート）",
    shortName: "入荷情報スプレッドシート",
    url: "https://docs.google.com/spreadsheets/d/1FzrZ-n_iWRnjKKQqafNckGnkh6T0Uw9yBKvM9Rt1K-o/edit",
    favicon: "https://ssl.gstatic.com/docs/spreadsheets/favicon3.ico",
    notes:
      "有志がまとめているピカピカポップ君モデルの入荷情報。地方ごとのタブに、入荷日（または「稼働中」）・店名・備考・情報ソース（店舗の公式 X など）が載っている。入荷予定の店舗も含まれ、住所もないため、店名で既存の店舗と照合して出典としてだけ使う（入荷日・備考などの予定情報は取り込まない）。",
    // 地方ごとのタブ（gid）と、そこに載っている都道府県
    // 地方ごとのタブ（gid）。どの都道府県が載っているかは中身から自動で判定する。
    // 「全国」（地方タブのまとめ）、「✦26秋増台情報」（予定）、「海外」は使わない
    tabs: [
      { gid: "1687217951", label: "北海道・東北" },
      { gid: "151998223", label: "北関東" },
      { gid: "1219015804", label: "南関東" },
      { gid: "57996579", label: "東海・北陸" },
      { gid: "1270958358", label: "近畿" },
      { gid: "1419920407", label: "中国・四国" },
      { gid: "1305944665", label: "九州・沖縄" },
    ],
  },
};
const SOURCE_ORDER = Object.keys(SOURCES);
// 設置予定の店舗も含むソース。ここにしか載っていない店舗は追加せず、既存の店舗の出典としてだけ使う
const CONFIRM_ONLY = new Set(["popn29-tenpo", "sheet-pikapo"]);

const FACILITY_BASE = "https://p.eagate.573.jp/game/facility/search/p/";
const UA = { "User-Agent": "popn-map-fetcher" };

// このマップはピカピカポップ君モデル（ハイチア）の設置店だけを扱う
const PIKAPO = "ピカピカポップ君モデル";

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
const KANJI_DIGIT = { 一: "1", 二: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
const normalizeName = (s) =>
  s.normalize("NFKC")
    .replace(/[\s　・･()（）「」:：!！&＆\-ー〜~]/g, "")
    .replace(/([一二三四五六七八九])号/g, (_, k) => KANJI_DIGIT[k] + "号")
    .replace(/店$/, "")
    .toLowerCase();

// 店名のゆるい一致: 先頭の共通部分（系列名など）を除いた残りが、片方に含まれるか末尾3文字以上が同じ
// 例: ラウンドワン栗橋 ≈ ラウンドワンさいたま栗橋、ゲームスタジオCUBE高円寺 ≈ ゲームスタジオキューブ高円寺
function looseNameMatch(a, b) {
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

const decode = (s) =>
  s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e) => {
    const map = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
    if (map[e.toLowerCase()]) return map[e.toLowerCase()];
    return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });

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

// 全タブを読み、都道府県ごとの店名リストにする
let sheetByPref;
async function loadSheet() {
  const meta = SOURCES["sheet-pikapo"];
  const id = /\/d\/([^/]+)/.exec(meta.url)[1];
  sheetByPref = new Map();
  for (const tab of meta.tabs) {
    const res = await fetch(`https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${tab.gid}`, { headers: UA });
    if (!res.ok) throw new Error(`スプレッドシート（${tab.label}）: HTTP ${res.status}`);
    // 列: [空, 入荷, 店舗名, 備考, 情報ソース, 情報URL]。都道府県名だけの行で区切られている。使うのは店名だけ
    let current = null;
    for (const cols of parseCsv(await res.text())) {
      const [, a = "", b = ""] = cols.map((x) => x.trim());
      if (PREFS.includes(a) && !b) {
        current = a;
        if (!sheetByPref.has(a)) sheetByPref.set(a, []);
        continue;
      }
      if (!current || !b || a === "入荷") continue;
      const name = normalizeText(b);
      sheetByPref.get(current).push({
        ref: normalizeName(name),
        name,
        url: `${meta.url}?gid=${tab.gid}#gid=${tab.gid}`,
        types: [PIKAPO],
      });
    }
    await sleep(1000);
  }
}

async function fetchSheet(pref) {
  if (!sheetByPref) await loadSheet();
  return sheetByPref.get(pref) ?? null;
}

// ==== マージ ====
const args = process.argv.slice(2);
// 都道府県を指定しなければ全国
const prefs = args.length ? args.map(resolvePref) : PREFS;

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
// 使わなくなったソースの記録を消す
for (const id of Object.keys(data.sources)) if (!SOURCES[id]) delete data.sources[id];
for (const s of data.shops) if (s.sources) s.sources = s.sources.filter((x) => SOURCES[x.id]);

// 更新履歴用に、取得前の状態を覚えておく
const before = new Map(data.shops.map((s) => [s.id, structuredClone(s)]));
const warnings = [];

for (const [id, meta] of Object.entries(SOURCES)) {
  const prev = data.sources[id] ?? {};
  data.sources[id] = {
    ...meta,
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
  const exact =
    (rec.address && inPref.find((s) => normalizeAddress(s.address) === normalizeAddress(rec.address))) ||
    (rec.address && inPref.find((s) => coreAddress(s.address) === coreAddress(rec.address))) ||
    inPref.find((s) => names(s).includes(target));
  if (exact) return exact;
  // 最後に店名のゆるい一致。候補が1つに絞れるときだけ採用する
  const loose = inPref.filter((s) => names(s).some((n) => looseNameMatch(n, target)));
  if (loose.length === 1) {
    looseMatches.push(`${pref}: ${rec.name} → ${loose[0].name}`);
    return loose[0];
  }
  return undefined;
}
const looseMatches = [];

function attachSource(shop, sourceId, rec) {
  shop.sources = (shop.sources ?? []).filter((x) => x.id !== sourceId);
  shop.sources.push({
    id: sourceId,
    ref: rec.ref,
    name: rec.name, // そのソースでの店名（照合に使う）
    url: rec.url,
    ...(rec.types?.length && { types: rec.types }),
  });
  shop.sources.sort((a, b) => SOURCE_ORDER.indexOf(a.id) - SOURCE_ORDER.indexOf(b.id));
}

function mergeSource(sourceId, records, pref) {
  const stats = { added: 0, matched: 0, dropped: 0, unmatched: [] };
  const touched = new Set();

  // 安全装置: 前回は載っていたのに0件になったら、取得の失敗（サイトの仕様変更など）とみなして何もしない
  const hadBefore = data.shops.some((s) => s.prefecture === pref && s.sources?.some((x) => x.id === sourceId));
  if (!records.length && hadBefore) {
    console.warn(`   ⚠️ ${SOURCES[sourceId].shortName}: ${pref} が0件だったため、取得失敗とみなして変更しません`);
    warnings.push(`${SOURCES[sourceId].shortName} ${pref}: 0件`);
    return stats;
  }

  for (const rec of records) {
    let shop = findShop(sourceId, rec, pref);
    if (!shop && CONFIRM_ONLY.has(sourceId)) {
      stats.unmatched.push(rec.name); // 設置予定の可能性があるので追加しない
      continue;
    }
    if (!shop) {
      shop = {
        id: sourceId === "eagate-pmpm" ? `eag-${rec.ref.slice(0, 10)}` : `${sourceId}-${hash(rec.ref)}`,
        name: rec.name,
        address: rec.address,
        lat: null,
        lng: null,
        prefecture: pref,
        cabinetType: "不明",
        status: "active",
        firstSeen: today,
        updatedAt: today,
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
    shop.status = "active";
    attachSource(shop, sourceId, rec);
    touched.add(shop);
  }

  // このソースから消えた店舗
  for (const s of data.shops) {
    if (s.prefecture !== pref || touched.has(s) || !s.sources?.some((x) => x.id === sourceId)) continue;
    s.sources = s.sources.filter((x) => x.id !== sourceId);
    stats.dropped++;
    // 設置が確認できるソースがなくなった店舗（予定のソースだけ残った場合も含む）
    if (s.status === "active" && s.sources.every((x) => CONFIRM_ONLY.has(x.id))) {
      s.status = "unconfirmed";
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

  const sheet = await fetchSheet(pref);
  if (sheet) {
    const d = mergeSource("sheet-pikapo", sheet, pref);
    console.log(`   スプレッドシート: ${sheet.length}件  一致 ${d.matched} / 掲載なし ${d.dropped}`);
    if (d.unmatched.length) console.warn(`   ⚠️ 一致する店舗がなく取り込まなかった: ${d.unmatched.join("、")}`);
  } else {
    console.log(`   スプレッドシート: ${pref} の掲載なし`);
  }

  data.shops.filter((s) => s.prefecture === pref).forEach(updateCabinetType);
  await sleep(1000);
}

if (looseMatches.length) {
  console.log(`🔗 店名のゆるい一致で同じ店舗とみなした（${looseMatches.length}件）:\n   ${looseMatches.join("\n   ")}`);
}
// ==== 更新履歴 ====
// 履歴に残す項目と、その表示名
const TRACKED = {
  name: "店名", address: "住所", hours: "営業時間", holiday: "定休日",
  access: "アクセス", tel: "電話番号", paseli: "PASELI", cabinetType: "筐体",
};
const isActive = (s) => s?.status === "active";

function diffShop(prev, next) {
  if (!prev) return { type: "added" };
  if (isActive(prev) && !isActive(next)) return { type: "closed" };
  if (!isActive(prev) && isActive(next)) return { type: "reopened" };
  const fields = {};
  for (const key of Object.keys(TRACKED)) {
    if ((prev[key] ?? null) !== (next[key] ?? null)) fields[key] = { from: prev[key] ?? null, to: next[key] ?? null };
  }
  // 座標は約100m以上動いたときだけ
  if (prev.lat != null && next.lat != null && Math.hypot(prev.lat - next.lat, prev.lng - next.lng) > 0.001) {
    fields.location = { from: [prev.lat, prev.lng], to: [next.lat, next.lng] };
  }
  const ids = (s) => (s.sources ?? []).map((x) => x.id);
  const sourcesAdded = ids(next).filter((id) => !ids(prev).includes(id));
  const sourcesRemoved = ids(prev).filter((id) => !ids(next).includes(id));
  if (!Object.keys(fields).length && !sourcesAdded.length && !sourcesRemoved.length) return null;
  return {
    type: "changed",
    ...(Object.keys(fields).length && { fields }),
    ...(sourcesAdded.length && { sourcesAdded }),
    ...(sourcesRemoved.length && { sourcesRemoved }),
  };
}

const changes = [];
for (const shop of data.shops) {
  const d = diffShop(before.get(shop.id), shop);
  if (!d) continue;
  shop.updatedAt = today;
  changes.push({ ...d, id: shop.id, name: shop.name, prefecture: shop.prefecture });
}

// 安全装置: 掲載中の店舗が2割以上減ったら、何かがおかしいので保存しない
const activeBefore = [...before.values()].filter(isActive).length;
const activeAfter = data.shops.filter(isActive).length;
if (activeBefore >= 50 && activeAfter < activeBefore * 0.8) {
  console.error(`❌ 掲載中の店舗が ${activeBefore} → ${activeAfter} 件に減ったため、保存を中止しました`);
  process.exit(1);
}

if (looseMatches.length) {
  console.log(`🔗 店名のゆるい一致で同じ店舗とみなした（${looseMatches.length}件）:\n   ${looseMatches.join("\n   ")}`);
}

writeFileSync(SRC, JSON.stringify(data, null, 2) + "\n");

const HISTORY = new URL("../data/history.json", import.meta.url);
if (changes.length) {
  const history = existsSync(HISTORY) ? JSON.parse(readFileSync(HISTORY, "utf8")) : { entries: [] };
  const entry = history.entries.find((e) => e.date === today); // 同じ日に複数回実行したらまとめる
  if (entry) {
    for (const ch of changes) {
      entry.changes = entry.changes.filter((x) => !(x.id === ch.id && x.type === "changed" && ch.type === "changed"));
      entry.changes.push(ch);
    }
  } else {
    history.entries.unshift({ date: today, changes });
  }
  writeFileSync(HISTORY, JSON.stringify(history, null, 2) + "\n");
}

const multi = data.shops.filter((s) => (s.sources?.length ?? 0) > 1).length;
const count = (t) => changes.filter((x) => x.type === t).length;
console.log(`✅ 全${data.shops.length}件（掲載中 ${activeAfter} / 複数ソース ${multi}）`);
console.log(
  changes.length
    ? `📝 更新履歴: 追加 ${count("added")} / 掲載終了 ${count("closed")} / 再掲載 ${count("reopened")} / 変更 ${count("changed")}`
    : "📝 変化なし"
);
if (warnings.length) console.warn(`⚠️ 要確認: ${warnings.join("、")}`);
