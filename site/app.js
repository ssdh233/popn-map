(() => {
  const config = window.POPN_MAP_CONFIG || {};
  const $ = (id) => document.getElementById(id);

  // 筐体ごとの見た目
  const TYPE_CLASS = { ピカピカポップ君モデル: "new", 旧筐体: "old", 混在: "mix", 不明: "unknown" };
  const TYPE_LABEL = { ピカピカポップ君モデル: "ピカポ" };
  const typeClass = (t) => TYPE_CLASS[t] || "unknown";

  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ---- 設定の反映 ----
  if (config.title) {
    document.title = config.title;
    $("title").textContent = config.title;
  }
  if (config.myMapsUrl) Object.assign($("mymaps-link"), { href: config.myMapsUrl, hidden: false });
  if (config.reportUrl) Object.assign($("report-link"), { href: config.reportUrl, hidden: false });

  // ---- 地図 ----
  const view = config.initialView || { lat: 36.5, lng: 137.5, zoom: 5 };
  const map = L.map("map", { zoomControl: false }).setView([view.lat, view.lng], view.zoom);
  L.control.zoom({ position: "bottomleft" }).addTo(map);
  L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>',
  }).addTo(map);

  const cluster = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 10, // まとめる範囲（px）。小さいほどまとまりにくい
    disableClusteringAtZoom: 10, // 県が見えるくらいまで拡大したら全部ばらして表示
    spiderfyOnMaxZoom: true,
  });
  map.addLayer(cluster);

  // ---- 状態 ----
  let shops = [];
  let here = null; // 現在地 {lat, lng}
  let hereMarker = null;
  const filters = new Set();
  let campaigns = {}; // キャンペーンの情報（shops.json の campaigns）
  const todayJst = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  // 期間が終わっていないキャンペーンだけ
  const activeCampaigns = (s) => (s.campaigns ?? []).filter((id) => campaigns[id] && !(campaigns[id].end && todayJst > campaigns[id].end));
  let query = "";

  // ---- Google マップへのリンク ----
  const gmapsSearch = (s) =>
    "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(`${s.name} ${s.address}`);
  const gmapsRoute = (s) =>
    `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}`;

  // 出典（複数あれば全部並べる）
  function sourcesHtml(s) {
    if (!s.sources?.length) return "";
    const links = s.sources.map((src) => `
      <a class="source-link" href="${esc(src.url)}" target="_blank" rel="noopener" title="${esc(src.name)}" aria-label="${esc(src.shortName)}">
        ${src.favicon ? `<img src="${esc(src.favicon)}" alt="${esc(src.shortName)}" width="16" height="16">` : esc(src.shortName)}
      </a>`).join("");
    return `<p class="shop-sources">${links}</p>`;
  }

  function popupHtml(s) {
    const cls = typeClass(s.cabinetType);
    const tags = [
      s.cabinetType && `<span class="tag ${cls}">${esc(TYPE_LABEL[s.cabinetType] || s.cabinetType)}</span>`,
      s.cabinets != null && `<span class="tag">${esc(s.cabinets)}台</span>`,
      s.price && `<span class="tag">${esc(s.price)}</span>`,
      s.paseli === true && `<span class="tag">PASELI ○</span>`,
      s.paseli === false && `<span class="tag">PASELI ×</span>`,
      ...activeCampaigns(s).map((id) => {
        const cp = campaigns[id];
        return `<a class="tag campaign" href="${esc(cp.url)}" target="_blank" rel="noopener" title="${esc(cp.name)}">🎁 ${esc(cp.label)}</a>`;
      }),
    ].filter(Boolean).join("");
    return `
      <p class="shop-name">${esc(s.name)}</p>
      <p class="shop-addr">${esc(s.address)}</p>
      <div class="shop-tags">${tags}</div>
      ${s.hours || s.holiday ? `<p class="shop-note">🕒 ${esc(s.hours || "―")}${s.holiday ? `（定休: ${esc(s.holiday)}）` : ""}</p>` : ""}
      ${s.access ? `<p class="shop-note">🚃 ${esc(s.access)}</p>` : ""}
      ${s.note ? `<p class="shop-note">${esc(s.note)}</p>` : ""}
      ${s.updatedAt ? `<p class="shop-meta">最終更新: ${esc(s.updatedAt)}</p>` : ""}
      ${sourcesHtml(s)}
      <div class="shop-actions">
        <a class="btn-primary" href="${gmapsSearch(s)}" target="_blank" rel="noopener">Google マップ</a>
        <a class="btn-secondary" href="${gmapsRoute(s)}" target="_blank" rel="noopener">経路</a>
      </div>`;
  }

  function makeMarker(s) {
    const icon = L.divIcon({
      className: "",
      html: `<div class="pin-wrap"><div class="pin ${typeClass(s.cabinetType)}"></div>${
        activeCampaigns(s).length ? `<span class="pin-badge" aria-hidden="true">🎁</span>` : ""
      }</div>`,
      iconSize: [26, 26],
      iconAnchor: [13, 26],
      popupAnchor: [0, -24],
    });
    return L.marker([s.lat, s.lng], { icon, title: s.name }).bindPopup(popupHtml(s));
  }

  // ---- 絞り込み ----
  function matches(s) {
    if (filters.has("paseli") && s.paseli !== true) return false;
    for (const f of filters) {
      if (f.startsWith("campaign:") && !activeCampaigns(s).includes(f.slice(9))) return false;
    }
    const typeFilters = ["ピカピカポップ君モデル", "旧筐体"].filter((t) => filters.has(t));
    if (typeFilters.length && !typeFilters.some((t) => s.cabinetType === t || s.cabinetType === "混在")) return false;
    if (query) {
      const hay = `${s.name} ${s.address} ${s.prefecture} ${s.note ?? ""}`.toLowerCase();
      if (!query.split(/\s+/).every((q) => hay.includes(q))) return false;
    }
    return true;
  }

  // 2点間の距離(km)
  function distanceKm(a, b) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  const fmtDist = (km) => (km < 1 ? `${Math.round(km * 1000)}m` : `${km.toFixed(km < 10 ? 1 : 0)}km`);

  function render() {
    const visible = shops.filter(matches);
    cluster.clearLayers();
    cluster.addLayers(visible.map((s) => s.marker));
    $("count").textContent = `${visible.length} / ${shops.length}店舗`;

    // 一覧（現在地があれば近い順）
    const sorted = here
      ? visible.map((s) => ({ s, d: distanceKm(here, s) })).sort((a, b) => a.d - b.d)
      : visible.map((s) => ({ s, d: null })).sort((a, b) => a.s.prefecture.localeCompare(b.s.prefecture, "ja") || a.s.name.localeCompare(b.s.name, "ja"));
    $("tab-list").textContent = here ? "近い順" : "店舗一覧";
    const list = $("list");
    list.innerHTML = sorted.length
      ? sorted.map(({ s, d }) => `
          <li><button data-id="${esc(s.id)}">
            <span class="row1"><i class="dot ${typeClass(s.cabinetType)}"></i>${esc(s.name)}${d != null ? `<span class="dist">${fmtDist(d)}</span>` : ""}</span>
            <span class="row2">${esc(s.address)}</span>
          </button></li>`).join("")
      : `<li class="empty">条件に合う店舗がありません</li>`;
  }

  function focusShop(id) {
    const s = shops.find((x) => x.id === id);
    if (!s) return;
    if (window.matchMedia("(max-width: 759px)").matches) setPanel(false);
    cluster.zoomToShowLayer(s.marker, () => s.marker.openPopup());
  }

  // ---- 更新履歴 ----
  const CHANGE_LABEL = { added: "追加", closed: "掲載終了", reopened: "再掲載", changed: "変更" };
  const FIELD_LABEL = {
    name: "店名", address: "住所", hours: "営業時間", holiday: "定休日",
    access: "アクセス", tel: "電話番号", paseli: "PASELI", cabinetType: "筐体",
  };
  const fmtValue = (v) => (v === true ? "○" : v === false ? "×" : v == null || v === "" ? "なし" : v);
  const fmtDate = (d) => {
    const [y, m, day] = d.split("-").map(Number);
    return `${y}年${m}月${day}日`;
  };

  function changeDetails(ch) {
    const lines = [];
    for (const [key, { from, to }] of Object.entries(ch.fields ?? {})) {
      lines.push(key === "location" ? "地図上の位置を修正" : `${FIELD_LABEL[key] ?? key}: ${fmtValue(from)} → ${fmtValue(to)}`);
    }
    if (ch.sourcesAdded?.length) lines.push(`出典を追加: ${ch.sourcesAdded.join("、")}`);
    if (ch.sourcesRemoved?.length) lines.push(`出典から消えた: ${ch.sourcesRemoved.join("、")}`);
    if (ch.campaignsAdded?.length) lines.push(`キャンペーン実施店舗に追加: ${ch.campaignsAdded.join("、")}`);
    if (ch.campaignsRemoved?.length) lines.push(`キャンペーン実施店舗から外れた: ${ch.campaignsRemoved.join("、")}`);
    return lines.map((l) => `<span class="hist-detail">${esc(l)}</span>`).join("");
  }

  function renderHistory(history) {
    const box = $("history");
    if (!history.entries?.length) {
      box.innerHTML = `<p class="empty">まだ更新履歴はありません。<br>自動取得で店舗の追加・掲載終了・変更があると、ここに記録されます。</p>`;
      return;
    }
    const order = { added: 0, reopened: 1, closed: 2, changed: 3 };
    box.innerHTML = history.entries.map((entry) => `
      <section class="hist-day">
        <h3 class="hist-date">${esc(fmtDate(entry.date))}<span>${entry.changes.length}件</span></h3>
        <ul>${[...entry.changes].sort((a, b) => order[a.type] - order[b.type] || a.prefecture.localeCompare(b.prefecture, "ja"))
          .map((ch) => {
            const onMap = ch.type !== "closed" && shops.some((s) => s.id === ch.id);
            const name = onMap
              ? `<button class="hist-name" data-id="${esc(ch.id)}">${esc(ch.name)}</button>`
              : `<span class="hist-name">${esc(ch.name)}</span>`;
            return `
              <li class="hist-item">
                <span class="hist-badge ${esc(ch.type)}">${CHANGE_LABEL[ch.type] ?? ch.type}</span>
                <div class="hist-body">${name}<span class="hist-pref">${esc(ch.prefecture)}</span>${changeDetails(ch)}</div>
              </li>`;
          }).join("")}</ul>
      </section>`).join("");
  }

  // ---- パネル ----
  function setPanel(open) {
    $("panel").hidden = !open;
    $("toggle-list").setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("panel-open", open);
  }

  function setTab(tab) {
    document.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === tab)));
    $("list").hidden = tab !== "list";
    $("history").hidden = tab !== "history";
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => setTab(t.dataset.tab)));
  $("history").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-id]");
    if (btn) focusShop(btn.dataset.id);
  });

  // ---- イベント ----
  $("search").addEventListener("input", (e) => {
    query = e.target.value.trim().toLowerCase();
    render();
  });
  const bindChip = (chip) =>
    chip.addEventListener("click", () => {
      const f = chip.dataset.filter;
      filters.has(f) ? filters.delete(f) : filters.add(f);
      chip.setAttribute("aria-pressed", String(filters.has(f)));
      render();
    });
  document.querySelectorAll(".chip").forEach(bindChip);

  // 実施中のキャンペーンの絞り込みボタンを追加する
  function addCampaignChips() {
    const box = document.querySelector(".chips");
    for (const [id, cp] of Object.entries(campaigns)) {
      if (cp.end && todayJst > cp.end) continue;
      if (!shops.some((s) => activeCampaigns(s).includes(id))) continue;
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.dataset.filter = `campaign:${id}`;
      chip.setAttribute("aria-pressed", "false");
      chip.title = cp.name;
      chip.textContent = `🎁 ${cp.label}`;
      box.appendChild(chip);
      bindChip(chip);
    }
  }
  $("toggle-list").addEventListener("click", () => setPanel($("panel").hidden));
  $("close-list").addEventListener("click", () => setPanel(false));
  $("list").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-id]");
    if (btn) focusShop(btn.dataset.id);
  });

  $("locate").addEventListener("click", () => {
    if (!navigator.geolocation) return alert("この端末では現在地を取得できません");
    $("locate").classList.add("active");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        here = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (hereMarker) hereMarker.remove();
        hereMarker = L.circleMarker([here.lat, here.lng], {
          radius: 8, color: "#fff", weight: 3, fillColor: "#3a8dff", fillOpacity: 1,
        }).addTo(map);
        map.setView([here.lat, here.lng], 13);
        render();
      },
      () => {
        $("locate").classList.remove("active");
        alert("現在地を取得できませんでした（位置情報の許可を確認してください）");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  // ---- データ読み込み ----
  fetch("shops.json", { cache: "no-cache" })
    .then((r) => r.json())
    .then((data) => {
      campaigns = data.campaigns ?? {};
      shops = data.shops.map((s) => ({ ...s, marker: makeMarker(s) }));
      addCampaignChips();
      if (data.updatedAt) {
        $("updated").textContent = "データ更新: " + new Date(data.updatedAt).toLocaleDateString("ja-JP");
      }
      render();
      return fetch("history.json", { cache: "no-cache" })
        .then((r) => (r.ok ? r.json() : { entries: [] }))
        .catch(() => ({ entries: [] }))
        .then(renderHistory);
    })
    .catch(() => {
      $("count").textContent = "データを読み込めませんでした";
    });
})();
