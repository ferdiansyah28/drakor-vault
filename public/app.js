/* =====================================================================
   DrakorVault — Interactive Frontend & Live AsianWiki Connector
   ===================================================================== */

const STORAGE_KEY = "drakorvault_cloud_db_v1";

const state = {
  mode: "local", // "local" (server.py + JSON file) | "vercel" (static + serverless AsianWiki + localStorage)
  categories: [],
  dramas: [],
  selectedCategory: "all",
  selectedType: "all",
  selectedStatus: "all",
  sortBy: "order",
  viewMode: "grid",
  searchQuery: "",
  heroDramaId: null,
  activeDetailId: null,
  draftAddExtras: null,
  syncPolling: null,
  lastAddedNote: "",
};

const el = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getCategoryMeta(catName) {
  return (
    state.categories.find((c) => c.name === catName) || {
      name: catName || "Lainnya",
      short: catName || "Lainnya",
      accent: "#dfb86c",
    }
  );
}

function getPosterSrc(drama) {
  if (drama.poster_local) return drama.poster_local;
  if (drama.poster_url) {
    if (drama.poster_url.includes("asianwiki.com/images/")) {
      return `/api/poster-proxy?url=${encodeURIComponent(drama.poster_url)}`;
    }
    return drama.poster_url;
  }
  return "";
}

function showToast(message, type = "info") {
  const wrap = el("toastContainer");
  const node = document.createElement("div");
  node.className = `toast ${type}`;
  node.textContent = message;
  wrap.appendChild(node);
  setTimeout(() => {
    node.style.opacity = "0";
    node.style.transform = "translateY(8px)";
    node.style.transition = "all 200ms ease";
    setTimeout(() => node.remove(), 220);
  }, 3400);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

/* =====================================================================
   Data Loading & Live Status (Hybrid Local + Vercel Cloud Mode)
   ===================================================================== */
function saveCloudDb() {
  try {
    const payload = {
      categories: state.categories,
      dramas: state.dramas,
      meta: { total: state.dramas.length, updated_at: new Date().toISOString(), mode: "vercel" },
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch (err) {
    showToast("Penyimpanan browser penuh. Export backup JSON disarankan.", "error");
  }
}

function makeClientId(title) {
  const maxOrder = state.dramas.reduce((m, d) => Math.max(m, Number(d.order) || 0), 0);
  const next = maxOrder + 1;
  const slug = String(title || "entry")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50) || "entry";
  let cand = `${String(next).padStart(3, "0")}-${slug}`;
  const ids = new Set(state.dramas.map((d) => d.id));
  let i = 2;
  while (ids.has(cand)) {
    cand = `${String(next).padStart(3, "0")}-${slug}-${i++}`;
  }
  return { id: cand, order: next };
}

async function loadCatalog(keepHero = true) {
  // 1. Try local Python backend first
  try {
    const res = await fetch("/api/dramas", { cache: "no-store" });
    if (res.ok) {
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const db = await res.json();
        state.mode = "local";
        state.categories = db.categories || [];
        state.dramas = db.dramas || [];
        populateCategorySelects();
        renderAll(keepHero);
        updateConnStatus(true);
        return;
      }
    }
  } catch {
    // Fallback to static Vercel mode below
  }

  // 2. Vercel / static mode: merge localStorage if present, else load /data/dramas.json
  state.mode = "vercel";
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const db = JSON.parse(saved);
      if (Array.isArray(db.dramas) && db.dramas.length) {
        state.categories = db.categories || [];
        state.dramas = db.dramas;
        populateCategorySelects();
        renderAll(keepHero);
        updateConnStatus(true);
        return;
      }
    }
  } catch {
    // Ignore corrupted storage and reload seed JSON
  }

  try {
    const seedRes = await fetch("/data/dramas.json", { cache: "no-cache" });
    if (!seedRes.ok) throw new Error(`HTTP ${seedRes.status}`);
    const db = await seedRes.json();
    state.categories = db.categories || [];
    state.dramas = db.dramas || [];
    saveCloudDb();
    populateCategorySelects();
    renderAll(keepHero);
    updateConnStatus(true);
  } catch (err) {
    updateConnStatus(false);
    showToast(`Gagal memuat data: ${err.message}`, "error");
  }
}

function updateConnStatus(online, syncing = false, syncLabel = "") {
  const dot = el("connDot");
  const label = el("connLabel");
  dot.classList.remove("offline", "syncing");
  if (!online) {
    dot.classList.add("offline");
    label.textContent = "Server Offline";
    return;
  }
  if (syncing) {
    dot.classList.add("syncing");
    label.textContent = syncLabel || "Syncing…";
    return;
  }
  const synced = state.dramas.filter((d) => d.synced).length;
  label.textContent = `AsianWiki · ${synced}/${state.dramas.length}`;
}

function populateCategorySelects() {
  const opts = state.categories
    .map((c) => `<option value="${escapeHtml(c.name)}">${escapeHtml(c.name)}</option>`)
    .join("");
  el("addCategory").innerHTML = opts;
  el("detailCategorySelect").innerHTML = opts;
}

/* =====================================================================
   Filtering & Sorting
   ===================================================================== */
