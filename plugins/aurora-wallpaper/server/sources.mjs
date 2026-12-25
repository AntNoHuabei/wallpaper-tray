import fs from "node:fs";
import path from "node:path";
import {
  ALL_SOURCES,
  ONLINE_SOURCES,
  MAX_ONLINE_CACHE,
  MAX_ONLINE_THUMBS,
  ensureDir,
  normalizeId,
  safeFileKey,
  readJsonSafe,
  writeJsonAtomic,
  pruneOnlineCache,
  pruneOnlineThumbs
} from "./store.mjs";

const INDEX_TTL_MS = {
  chromecast: 7 * 24 * 60 * 60 * 1000,
  bing: 12 * 60 * 60 * 1000,
  wikimedia: 7 * 24 * 60 * 60 * 1000
};

const SOURCE_LABELS = {
  we: "Wallpaper Engine",
  chromecast: "Chromecast 4K",
  bing: "Bing 4K",
  wikimedia: "Wikimedia",
  custom: "\u672C\u5730\u6536\u85CF"
};

const CUSTOM_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".bmp"]);
const MAX_THEME_BYTES = 3800000;

function sanitizeTitleForFilename(title) {
  const clean = String(title || "wallpaper")
    .replace(/[^\w\-\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return clean || "wallpaper";
}

export function createSourceManager({ pluginRoot, dataDir, media }) {
  const assetsDir = path.join(pluginRoot, "assets");
  const onlineAssetsDir = path.join(assetsDir, "online");
  const customAssetsDir = path.join(assetsDir, "custom");
  const customReadyDir = path.join(customAssetsDir, "_ready");
  const thumbsDir = path.join(pluginRoot, "thumbs");
  const onlineThumbsDir = path.join(thumbsDir, "online");
  const customThumbsDir = path.join(thumbsDir, "custom");
  const indexesDir = path.join(dataDir, "indexes");
  const weCatalogFile = path.join(assetsDir, "catalog.json");
  const onlineCacheMetaFile = path.join(dataDir, "online-cache-meta.json");
  const customMetaFile = path.join(dataDir, "custom-meta.json");

  ensureDir(assetsDir);
  ensureDir(onlineAssetsDir);
  ensureDir(customAssetsDir);
  ensureDir(thumbsDir);
  ensureDir(onlineThumbsDir);
  ensureDir(customThumbsDir);
  ensureDir(indexesDir);

  let activeRefreshPromise = null;
  let lastSyncErrors = {};

  function loadOnlineCacheMeta() {
    const raw = readJsonSafe(onlineCacheMetaFile, {});
    return raw && typeof raw === "object" ? raw : {};
  }

  function saveOnlineCacheMeta(meta) {
    writeJsonAtomic(onlineCacheMetaFile, meta);
  }

  function loadCustomMeta() {
    const raw = readJsonSafe(customMetaFile, {});
    return raw && typeof raw === "object" ? raw : {};
  }

  function saveCustomMeta(meta) {
    writeJsonAtomic(customMetaFile, meta);
  }

  function loadWeItems() {
    const parsed = readJsonSafe(weCatalogFile, null);
    if (!parsed || !Array.isArray(parsed.wallpapers)) return [];
    const items = [];
    for (const w of parsed.wallpapers) {
      if (!w || !w.id || !w.asset) continue;
      const absAsset = path.join(pluginRoot, w.asset);
      if (!fs.existsSync(absAsset)) continue;
      items.push({
        id: normalizeId(String(w.id)),
        rawId: String(w.id),
        source: "we",
        sourceLabel: SOURCE_LABELS.we,
        title: String(w.title || w.id),
        detail: w.sourceTex || "",
        asset: w.asset.replace(/\\/g, "/"),
        thumb: (w.thumb || `thumbs/wp_${w.id}.jpg`).replace(/\\/g, "/"),
        width: w.width || 0,
        height: w.height || 0,
        sizeBytes: w.sizeBytes || 0,
        palette: w.palette || null,
        ready: true,
        cached: true
      });
    }
    return items;
  }

  function loadCustomItemsSync() {
    ensureDir(customAssetsDir);
    const meta = loadCustomMeta();
    const items = [];
    const files = fs
      .readdirSync(customAssetsDir)
      .filter((name) => {
        const ext = path.extname(name).toLowerCase();
        if (!CUSTOM_EXTS.has(ext)) return false;
        const fp = path.join(customAssetsDir, name);
        try {
          return fs.statSync(fp).isFile();
        } catch {
          return false;
        }
      })
      .sort((a, b) => a.localeCompare(b));

    for (const name of files) {
      const absPath = path.join(customAssetsDir, name);
      const st = fs.statSync(absPath);
      const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
      const id = `custom:${name}`;
      const fileKey = safeFileKey(id);
      const thumbRel = `thumbs/custom/${fileKey}.jpg`;
      const ext = path.extname(name).toLowerCase();
      const needsReadyCopy = ext === ".bmp" || st.size > MAX_THEME_BYTES;
      const readyRel = needsReadyCopy ? `assets/custom/_ready/${fileKey}.jpg` : `assets/custom/${name}`;
      const entry = meta[name];
      const hasThumb = fs.existsSync(path.join(pluginRoot, thumbRel));
      const hasAsset = fs.existsSync(path.join(pluginRoot, readyRel));

      items.push({
        id,
        fileName: name,
        source: "custom",
        sourceLabel: SOURCE_LABELS.custom,
        title: path.basename(name, ext).replace(/^fav_/, "").replace(/_/g, " "),
        detail: entry?.originTitle || name,
        originId: entry?.originId || "",
        asset: hasAsset ? readyRel : `assets/custom/${name}`,
        thumb: thumbRel,
        width: entry?.sig === sig ? entry.width || 0 : 0,
        height: entry?.sig === sig ? entry.height || 0 : 0,
        sizeBytes: entry?.sig === sig ? entry.sizeBytes || st.size : st.size,
        palette: entry?.sig === sig ? entry.palette || null : null,
        ready: !needsReadyCopy || hasAsset,
        needsProcess: !entry || entry.sig !== sig || !hasThumb || (needsReadyCopy && !hasAsset),
        cached: true
      });
    }
    return items;
  }

  async function processPendingCustomItems() {
    const items = loadCustomItemsSync();
    const pending = items.filter((w) => w.needsProcess);
    if (pending.length === 0) return items;

    const meta = loadCustomMeta();
    let changed = false;
    for (const item of pending) {
      const absIn = path.join(customAssetsDir, item.fileName);
      if (!fs.existsSync(absIn)) continue;
      const st = fs.statSync(absIn);
      const sig = `${Math.floor(st.mtimeMs)}:${st.size}`;
      const ext = path.extname(item.fileName).toLowerCase();
      const needsReadyCopy = ext === ".bmp" || st.size > MAX_THEME_BYTES;
      const fileKey = safeFileKey(item.id);
      const outThumb = path.join(customThumbsDir, `${fileKey}.jpg`);
      const outAsset = needsReadyCopy ? path.join(customReadyDir, `${fileKey}.jpg`) : "";

      try {
        const r = await media.processLocalImage(absIn, outThumb, outAsset);
        if (r?.ok) {
          meta[item.fileName] = {
            ...(meta[item.fileName] || {}),
            sig,
            width: r.width || 0,
            height: r.height || 0,
            sizeBytes: r.sizeBytes || st.size,
            palette: r.palette || null
          };
          changed = true;
        }
      } catch {}
    }
    if (changed) saveCustomMeta(meta);
    return loadCustomItemsSync();
  }

  function loadOnlineItems(customItems) {
    const cacheMeta = loadOnlineCacheMeta();
    const favoritedOriginIds = new Set(customItems.map((c) => c.originId).filter(Boolean));
    const result = [];

    for (const src of ONLINE_SOURCES) {
      const idxPath = path.join(indexesDir, `${src}.json`);
      const doc = readJsonSafe(idxPath, null);
      if (!doc || !Array.isArray(doc.items)) continue;
      for (const raw of doc.items) {
        if (!raw || !raw.id || !raw.fullUrl) continue;
        const cachedEntry = cacheMeta[raw.id];
        const absCached = cachedEntry?.fileName
          ? path.join(onlineAssetsDir, cachedEntry.fileName)
          : "";
        const isCached = Boolean(absCached && fs.existsSync(absCached));
        const fileKey = safeFileKey(raw.id);

        result.push({
          id: raw.id,
          source: src,
          sourceLabel: raw.sourceLabel || SOURCE_LABELS[src],
          title: String(raw.title || raw.id),
          detail: String(raw.detail || ""),
          fullUrl: String(raw.fullUrl),
          thumbUrl: String(raw.thumbUrl || raw.fullUrl),
          asset: isCached ? `assets/online/${cachedEntry.fileName}` : "",
          thumb: `thumbs/online/${fileKey}.jpg`,
          width: isCached ? cachedEntry.width || 0 : 0,
          height: isCached ? cachedEntry.height || 0 : 0,
          sizeBytes: isCached ? cachedEntry.sizeBytes || 0 : 0,
          palette: isCached ? cachedEntry.palette || null : null,
          lastUsedAt: isCached ? cachedEntry.lastUsedAt || 0 : 0,
          ready: isCached,
          cached: isCached,
          favorited: favoritedOriginIds.has(raw.id)
        });
      }
    }
    return result;
  }

  function loadAllWallpapersSync() {
    const we = loadWeItems();
    const custom = loadCustomItemsSync();
    const online = loadOnlineItems(custom);
    return [...we, ...custom, ...online];
  }

  async function loadAllWallpapers() {
    const we = loadWeItems();
    const custom = await processPendingCustomItems();
    const online = loadOnlineItems(custom);
    return [...we, ...custom, ...online];
  }

  function getStaleOnlineSources() {
    const stale = [];
    const now = Date.now();
    for (const src of ONLINE_SOURCES) {
      const idxPath = path.join(indexesDir, `${src}.json`);
      const doc = readJsonSafe(idxPath, null);
      if (!doc || !Array.isArray(doc.items) || doc.items.length === 0) {
        stale.push(src);
        continue;
      }
      const updatedMs = doc.updatedAt ? Date.parse(doc.updatedAt) : 0;
      if (!updatedMs || now - updatedMs > INDEX_TTL_MS[src]) {
        stale.push(src);
      }
    }
    return stale;
  }

  function isSyncingOnline() {
    return Boolean(activeRefreshPromise);
  }

  async function refreshOnlineIndexes(source = "all") {
    if (activeRefreshPromise) return activeRefreshPromise;
    activeRefreshPromise = (async () => {
      try {
        const res = await media.fetchOnlineIndexes(source, indexesDir);
        const errors = {};
        if (res?.results) {
          for (const [k, v] of Object.entries(res.results)) {
            if (!v?.ok && v?.error) errors[k] = v.error;
          }
        }
        lastSyncErrors = errors;
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        lastSyncErrors = { [source]: msg };
        return { ok: false, error: msg, results: {} };
      } finally {
        activeRefreshPromise = null;
      }
    })();
    return activeRefreshPromise;
  }

  async function ensureAssetReady(wp, currentId) {
    if (!wp) return { ok: false, error: "Wallpaper not found" };

    if (wp.source === "we") {
      const abs = path.join(pluginRoot, wp.asset);
      return fs.existsSync(abs)
        ? { ok: true, wp }
        : { ok: false, error: "Wallpaper Engine asset file missing on disk" };
    }

    if (wp.source === "custom") {
      if (wp.needsProcess) {
        await processPendingCustomItems();
        const refreshed = loadCustomItemsSync().find((c) => c.id === wp.id);
        if (refreshed?.ready) return { ok: true, wp: refreshed };
        return { ok: false, error: "Failed to process local custom image" };
      }
      return { ok: true, wp };
    }

    // Online source: check existing LRU cache first
    const fileKey = safeFileKey(wp.id);
    const fileName = `${fileKey}.jpg`;
    const outAsset = path.join(onlineAssetsDir, fileName);
    const outThumb = path.join(onlineThumbsDir, fileName);
    const cacheMeta = loadOnlineCacheMeta();

    if (cacheMeta[wp.id] && fs.existsSync(outAsset)) {
      cacheMeta[wp.id].lastUsedAt = Date.now();
      saveOnlineCacheMeta(cacheMeta);
      return {
        ok: true,
        wp: {
          ...wp,
          asset: `assets/online/${fileName}`,
          thumb: `thumbs/online/${fileName}`,
          width: cacheMeta[wp.id].width || 0,
          height: cacheMeta[wp.id].height || 0,
          sizeBytes: cacheMeta[wp.id].sizeBytes || 0,
          palette: cacheMeta[wp.id].palette || null,
          lastUsedAt: cacheMeta[wp.id].lastUsedAt,
          ready: true,
          cached: true
        }
      };
    }

    // Download & process on demand
    const dl = await media.downloadOnlineWallpaper(wp.fullUrl, outAsset, outThumb);
    if (!dl?.ok) {
      return { ok: false, error: dl?.error || "Failed to download online wallpaper" };
    }

    cacheMeta[wp.id] = {
      fileName,
      title: wp.title,
      source: wp.source,
      width: dl.width || 0,
      height: dl.height || 0,
      sizeBytes: dl.sizeBytes || 0,
      palette: dl.palette || null,
      lastUsedAt: Date.now()
    };

    // Prune LRU online cache (never evict active currentId or the newly downloaded wp.id)
    const { cacheMeta: pruned } = pruneOnlineCache(
      onlineAssetsDir,
      cacheMeta,
      wp.id,
      MAX_ONLINE_CACHE
    );
    // Double check: if currentId != wp.id and was somehow over cap, wp.id is kept and will become new currentId
    saveOnlineCacheMeta(pruned);
    pruneOnlineThumbs(onlineThumbsDir, MAX_ONLINE_THUMBS);

    return {
      ok: true,
      wp: {
        ...wp,
        asset: `assets/online/${fileName}`,
        thumb: `thumbs/online/${fileName}`,
        width: dl.width || 0,
        height: dl.height || 0,
        sizeBytes: dl.sizeBytes || 0,
        palette: dl.palette || null,
        lastUsedAt: pruned[wp.id]?.lastUsedAt || Date.now(),
        ready: true,
        cached: true
      }
    };
  }

  async function saveFavorite(wp, currentId) {
    if (!wp) return { ok: false, error: "\u672A\u627E\u5230\u8981\u6536\u85CF\u7684\u58C1\u7EB8" };
    if (wp.source === "custom") {
      return { ok: true, alreadyExists: true, favoriteWp: wp };
    }

    const customMeta = loadCustomMeta();
    for (const [fname, entry] of Object.entries(customMeta)) {
      if (entry?.originId === wp.id && fs.existsSync(path.join(customAssetsDir, fname))) {
        const existing = loadCustomItemsSync().find((c) => c.fileName === fname);
        return { ok: true, alreadyExists: true, favoriteWp: existing || wp };
      }
    }

    const ensured = await ensureAssetReady(wp, currentId);
    if (!ensured.ok) {
      return { ok: false, error: ensured.error };
    }
    const readyWp = ensured.wp;
    const srcAbs = path.join(pluginRoot, readyWp.asset);
    if (!fs.existsSync(srcAbs)) {
      return { ok: false, error: "\u58C1\u7EB8\u6587\u4EF6\u4E0D\u5B58\u5728\uFF0C\u65E0\u6CD5\u6536\u85CF" };
    }

    const safeName = sanitizeTitleForFilename(readyWp.title);
    const shortTag = safeFileKey(readyWp.id).slice(-8);
    const fileName = `fav_${safeName}_${shortTag}.jpg`;
    const dstAbs = path.join(customAssetsDir, fileName);
    ensureDir(customAssetsDir);
    fs.copyFileSync(srcAbs, dstAbs);

    const favId = `custom:${fileName}`;
    const favThumbKey = safeFileKey(favId);
    const dstThumbAbs = path.join(customThumbsDir, `${favThumbKey}.jpg`);
    const srcThumbAbs = readyWp.thumb ? path.join(pluginRoot, readyWp.thumb) : "";
    if (srcThumbAbs && fs.existsSync(srcThumbAbs)) {
      ensureDir(customThumbsDir);
      fs.copyFileSync(srcThumbAbs, dstThumbAbs);
    }

    const st = fs.statSync(dstAbs);
    customMeta[fileName] = {
      sig: `${Math.floor(st.mtimeMs)}:${st.size}`,
      originId: readyWp.id,
      originSource: readyWp.source,
      originTitle: readyWp.title,
      width: readyWp.width || 0,
      height: readyWp.height || 0,
      sizeBytes: st.size,
      palette: readyWp.palette || null
    };
    saveCustomMeta(customMeta);

    const customList = await processPendingCustomItems();
    const favoriteWp = customList.find((c) => c.fileName === fileName) || null;
    return { ok: true, alreadyExists: false, favoriteWp, fileName };
  }

  function getSourceCounts(allItems) {
    const counts = {
      all: allItems.length,
      we: 0,
      chromecast: 0,
      bing: 0,
      wikimedia: 0,
      custom: 0,
      cached: 0
    };
    for (const w of allItems) {
      if (counts[w.source] !== undefined) counts[w.source]++;
      if (w.cached && ONLINE_SOURCES.includes(w.source)) counts.cached++;
    }
    return counts;
  }

  function filterAndPaginate(allItems, opts = {}) {
    const source = typeof opts.source === "string" ? opts.source : "all";
    const filter = opts.filter === "pool" ? "pool" : "all";
    const query = typeof opts.query === "string" ? opts.query.trim().toLowerCase() : "";
    const poolSet = new Set(Array.isArray(opts.poolIds) ? opts.poolIds : []);
    const pageSize = Math.max(1, Math.min(60, Number(opts.pageSize) || 24));
    const reqPage = Math.max(1, Number(opts.page) || 1);

    let list = allItems;
    if (source === "cached") {
      list = list.filter((w) => w.cached && ONLINE_SOURCES.includes(w.source));
    } else if (source !== "all" && ALL_SOURCES.includes(source)) {
      list = list.filter((w) => w.source === source);
    }

    if (filter === "pool" && poolSet.size > 0) {
      list = list.filter((w) => poolSet.has(w.id));
    }

    if (query) {
      list = list.filter(
        (w) =>
          w.title.toLowerCase().includes(query) ||
          w.id.toLowerCase().includes(query) ||
          (w.detail && w.detail.toLowerCase().includes(query)) ||
          w.sourceLabel.toLowerCase().includes(query)
      );
    }

    const totalFiltered = list.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.min(reqPage, totalPages);
    const start = (page - 1) * pageSize;
    const slice = list.slice(start, start + pageSize).map((w) => ({
      id: w.id,
      source: w.source,
      sourceLabel: w.sourceLabel,
      title: w.title,
      detail: w.detail || "",
      width: w.width || 0,
      height: w.height || 0,
      sizeBytes: w.sizeBytes || 0,
      palette: w.palette || null,
      cached: Boolean(w.cached),
      ready: Boolean(w.ready),
      favorited: Boolean(w.favorited)
    }));

    return {
      items: slice,
      totalFiltered,
      page,
      pageSize,
      totalPages
    };
  }

  async function resolveThumbnails(allItems, ids) {
    const cleanIds = Array.isArray(ids) ? ids.slice(0, 24).filter((x) => typeof x === "string") : [];
    const byId = new Map(allItems.map((w) => [w.id, w]));
    const thumbs = {};
    const missingOnline = [];

    for (const id of cleanIds) {
      const wp = byId.get(id);
      if (!wp || !wp.thumb) continue;
      const absThumb = path.join(pluginRoot, wp.thumb);
      if (fs.existsSync(absThumb)) {
        try {
          const b64 = fs.readFileSync(absThumb).toString("base64");
          thumbs[id] = `data:image/jpeg;base64,${b64}`;
        } catch {}
      } else if (ONLINE_SOURCES.includes(wp.source) && wp.thumbUrl && missingOnline.length < 12) {
        missingOnline.push({ id, url: wp.thumbUrl, outPath: absThumb });
      }
    }

    if (missingOnline.length > 0) {
      try {
        await media.fetchThumbsBatch(missingOnline);
        pruneOnlineThumbs(onlineThumbsDir, MAX_ONLINE_THUMBS);
        for (const req of missingOnline) {
          if (fs.existsSync(req.outPath)) {
            try {
              const b64 = fs.readFileSync(req.outPath).toString("base64");
              thumbs[req.id] = `data:image/jpeg;base64,${b64}`;
            } catch {}
          }
        }
      } catch {}
    }

    return thumbs;
  }

  return {
    paths: {
      assetsDir,
      onlineAssetsDir,
      customAssetsDir,
      thumbsDir,
      onlineThumbsDir,
      customThumbsDir,
      indexesDir
    },
    loadAllWallpapersSync,
    loadAllWallpapers,
    getStaleOnlineSources,
    isSyncingOnline,
    getLastSyncErrors: () => ({ ...lastSyncErrors }),
    refreshOnlineIndexes,
    ensureAssetReady,
    saveFavorite,
    getSourceCounts,
    filterAndPaginate,
    resolveThumbnails
  };
}