function getFilteredDramas() {
  const q = state.searchQuery.trim().toLowerCase();
  let list = state.dramas.filter((d) => {
    if (state.selectedCategory !== "all" && d.category !== state.selectedCategory) return false;
    if (state.selectedType !== "all" && d.type !== state.selectedType) return false;

    if (state.selectedStatus === "favorite" && !d.favorite) return false;
    if (state.selectedStatus === "watched" && d.status !== "watched") return false;
    if (state.selectedStatus === "watching" && d.status !== "watching") return false;
    if (state.selectedStatus === "watchlist" && d.status !== "watchlist") return false;
    if (state.selectedStatus === "synced" && !d.synced) return false;
    if (state.selectedStatus === "unsynced" && d.synced) return false;

    if (q) {
      const castNames = (d.cast || []).map((c) => `${c.name} ${c.role || ""}`).join(" ");
      const hay = [
        d.title,
        d.raw_title,
        d.asianwiki_title,
        d.hangul,
        d.romanization,
        d.synopsis,
        d.category,
        d.network,
        d.director,
        d.writer,
        d.notes,
        castNames,
        (d.genres || []).join(" "),
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  switch (state.sortBy) {
    case "recent":
      list = [...list].sort((a, b) => (b.order || 0) - (a.order || 0));
      break;
    case "title":
      list = [...list].sort((a, b) => a.title.localeCompare(b.title));
      break;
    case "year-desc":
      list = [...list].sort((a, b) => (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title));
      break;
    case "year-asc":
      list = [...list].sort((a, b) => (a.year || 9999) - (b.year || 9999) || a.title.localeCompare(b.title));
      break;
    case "aw-rating":
      list = [...list].sort(
        (a, b) => (b.asianwiki_rating || 0) - (a.asianwiki_rating || 0) || a.title.localeCompare(b.title)
      );
      break;
    case "my-rating":
      list = [...list].sort(
        (a, b) => (Number(b.personal_rating) || 0) - (Number(a.personal_rating) || 0) || a.title.localeCompare(b.title)
      );
      break;
    default:
      list = [...list].sort((a, b) => (a.order || 0) - (b.order || 0));
  }
  return list;
}

/* =====================================================================
   Rendering
   ===================================================================== */
function renderAll(keepHero = true) {
  renderStats();
  renderCategoryTabs();
  renderHero(keepHero);
  renderCatalog();
  updateConnStatus(true);
}

function renderStats() {
  const total = state.dramas.length;
  const dramas = state.dramas.filter((d) => d.type !== "Film").length;
  const films = state.dramas.filter((d) => d.type === "Film").length;
  const synced = state.dramas.filter((d) => d.synced).length;
  const favs = state.dramas.filter((d) => d.favorite).length;
  const rated = state.dramas.map((d) => Number(d.personal_rating)).filter((n) => n > 0);
  const avg = rated.length ? (rated.reduce((a, b) => a + b, 0) / rated.length).toFixed(1) : "—";

  el("statTotal").textContent = total;
  el("statDramas").textContent = dramas;
  el("statFilms").textContent = films;
  el("statSynced").textContent = synced;
  el("statFavorites").textContent = favs;
  el("statAvgRating").textContent = avg;
}

function renderCategoryTabs() {
  const wrap = el("categoryTabs");
  const allActive = state.selectedCategory === "all" ? "active" : "";
  let html = `
    <button class="cat-tab ${allActive}" data-cat="all" role="tab">
      <span>Semua</span>
      <span class="cat-count">${state.dramas.length}</span>
    </button>
  `;
  for (const cat of state.categories) {
    const count = state.dramas.filter((d) => d.category === cat.name).length;
    const active = state.selectedCategory === cat.name ? "active" : "";
    html += `
      <button class="cat-tab ${active}" data-cat="${escapeHtml(cat.name)}" role="tab">
        <span class="cat-dot" style="background:${escapeHtml(cat.accent)}"></span>
        <span>${escapeHtml(cat.name)}</span>
        <span class="cat-count">${count}</span>
      </button>
    `;
  }
  wrap.innerHTML = html;
}

function pickHeroDrama(forceRandom = false) {
  const pool = state.dramas.filter((d) => (d.poster_local || d.poster_url) && d.synopsis);
  const candidates = pool.length ? pool : state.dramas;
  if (!candidates.length) return null;
  if (!forceRandom && state.heroDramaId) {
    const existing = state.dramas.find((d) => d.id === state.heroDramaId);
    if (existing) return existing;
  }
  const favPool = candidates.filter((d) => d.favorite);
  const finalPool = !forceRandom && favPool.length ? favPool : candidates;
  const pick = finalPool[Math.floor(Math.random() * finalPool.length)];
  state.heroDramaId = pick.id;
  return pick;
}

function renderHero(keepHero = true) {
  const hero = pickHeroDrama(!keepHero);
  const section = el("heroSpotlight");
  if (!hero) {
    section.hidden = true;
    return;
  }
  section.hidden = false;
  const src = getPosterSrc(hero);
  const cat = getCategoryMeta(hero.category);

  el("heroBackdrop").style.backgroundImage = src ? `url("${src}")` : "none";
  el("heroMetaBadge").textContent = `${hero.category} · ${hero.type}${hero.year ? ` · ${hero.year}` : ""}`;
  el("heroTitle").textContent = hero.title;
  el("heroHangul").textContent = [hero.hangul, hero.romanization].filter(Boolean).join(" · ");
  el("heroSynopsis").textContent =
    hero.synopsis || "Klik untuk melihat detail atau tarik poster & sinopsis otomatis dari AsianWiki.";

  const posterBox = el("heroPoster");
  posterBox.innerHTML = src
    ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(hero.title)}" />`
    : `<div class="poster-fallback" style="--card-accent-soft:${cat.accent}33">
        <span class="pf-top"><span>${escapeHtml(hero.type)}</span></span>
        <span class="pf-title">${escapeHtml(hero.title)}</span>
        <span class="pf-sub">${escapeHtml(cat.short)}</span>
      </div>`;

  const tags = [];
  if (hero.asianwiki_rating) tags.push(`<span class="hero-tag aw-score">★ AsianWiki ${hero.asianwiki_rating}/100</span>`);
  if (hero.personal_rating) tags.push(`<span class="hero-tag">Ratingku ${hero.personal_rating}/10</span>`);
  if (hero.network) tags.push(`<span class="hero-tag">${escapeHtml(hero.network)}</span>`);
  if (hero.episodes) tags.push(`<span class="hero-tag">${escapeHtml(hero.episodes)} Eps</span>`);
  else if (hero.runtime) tags.push(`<span class="hero-tag">${escapeHtml(hero.runtime)}</span>`);
  el("heroTags").innerHTML = tags.join("");

  el("heroViewBtn").onclick = () => openDetailModal(hero.id);
  posterBox.onclick = () => openDetailModal(hero.id);
}

function buildPosterMarkup(drama) {
  const src = getPosterSrc(drama);
  const cat = getCategoryMeta(drama.category);
  if (src) {
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(drama.title)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
      <div class="poster-fallback" style="display:none;--card-accent-soft:${cat.accent}38">
        <div class="pf-top"><span>${escapeHtml(drama.type)}</span><span>${escapeHtml(drama.year || "")}</span></div>
        <div class="pf-title">${escapeHtml(drama.title)}</div>
        <div class="pf-sub">${escapeHtml(cat.short)}</div>
      </div>`;
  }
  return `<div class="poster-fallback" style="--card-accent-soft:${cat.accent}38">
    <div class="pf-top"><span>${escapeHtml(drama.type)}</span><span>${escapeHtml(drama.year || "")}</span></div>
    <div class="pf-title">${escapeHtml(drama.title)}</div>
    <div class="pf-sub">${escapeHtml(cat.short)} · Belum sync</div>
  </div>`;
}

function buildDramaCard(drama) {
  const cat = getCategoryMeta(drama.category);
  const isFilm = drama.type === "Film";
  const scoreHtml = drama.personal_rating
    ? `<span class="card-score">★ ${drama.personal_rating}/10</span>`
    : drama.asianwiki_rating
      ? `<span class="card-score">${drama.asianwiki_rating}%</span>`
      : `<span>${drama.year || ""}</span>`;

  const hoverSin = drama.synopsis
    ? `<div class="card-hover-synopsis"><p>${escapeHtml(drama.synopsis)}</p></div>`
    : `<div class="card-hover-synopsis"><p>Belum ada sinopsis AsianWiki. Klik untuk sync otomatis.</p></div>`;

  return `
    <article class="drama-card" data-id="${escapeHtml(drama.id)}" tabindex="0">
      <div class="card-poster-wrap">
        <div class="card-badges-top">
          <span class="badge-type ${isFilm ? "film" : ""}">${escapeHtml(drama.type)}</span>
          <button class="card-fav-btn ${drama.favorite ? "active" : ""}" data-fav-id="${escapeHtml(drama.id)}" title="Favorit">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="${drama.favorite ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2.2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>
          </button>
        </div>
        ${buildPosterMarkup(drama)}
        ${hoverSin}
        ${drama.synced ? `<span class="card-status-dot" title="Terhubung ke AsianWiki"></span>` : ""}
      </div>
      <div class="card-body">
        <h3 class="card-title">${escapeHtml(drama.title)}</h3>
        <div class="card-meta">
          <span class="card-cat">
            <span class="cat-dot" style="background:${escapeHtml(cat.accent)}"></span>
            ${escapeHtml(cat.short)}${drama.year ? ` · ${drama.year}` : ""}
          </span>
          ${scoreHtml}
        </div>
      </div>
    </article>
  `;
}

function buildListTable(items) {
  const rows = items
    .map((d) => {
      const cat = getCategoryMeta(d.category);
      const src = getPosterSrc(d);
      const thumb = src
        ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" />`
        : escapeHtml(d.title.slice(0, 1));
      const score = d.personal_rating
        ? `<strong style="color:var(--gold-bright)">${d.personal_rating}/10</strong>`
        : d.asianwiki_rating
          ? `${d.asianwiki_rating}/100`
          : "—";
      return `
        <tr data-id="${escapeHtml(d.id)}">
          <td style="width:58px"><div class="list-thumb">${thumb}</div></td>
          <td>
            <div class="list-title-cell">
              <strong>${escapeHtml(d.title)} ${d.favorite ? "❤️" : ""}</strong>
              <span>${escapeHtml(d.hangul || "")}</span>
            </div>
          </td>
          <td class="hide-sm">
            <span class="card-cat"><span class="cat-dot" style="background:${escapeHtml(cat.accent)}"></span>${escapeHtml(cat.name)}</span>
          </td>
          <td class="hide-sm">${escapeHtml(d.type)}</td>
          <td class="hide-sm">${escapeHtml(d.year || "—")}</td>
          <td class="hide-sm">${escapeHtml(d.network || "—")}</td>
          <td>${score}</td>
          <td style="text-align:right;white-space:nowrap">
            ${d.synced ? `<span style="color:var(--teal);font-size:12px;font-weight:600">● AW</span>` : `<span style="color:var(--text-muted);font-size:12px">○ Belum</span>`}
          </td>
        </tr>`;
    })
    .join("");

  return `
    <div class="list-table-wrap">
      <table class="list-table">
        <thead>
          <tr>
            <th></th>
            <th>Judul</th>
            <th class="hide-sm">Kategori</th>
            <th class="hide-sm">Tipe</th>
            <th class="hide-sm">Tahun</th>
            <th class="hide-sm">Network</th>
            <th>Rating</th>
            <th style="text-align:right">Sync</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

function renderCatalog() {
  const container = el("catalogContainer");
  const filtered = getFilteredDramas();

  const hasFilter =
    state.selectedCategory !== "all" ||
    state.selectedType !== "all" ||
    state.selectedStatus !== "all" ||
    state.searchQuery.trim() !== "";
  el("resultSummary").textContent = `Menampilkan ${filtered.length} dari ${state.dramas.length} judul`;
  el("btnResetFilters").hidden = !hasFilter;

  if (!filtered.length) {
    container.innerHTML = `
      <div class="empty-state">
        <h3>Tidak ada drakor yang cocok</h3>
        <p>Coba ubah kata kunci pencarian atau tambahkan langsung drakor baru dari AsianWiki.</p>
        <button class="btn btn-primary" id="emptyAddBtn">+ Tambah dari AsianWiki</button>
      </div>
    `;
    const btn = el("emptyAddBtn");
    if (btn) btn.onclick = () => openAddModal(state.searchQuery);
    return;
  }

  if (state.viewMode === "list") {
    container.innerHTML = buildListTable(filtered);
  } else if (state.viewMode === "grouped") {
    let html = "";
    for (const cat of state.categories) {
      const groupItems = filtered.filter((d) => d.category === cat.name);
      if (!groupItems.length) continue;
      html += `
        <div class="group-section">
          <div class="group-header">
            <h2 class="group-title">
              <span class="cat-dot" style="background:${escapeHtml(cat.accent)};width:11px;height:11px"></span>
              ${escapeHtml(cat.name)}
            </h2>
            <span class="group-count">${groupItems.length} judul</span>
          </div>
          <div class="poster-grid">${groupItems.map(buildDramaCard).join("")}</div>
        </div>
      `;
    }
    container.innerHTML = html;
  } else {
    container.innerHTML = `<div class="poster-grid">${filtered.map(buildDramaCard).join("")}</div>`;
  }
}

/* =====================================================================
   Modals Helpers
   ===================================================================== */
function openModal(id) {
  const m = el(id);
  m.hidden = false;
  m.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
}

function closeModal(id) {
  const m = el(id);
  m.hidden = true;
  m.setAttribute("aria-hidden", "true");
  const anyOpen = [...document.querySelectorAll(".modal-backdrop")].some((n) => !n.hidden);
  if (!anyOpen) document.body.style.overflow = "";
}

/* =====================================================================
   Add New Drakor + Live AsianWiki Auto-Fill
   ===================================================================== */
function resetAddForm(prefillQuery = "") {
  state.draftAddExtras = null;
  el("addForm").reset();
  el("awSearchInput").value = prefillQuery;
  el("awResults").innerHTML = "";
  el("awResults").hidden = true;
  el("awSearchStatus").textContent =
    "Poster, sinopsis, tahun, network, episode, cast & rating akan terisi otomatis dari AsianWiki.";
  el("addPreviewPoster").innerHTML = `
    <div class="preview-placeholder">
      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
      <span>Poster AsianWiki<br/>akan muncul di sini</span>
    </div>`;
  el("addPreviewAwMeta").hidden = true;
  if (state.selectedCategory !== "all") {
    el("addCategory").value = state.selectedCategory;
  }
}

function openAddModal(prefillQuery = "") {
  resetAddForm(prefillQuery);
  openModal("addModal");
  setTimeout(() => el("awSearchInput").focus(), 60);
}

async function runAsianWikiSearch() {
  const query = el("awSearchInput").value.trim();
  if (!query) {
    el("awSearchInput").focus();
    return;
  }
  const btn = el("btnAwSearch");
  const status = el("awSearchStatus");
  const box = el("awResults");

  btn.disabled = true;
  status.textContent = "Mencari langsung di AsianWiki…";
  box.hidden = true;
  box.innerHTML = "";

  try {
    // If direct AsianWiki URL pasted, fetch immediately & auto-fill!
    if (query.toLowerCase().includes("asianwiki.com/")) {
      await fetchAndApplyToAddForm(query);
      return;
    }

    const data = await api("/api/asianwiki/search", {
      method: "POST",
      body: JSON.stringify({ query, limit: 8 }),
    });
    const results = data.results || [];
    if (!results.length) {
      status.textContent = "Tidak ditemukan di AsianWiki. Coba ejaan bahasa Inggris atau tempel URL AsianWiki langsung.";
      return;
    }
    status.textContent = `Ditemukan ${results.length} hasil di AsianWiki. Klik salah satu untuk mengisi poster & sinopsis otomatis:`;
    box.innerHTML = results
      .map((r) => {
        const thumb = r.poster_url
          ? `<img src="/api/poster-proxy?url=${encodeURIComponent(r.poster_url)}" alt="" />`
          : "AW";
        return `
          <button type="button" class="aw-hit" data-aw-url="${escapeHtml(r.url)}">
            <div class="aw-hit-thumb">${thumb}</div>
            <div class="aw-hit-body">
              <strong>${escapeHtml(r.title)}</strong>
              <span class="aw-hit-meta">${[r.type, r.year, r.rating ? `★ ${r.rating}/100` : ""].filter(Boolean).join(" · ") || "AsianWiki"}</span>
              <span class="aw-hit-snippet">${escapeHtml(r.snippet || r.url)}</span>
            </div>
          </button>`;
      })
      .join("");
    box.hidden = false;

    // Auto-select single exact hit if it already has full poster preview
    if (results.length === 1 && results[0].poster_url) {
      await fetchAndApplyToAddForm(results[0].url);
    }
  } catch (err) {
    status.textContent = `Error: ${err.message}`;
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
  }
}

async function fetchAndApplyToAddForm(url) {
  const status = el("awSearchStatus");
  status.textContent = "Mengambil poster, sinopsis, cast & metadata dari AsianWiki…";
  try {
    const info = await api("/api/asianwiki/fetch", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
    state.draftAddExtras = info;

    el("addTitle").value = info.title || info.asianwiki_title || "";
    el("addType").value = info.type === "Film" ? "Film" : "Drama";
    el("addYear").value = info.year || "";
    el("addNetwork").value = info.network || "";
    el("addEpisodes").value = info.episodes || info.runtime || "";
    el("addSynopsis").value = info.synopsis || "";
    el("addAwUrl").value = info.asianwiki_url || url;
    el("addPosterUrl").value = info.poster_url || "";
    if (info.suggested_category) {
      el("addCategory").value = info.suggested_category;
    }

    if (info.poster_url) {
      const proxied = `/api/poster-proxy?url=${encodeURIComponent(info.poster_url)}`;
      el("addPreviewPoster").innerHTML = `<img src="${escapeHtml(proxied)}" alt="${escapeHtml(info.title || "")}" />`;
    }
    const metaParts = [];
    if (info.hangul) metaParts.push(info.hangul);
    if (info.asianwiki_rating) metaParts.push(`Rating AW: ${info.asianwiki_rating}/100`);
    if (info.director) metaParts.push(`Sutradara: ${info.director}`);
    if (info.cast && info.cast.length) {
      metaParts.push(`Cast: ${info.cast.slice(0, 4).map((c) => c.name).join(", ")}`);
    }
    if (metaParts.length) {
      el("addPreviewAwMeta").innerHTML = metaParts.map((m) => escapeHtml(m)).join("<br/>");
      el("addPreviewAwMeta").hidden = false;
    }
    status.textContent = `✓ Data "${info.asianwiki_title || info.title}" berhasil ditarik dari AsianWiki! Tinggal cek & simpan.`;
    showToast(`Auto-fill AsianWiki berhasil: ${info.title}`, "success");
  } catch (err) {
    status.textContent = `Gagal mengambil halaman AsianWiki: ${err.message}`;
    showToast(err.message, "error");
  }
}

async function handleSaveNewDrama(e) {
  e.preventDefault();
  const btn = el("btnSaveDrama");
  const extra = state.draftAddExtras || {};
  const ratingRaw = el("addPersonalRating").value.trim();

  const payload = {
    title: el("addTitle").value.trim(),
    category: el("addCategory").value,
    type: el("addType").value,
    year: el("addYear").value ? Number(el("addYear").value) : null,
    status: el("addStatus").value,
    network: el("addNetwork").value.trim(),
    episodes: el("addType").value === "Film" ? "" : el("addEpisodes").value.trim(),
    runtime: el("addType").value === "Film" ? el("addEpisodes").value.trim() : extra.runtime || "",
    personal_rating: ratingRaw ? Number(ratingRaw) : null,
    synopsis: el("addSynopsis").value.trim(),
    asianwiki_url: el("addAwUrl").value.trim(),
    poster_url: el("addPosterUrl").value.trim(),
    notes: el("addNotes").value.trim(),
    favorite: el("addFavorite").checked,
    asianwiki_title: extra.asianwiki_title || "",
    hangul: extra.hangul || "",
    romanization: extra.romanization || "",
    release_date: extra.release_date || "",
    director: extra.director || "",
    writer: extra.writer || "",
    country: extra.country || "South Korea",
    asianwiki_rating: extra.asianwiki_rating ?? null,
    asianwiki_votes: extra.asianwiki_votes ?? null,
    cast: extra.cast || [],
    genres: extra.genres || [],
    auto_fetch: !el("addSynopsis").value.trim() || !el("addPosterUrl").value.trim(),
  };

  btn.disabled = true;
  btn.textContent = "Menyimpan…";
  try {
    let created;
    if (state.mode === "local") {
      created = await api("/api/dramas", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    } else {
      let info = null;
      if (payload.auto_fetch && (payload.asianwiki_url || payload.title)) {
        try {
          info = await api("/api/asianwiki/fetch", {
            method: "POST",
            body: JSON.stringify({ url: payload.asianwiki_url || payload.title }),
          });
        } catch {
          info = null;
        }
      }
      const { id, order } = makeClientId(payload.title || (info && info.title) || "entry");
      created = {
        ...payload,
        id,
        order,
        raw_title: payload.title,
        poster_local: "",
        poster_url: (info && info.poster_url) || payload.poster_url || "",
        synopsis: (info && info.synopsis) || payload.synopsis || "",
        asianwiki_url: (info && info.asianwiki_url) || payload.asianwiki_url || "",
        asianwiki_title: (info && info.asianwiki_title) || payload.asianwiki_title || "",
        hangul: (info && info.hangul) || payload.hangul || "",
        romanization: (info && info.romanization) || payload.romanization || "",
        year: payload.year ?? (info && info.year) ?? null,
        network: payload.network || (info && info.network) || "",
        episodes: payload.episodes || (info && info.episodes) || "",
        runtime: payload.runtime || (info && info.runtime) || "",
        director: payload.director || (info && info.director) || "",
        writer: payload.writer || (info && info.writer) || "",
        asianwiki_rating: payload.asianwiki_rating ?? (info && info.asianwiki_rating) ?? null,
        asianwiki_votes: payload.asianwiki_votes ?? (info && info.asianwiki_votes) ?? null,
        cast: payload.cast && payload.cast.length ? payload.cast : (info && info.cast) || [],
        genres: payload.genres && payload.genres.length ? payload.genres : (info && info.genres) || [],
        synced: Boolean(payload.asianwiki_url || (info && info.asianwiki_url) || payload.poster_url || payload.synopsis),
        synced_at: new Date().toISOString(),
        watched_date: new Date().toISOString().slice(0, 10),
        created_at: new Date().toISOString(),
      };
    }
    state.dramas.push(created);
    if (state.mode === "vercel") saveCloudDb();
    state.sortBy = "recent";
    el("sortBy").value = "recent";
    renderAll(true);
    closeModal("addModal");
    showToast(`"${created.title}" ditambahkan ke ${created.category}!`, "success");
  } catch (err) {
    showToast(`Gagal menyimpan: ${err.message}`, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Simpan ke Koleksi";
  }
}

/* =====================================================================
   Detail Inspector Modal
   ===================================================================== */
function openDetailModal(dramaId) {
  const drama = state.dramas.find((d) => d.id === dramaId);
  if (!drama) return;
  state.activeDetailId = drama.id;

  const src = getPosterSrc(drama);
  const cat = getCategoryMeta(drama.category);

  el("detailBackdrop").style.backgroundImage = src ? `url("${src}")` : "none";
  el("detailPoster").innerHTML = src
    ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(drama.title)}" />`
    : `<div class="poster-fallback" style="--card-accent-soft:${cat.accent}38">
        <div class="pf-top"><span>${escapeHtml(drama.type)}</span></div>
        <div class="pf-title">${escapeHtml(drama.title)}</div>
        <div class="pf-sub">${escapeHtml(cat.short)}</div>
      </div>`;

  const awLink = el("detailAwLink");
  if (drama.asianwiki_url) {
    awLink.href = drama.asianwiki_url;
    awLink.hidden = false;
  } else {
    awLink.hidden = true;
  }

  el("detailManualSync").hidden = !(!drama.synced);
  el("detailManualUrl").value = drama.asianwiki_url || "";

  const badges = [
    `<span class="detail-badge"><span class="cat-dot" style="background:${escapeHtml(cat.accent)}"></span>${escapeHtml(drama.category)}</span>`,
    `<span class="detail-badge">${escapeHtml(drama.type)}</span>`,
  ];
  if (drama.year) badges.push(`<span class="detail-badge">${drama.year}</span>`);
  if (drama.network) badges.push(`<span class="detail-badge">${escapeHtml(drama.network)}</span>`);
  (drama.genres || []).slice(0, 4).forEach((g) => badges.push(`<span class="detail-badge">${escapeHtml(g)}</span>`));
  el("detailBadges").innerHTML = badges.join("");

  el("detailTitle").textContent = drama.title;
  el("detailSubtitle").textContent = [drama.hangul, drama.romanization].filter(Boolean).join(" · ");

  if (drama.asianwiki_rating) {
    el("detailAwRatingBox").hidden = false;
    el("detailAwRatingVal").textContent = `${drama.asianwiki_rating}/100`;
  } else {
    el("detailAwRatingBox").hidden = true;
  }

  const favBtn = el("detailFavBtn");
  favBtn.classList.toggle("active", Boolean(drama.favorite));
  el("detailStatusSelect").value = drama.status || "watched";
  el("rewatchCount").textContent = `${drama.rewatch_count || 0}×`;
  renderRatingPills(drama.personal_rating);

  el("detailSynopsis").textContent =
    drama.synopsis ||
    "Belum ada sinopsis dari AsianWiki untuk judul ini. Klik 'Refresh dari AsianWiki' atau tempel URL halaman AsianWiki di bawah poster.";

  const metaItems = [];
  if (drama.release_date) metaItems.push(["Tanggal Rilis", drama.release_date]);
  if (drama.episodes) metaItems.push(["Episode", drama.episodes]);
  if (drama.runtime) metaItems.push(["Durasi", drama.runtime]);
  if (drama.director) metaItems.push(["Sutradara", drama.director]);
  if (drama.writer) metaItems.push(["Penulis", drama.writer]);
  if (drama.asianwiki_votes) metaItems.push(["Votes AsianWiki", Number(drama.asianwiki_votes).toLocaleString("id-ID")]);
  el("detailMetaGrid").innerHTML = metaItems
    .map(
      ([lbl, val]) => `
      <div class="meta-item">
        <span class="meta-item-label">${escapeHtml(lbl)}</span>
        <span class="meta-item-value">${escapeHtml(val)}</span>
      </div>`
    )
    .join("");

  const castSec = el("detailCastSection");
  if (drama.cast && drama.cast.length) {
    el("detailCastChips").innerHTML = drama.cast
      .map(
        (c) => `<span class="cast-chip">${escapeHtml(c.name)}${c.role ? `<span>· ${escapeHtml(c.role)}</span>` : ""}</span>`
      )
      .join("");
    castSec.hidden = false;
  } else {
    castSec.hidden = true;
  }

  el("detailCategorySelect").value = drama.category;
  el("detailNotes").value = drama.notes || "";
  el("detailSaveIndicator").textContent = "";

  openModal("detailModal");
}

function renderRatingPills(current) {
  const wrap = el("detailRatingPills");
  let html = "";
  for (let i = 1; i <= 10; i++) {
    const active = Number(current) === i ? "active" : "";
    html += `<button type="button" class="rating-pill ${active}" data-rate="${i}">${i}</button>`;
  }
  html += `<button type="button" class="rating-pill" data-rate="clear" title="Hapus rating">×</button>`;
  wrap.innerHTML = html;
}

async function updateDrama(id, patch, silent = false) {
  let updated;
  if (state.mode === "local") {
    updated = await api(`/api/dramas/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(patch),
    });
    const idx = state.dramas.findIndex((d) => d.id === id);
    if (idx >= 0) state.dramas[idx] = updated;
  } else {
    const idx = state.dramas.findIndex((d) => d.id === id);
    if (idx < 0) throw new Error("Drama tidak ditemukan.");
    updated = { ...state.dramas[idx], ...patch, updated_at: new Date().toISOString() };
    state.dramas[idx] = updated;
    saveCloudDb();
  }
  renderAll(true);
  if (!silent) showToast("Perubahan tersimpan.", "success");
  return updated;
}

async function resyncActiveDrama(manualUrl = "") {
  const id = state.activeDetailId;
  if (!id) return;
  const btn = el("detailResyncBtn");
  btn.disabled = true;
  btn.textContent = "Menghubungi AsianWiki…";
  try {
    let updated;
    if (state.mode === "local") {
      updated = await api(`/api/dramas/${encodeURIComponent(id)}/sync`, {
        method: "POST",
        body: JSON.stringify({ url: manualUrl }),
      });
    } else {
      const current = state.dramas.find((d) => d.id === id);
      if (!current) throw new Error("Drama tidak ditemukan.");
      const targetUrl = manualUrl || current.asianwiki_url || current.title;
      const info = await api("/api/asianwiki/fetch", {
        method: "POST",
        body: JSON.stringify({ url: targetUrl }),
      });
      updated = {
        ...current,
        asianwiki_url: info.asianwiki_url || current.asianwiki_url,
        asianwiki_title: info.asianwiki_title || current.asianwiki_title,
        poster_url: info.poster_url || current.poster_url,
        synopsis: info.synopsis || current.synopsis,
        hangul: info.hangul || current.hangul,
        romanization: info.romanization || current.romanization,
        year: info.year ?? current.year,
        release_date: info.release_date || current.release_date,
        network: info.network || current.network,
        episodes: info.episodes || current.episodes,
        runtime: info.runtime || current.runtime,
        director: info.director || current.director,
        writer: info.writer || current.writer,
        asianwiki_rating: info.asianwiki_rating ?? current.asianwiki_rating,
        asianwiki_votes: info.asianwiki_votes ?? current.asianwiki_votes,
        cast: info.cast && info.cast.length ? info.cast : current.cast,
        genres: info.genres && info.genres.length ? info.genres : current.genres,
        synced: true,
        synced_at: new Date().toISOString(),
      };
    }
    const idx = state.dramas.findIndex((d) => d.id === id);
    if (idx >= 0) state.dramas[idx] = updated;
    if (state.mode === "vercel") saveCloudDb();
    renderAll(true);
    openDetailModal(id);
    showToast(`Berhasil sinkron dari AsianWiki: ${updated.asianwiki_title || updated.title}`, "success");
  } catch (err) {
    el("detailManualSync").hidden = false;
    showToast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg> Refresh dari AsianWiki`;
  }
}

/* =====================================================================
   Sync & Backup Modal
   ===================================================================== */
function openSyncModal() {
  const total = state.dramas.length;
  const synced = state.dramas.filter((d) => d.synced);
  const missing = state.dramas.filter((d) => !d.synced);

  el("syncSummaryBox").innerHTML = `
    <div class="sync-stat"><strong>${total}</strong><span>Total Judul</span></div>
    <div class="sync-stat"><strong style="color:var(--teal)">${synced.length}</strong><span>Tersinkron AsianWiki</span></div>
    <div class="sync-stat"><strong style="color:var(--gold)">${missing.length}</strong><span>Belum Terhubung</span></div>
  `;

  const note = el("modeNote");
  const isVercel = state.mode === "vercel";
  if (isVercel) {
    note.innerHTML = "<strong>Mode Vercel Aktif:</strong> Semua tambahan drakor baru, rating, favorit & catatan otomatis tersimpan di <em>browser ini</em> (localStorage). Gunakan <strong>Export Backup JSON</strong> kalau mau pindah device atau simpan cadangan!";
    note.hidden = false;
    el("btnSyncMissing").hidden = true;
    el("btnResetCloud").hidden = false;
  } else {
    note.hidden = true;
    el("btnSyncMissing").hidden = false;
    el("btnResetCloud").hidden = true;
  }

  const sec = el("unmatchedSection");
  if (missing.length) {
    el("unmatchedCount").textContent = missing.length;
    el("unmatchedList").innerHTML = missing
      .map(
        (d) => `
      <li class="unmatched-item">
        <div>
          <strong>${escapeHtml(d.title)}</strong>
          <small>${escapeHtml(d.category)} · ${escapeHtml(d.type)}</small>
        </div>
        <button class="btn btn-ghost btn-sm" data-fix-id="${escapeHtml(d.id)}">Isi URL / Cari</button>
      </li>`
      )
      .join("");
    sec.hidden = false;
  } else {
    sec.hidden = true;
  }

  openModal("syncModal");
}

function exportBackupJson() {
  if (state.mode === "local") {
    window.location.href = "/api/export";
    return;
  }
  const payload = JSON.stringify(
    {
      categories: state.categories,
      dramas: state.dramas,
      meta: { total: state.dramas.length, source: "AsianWiki", exported_at: new Date().toISOString() },
    },
    null,
    2
  );
  const blob = new Blob([payload], { type: "application/json;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "drakor-vault-backup.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  showToast("Backup JSON berhasil diunduh!", "success");
}

async function startBatchSync() {
  if (state.mode !== "local") {
    showToast("Sync massal hanya tersedia di mode lokal (start.bat).", "info");
    return;
  }
  try {
    await api("/api/sync-missing", { method: "POST", body: JSON.stringify({ only_missing: true }) });
    closeModal("syncModal");
    startSyncPolling();
    showToast("Sinkronisasi latar belakang dimulai…", "info");
  } catch (err) {
    showToast(`Gagal memulai sync: ${err.message}`, "error");
  }
}

function startSyncPolling() {
  if (state.mode !== "local") return;
  if (state.syncPolling) clearInterval(state.syncPolling);
  const banner = el("syncBanner");
  const bar = el("syncProgressBar");
  const text = el("syncBannerText");

  const poll = async () => {
    try {
      const s = await api("/api/sync-status");
      if (s.running) {
        banner.hidden = false;
        const pct = s.total ? Math.round((s.done / s.total) * 100) : 0;
        bar.style.width = `${pct}%`;
        text.textContent = `Menyinkronkan (${s.done}/${s.total}): ${s.current_title || "…"} — ${s.succeeded} sukses`;
        updateConnStatus(true, true, `Sync ${s.done}/${s.total}`);
      } else {
        clearInterval(state.syncPolling);
        state.syncPolling = null;
        if (!banner.hidden) {
          banner.hidden = true;
          await loadCatalog(true);
          showToast(s.message || "Sinkronisasi selesai!", s.stopped_reason ? "error" : "success");
        }
      }
    } catch {
      clearInterval(state.syncPolling);
      state.syncPolling = null;
    }
  };
  poll();
  state.syncPolling = setInterval(poll, 1600);
}

/* =====================================================================
   Event Binding
   ===================================================================== */
function bindEvents() {
  // Brand reset
  el("brandHome").addEventListener("click", (e) => {
    e.preventDefault();
    resetFilters();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  // Topbar buttons
  el("btnOpenAdd").addEventListener("click", () => openAddModal(""));
  el("btnOpenSync").addEventListener("click", openSyncModal);
  el("btnSurprise").addEventListener("click", () => {
    const pool = getFilteredDramas().length ? getFilteredDramas() : state.dramas;
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    openDetailModal(pick.id);
  });
  el("heroShuffleBtn").addEventListener("click", () => renderHero(false));

  // Category tabs
  el("categoryTabs").addEventListener("click", (e) => {
    const tab = e.target.closest(".cat-tab");
    if (!tab) return;
    state.selectedCategory = tab.dataset.cat;
    renderCategoryTabs();
    renderCatalog();
  });

  // Search
  const searchInput = el("searchInput");
  searchInput.addEventListener("input", () => {
    state.searchQuery = searchInput.value;
    el("searchClear").hidden = !state.searchQuery;
    renderCatalog();
  });
  el("searchClear").addEventListener("click", () => {
    searchInput.value = "";
    state.searchQuery = "";
    el("searchClear").hidden = true;
    renderCatalog();
    searchInput.focus();
  });

  // Filters & sort
  el("filterType").addEventListener("change", (e) => {
    state.selectedType = e.target.value;
    renderCatalog();
  });
  el("filterStatus").addEventListener("change", (e) => {
    state.selectedStatus = e.target.value;
    renderCatalog();
  });
  el("sortBy").addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    renderCatalog();
  });
  el("btnResetFilters").addEventListener("click", resetFilters);

  // View switch
  document.querySelectorAll(".view-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".view-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.viewMode = btn.dataset.view;
      renderCatalog();
    });
  });

  // Catalog click delegation (cards, fav toggle, list rows)
  el("catalogContainer").addEventListener("click", async (e) => {
    const favBtn = e.target.closest(".card-fav-btn");
    if (favBtn) {
      e.stopPropagation();
      const id = favBtn.dataset.favId;
      const drama = state.dramas.find((d) => d.id === id);
      if (drama) {
        try {
          await updateDrama(id, { favorite: !drama.favorite }, true);
          showToast(!drama.favorite ? `♥ ${drama.title} masuk Favorit` : `Dihapus dari Favorit`, "info");
        } catch (err) {
          showToast(err.message, "error");
        }
      }
      return;
    }
    const card = e.target.closest("[data-id]");
    if (card) openDetailModal(card.dataset.id);
  });

  el("catalogContainer").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.classList.contains("drama-card")) {
      openDetailModal(e.target.dataset.id);
    }
  });

  // Close modals
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll(".modal-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => {
      if (e.target === bd) closeModal(bd.id);
    });
  });

  // Add modal AsianWiki search
  el("btnAwSearch").addEventListener("click", runAsianWikiSearch);
  el("awSearchInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runAsianWikiSearch();
    }
  });
  el("awResults").addEventListener("click", (e) => {
    const hit = e.target.closest(".aw-hit");
    if (hit && hit.dataset.awUrl) fetchAndApplyToAddForm(hit.dataset.awUrl);
  });
  el("addForm").addEventListener("submit", handleSaveNewDrama);

  // Detail modal interactive actions
  el("detailFavBtn").addEventListener("click", async () => {
    const d = state.dramas.find((x) => x.id === state.activeDetailId);
    if (!d) return;
    const updated = await updateDrama(d.id, { favorite: !d.favorite }, true);
    el("detailFavBtn").classList.toggle("active", Boolean(updated.favorite));
  });

  el("detailStatusSelect").addEventListener("change", async (e) => {
    if (!state.activeDetailId) return;
    await updateDrama(state.activeDetailId, { status: e.target.value }, true);
    el("detailSaveIndicator").textContent = "Status tersimpan ✓";
  });

  el("rewatchMinus").addEventListener("click", async () => {
    const d = state.dramas.find((x) => x.id === state.activeDetailId);
    if (!d) return;
    const next = Math.max(0, (d.rewatch_count || 0) - 1);
    await updateDrama(d.id, { rewatch_count: next }, true);
    el("rewatchCount").textContent = `${next}×`;
  });

  el("rewatchPlus").addEventListener("click", async () => {
    const d = state.dramas.find((x) => x.id === state.activeDetailId);
    if (!d) return;
    const next = (d.rewatch_count || 0) + 1;
    await updateDrama(d.id, { rewatch_count: next }, true);
    el("rewatchCount").textContent = `${next}×`;
  });

  el("detailRatingPills").addEventListener("click", async (e) => {
    const pill = e.target.closest(".rating-pill");
    if (!pill || !state.activeDetailId) return;
    const rate = pill.dataset.rate === "clear" ? null : Number(pill.dataset.rate);
    await updateDrama(state.activeDetailId, { personal_rating: rate }, true);
    renderRatingPills(rate);
    el("detailSaveIndicator").textContent = "Rating tersimpan ✓";
  });

  el("detailSaveBtn").addEventListener("click", async () => {
    if (!state.activeDetailId) return;
    await updateDrama(state.activeDetailId, {
      category: el("detailCategorySelect").value,
      notes: el("detailNotes").value.trim(),
    });
    el("detailSaveIndicator").textContent = "Tersimpan ✓";
  });

  el("detailDeleteBtn").addEventListener("click", async () => {
    const d = state.dramas.find((x) => x.id === state.activeDetailId);
    if (!d) return;
    if (!confirm(`Hapus "${d.title}" dari koleksimu?`)) return;
    try {
      if (state.mode === "local") {
        await api(`/api/dramas/${encodeURIComponent(d.id)}`, { method: "DELETE" });
      }
      state.dramas = state.dramas.filter((x) => x.id !== d.id);
      if (state.mode === "vercel") saveCloudDb();
      closeModal("detailModal");
      renderAll(true);
      showToast(`"${d.title}" dihapus.`, "info");
    } catch (err) {
      showToast(err.message, "error");
    }
  });

  el("detailResyncBtn").addEventListener("click", () => resyncActiveDrama(""));
  el("detailManualSyncGo").addEventListener("click", () => {
    const url = el("detailManualUrl").value.trim();
    if (url) resyncActiveDrama(url);
  });

  // Sync modal
  el("btnSyncMissing").addEventListener("click", startBatchSync);
  el("btnExportJson").addEventListener("click", exportBackupJson);
  el("btnResetCloud").addEventListener("click", async () => {
    if (!confirm("Reset semua perubahan lokal di browser kembali ke 191 judul bawaan?")) return;
    localStorage.removeItem(STORAGE_KEY);
    closeModal("syncModal");
    await loadCatalog(false);
    showToast("Koleksi direset ke data bawaan.", "info");
  });
  el("unmatchedList").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-fix-id]");
    if (!btn) return;
    closeModal("syncModal");
    openDetailModal(btn.dataset.fixId);
    el("detailManualSync").hidden = false;
    el("detailManualUrl").focus();
  });

  el("importJsonInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed.dramas)) throw new Error("Format backup tidak valid.");
      if (state.mode === "local") {
        const res = await api("/api/import", { method: "POST", body: JSON.stringify(parsed) });
        closeModal("syncModal");
        await loadCatalog(false);
        showToast(`Backup berhasil diimpor (${res.total} judul)!`, "success");
      } else {
        state.categories = Array.isArray(parsed.categories) && parsed.categories.length ? parsed.categories : state.categories;
        state.dramas = parsed.dramas;
        saveCloudDb();
        closeModal("syncModal");
        renderAll(false);
        showToast(`Backup berhasil diimpor (${state.dramas.length} judul)!`, "success");
      }
    } catch (err) {
      showToast(`Import gagal: ${err.message}`, "error");
    } finally {
      e.target.value = "";
    }
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      ["addModal", "detailModal", "syncModal"].forEach((id) => {
        if (!el(id).hidden) closeModal(id);
      });
      return;
    }
    const inInput = ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
    if (inInput) return;
    if (e.key === "/") {
      e.preventDefault();
      el("searchInput").focus();
    } else if (e.key.toLowerCase() === "n") {
      e.preventDefault();
      openAddModal("");
    }
  });
}

function resetFilters() {
  state.selectedCategory = "all";
  state.selectedType = "all";
  state.selectedStatus = "all";
  state.sortBy = "order";
  state.searchQuery = "";
  el("searchInput").value = "";
  el("searchClear").hidden = true;
  el("filterType").value = "all";
  el("filterStatus").value = "all";
  el("sortBy").value = "order";
  renderCategoryTabs();
  renderCatalog();
}

// Init
bindEvents();
loadCatalog(false);
startSyncPolling();
