import fs from "node:fs";
import path from "node:path";

export const ALL_SOURCES = ["we", "chromecast", "bing", "wikimedia", "custom"];
export const ONLINE_SOURCES = ["chromecast", "bing", "wikimedia"];
export const MAX_ONLINE_CACHE = 10;
export const MAX_ONLINE_THUMBS = 300;
export const MAX_HISTORY = 100;

export function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

export function normalizeId(rawId) {
  if (typeof rawId !== "string") return "";
  const trimmed = rawId.trim();
  if (!trimmed) return "";
  if (/^\d+$/.test(trimmed)) return `we:${trimmed}`;
  return trimmed;
}

export function safeFileKey(id) {
  return String(id || "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80) || "item";
}

export function writeJsonAtomic(filePath, obj) {
  ensureDir(path.dirname(filePath));
  const text = JSON.stringify(obj, null, 2);
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.writeFileSync(filePath, text, "utf8");
    try { fs.unlinkSync(tmp); } catch {}
  }
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function defaultState(items = []) {
  const preferred =
    items.find((w) => w.id === "we:3266907144") ||
    items.find((w) => w.ready) ||
    items[0];
  return {
    currentId: preferred?.id || "",
    surface: "both",
    opacity: 0.42,
    autoPalette: true,
    enabledSources: [...ALL_SOURCES],
    rotation: {
      enabled: false,
      intervalMinutes: 15,
      order: "sequential",
      poolIds: []
    },
    history: [],
    lastSwitchedAt: Date.now(),
    nextSwitchAt: null
  };
}

export function loadState(stateFile, items = []) {
  ensureDir(path.dirname(stateFile));
  const def = defaultState(items);
  const s = readJsonSafe(stateFile, null);
  if (!s || typeof s !== "object") return def;

  const validSourceSet = new Set(ALL_SOURCES);
  const enabledSources = Array.isArray(s.enabledSources)
    ? Array.from(new Set(s.enabledSources.filter((x) => typeof x === "string" && validSourceSet.has(x))))
    : [...ALL_SOURCES];

  const poolIds = Array.isArray(s.rotation?.poolIds)
    ? Array.from(new Set(s.rotation.poolIds.map(normalizeId).filter(Boolean)))
    : [];

  const history = Array.isArray(s.history)
    ? s.history.map(normalizeId).filter(Boolean).slice(-MAX_HISTORY)
    : [];

  let currentId = normalizeId(s.currentId) || def.currentId;
  if (items.length > 0 && currentId && !items.some((w) => w.id === currentId)) {
    const readyFirst = items.find((w) => w.ready) || items[0];
    currentId = readyFirst?.id || "";
  }

  return {
    currentId,
    surface: s.surface === "home" || s.surface === "both" ? s.surface : "chat",
    opacity:
      typeof s.opacity === "number" && s.opacity >= 0.1 && s.opacity <= 1
        ? Math.round(s.opacity * 100) / 100
        : def.opacity,
    autoPalette: typeof s.autoPalette === "boolean" ? s.autoPalette : def.autoPalette,
    enabledSources: enabledSources.length > 0 ? enabledSources : [...ALL_SOURCES],
    rotation: {
      enabled: Boolean(s.rotation?.enabled),
      intervalMinutes:
        typeof s.rotation?.intervalMinutes === "number" &&
        s.rotation.intervalMinutes >= 0.25 &&
        s.rotation.intervalMinutes <= 1440
          ? s.rotation.intervalMinutes
          : def.rotation.intervalMinutes,
      order: s.rotation?.order === "random" ? "random" : "sequential",
      poolIds
    },
    history,
    lastSwitchedAt: typeof s.lastSwitchedAt === "number" ? s.lastSwitchedAt : Date.now(),
    nextSwitchAt: typeof s.nextSwitchAt === "number" ? s.nextSwitchAt : null
  };
}

export function saveState(stateFile, state) {
  writeJsonAtomic(stateFile, state);
}

export function recordHistory(state, id) {
  const norm = normalizeId(id);
  if (!norm) return;
  const list = Array.isArray(state.history) ? state.history.filter((x) => x !== norm) : [];
  list.push(norm);
  if (list.length > MAX_HISTORY) {
    list.splice(0, list.length - MAX_HISTORY);
  }
  state.history = list;
}

export function getActivePool(items, state, opts = {}) {
  const { sourceFilter = null, onlyReady = false, excludeIds = null } = opts;
  let list = items;

  if (sourceFilter && sourceFilter !== "all") {
    if (sourceFilter === "cached") {
      list = list.filter((w) => w.cached && ONLINE_SOURCES.includes(w.source));
    } else {
      list = list.filter((w) => w.source === sourceFilter);
    }
  } else if (state.rotation.poolIds.length > 0) {
    const poolSet = new Set(state.rotation.poolIds);
    const pinned = list.filter((w) => poolSet.has(w.id));
    list = pinned.length > 0 ? pinned : list;
  } else {
    const enabledSet = new Set(
      state.enabledSources?.length ? state.enabledSources : ALL_SOURCES
    );
    const bySource = list.filter((w) => enabledSet.has(w.source));
    list = bySource.length > 0 ? bySource : list;
  }

  if (onlyReady) {
    list = list.filter((w) => w.ready);
  }
  if (excludeIds && excludeIds.size > 0) {
    list = list.filter((w) => !excludeIds.has(w.id));
  }
  return list;
}

export function pickNextCandidate(items, state, direction = "next", opts = {}) {
  const rng = typeof opts.rng === "function" ? opts.rng : Math.random;
  const pool = getActivePool(items, state, opts);
  if (pool.length === 0) return null;
  if (pool.length === 1) return pool[0];

  if (direction === "random") {
    const bySource = new Map();
    for (const wp of pool) {
      if (!bySource.has(wp.source)) bySource.set(wp.source, []);
      bySource.get(wp.source).push(wp);
    }

    // Smooth sqrt(count) weighting per source to balance large online pools with smaller local pools
    const groups = Array.from(bySource.entries()).map(([source, list]) => ({
      source,
      list,
      weight: Math.sqrt(list.length)
    }));
    const totalWeight = groups.reduce((sum, g) => sum + g.weight, 0);
    let r = rng() * totalWeight;
    let chosenGroup = groups[groups.length - 1];
    for (const g of groups) {
      r -= g.weight;
      if (r <= 0) {
        chosenGroup = g;
        break;
      }
    }

    const historySet = new Set(state.history || []);
    let candidates = chosenGroup.list.filter(
      (w) => w.id !== state.currentId && !historySet.has(w.id)
    );
    if (candidates.length === 0) {
      candidates = chosenGroup.list.filter((w) => w.id !== state.currentId);
    }
    if (candidates.length === 0) {
      candidates = pool.filter((w) => w.id !== state.currentId);
    }
    if (candidates.length === 0) {
      candidates = pool;
    }
    const idx = Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
    return candidates[idx];
  }

  const curIdx = pool.findIndex((w) => w.id === state.currentId);
  if (direction === "prev") {
    const idx = curIdx <= 0 ? pool.length - 1 : curIdx - 1;
    return pool[idx];
  }
  const idx = curIdx < 0 || curIdx >= pool.length - 1 ? 0 : curIdx + 1;
  return pool[idx];
}

export function pruneOnlineCache(onlineAssetsDir, cacheMeta, currentId, maxItems = MAX_ONLINE_CACHE) {
  const nextMeta = { ...(cacheMeta || {}) };
  const removedIds = [];
  const normCurrent = normalizeId(currentId);

  // Drop entries whose file no longer exists on disk
  for (const [id, entry] of Object.entries(nextMeta)) {
    const filePath = entry?.fileName ? path.join(onlineAssetsDir, entry.fileName) : "";
    if (!filePath || !fs.existsSync(filePath)) {
      delete nextMeta[id];
    }
  }

  // Sort by lastUsedAt ascending (oldest first)
  const entries = Object.entries(nextMeta).sort(
    (a, b) => (a[1]?.lastUsedAt || 0) - (b[1]?.lastUsedAt || 0)
  );

  let remaining = entries.length;
  for (const [id, entry] of entries) {
    if (remaining <= maxItems) break;
    if (id === normCurrent) continue;
    const fp = path.join(onlineAssetsDir, entry.fileName);
    try {
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    } catch {}
    delete nextMeta[id];
    removedIds.push(id);
    remaining--;
  }

  // Clean up orphan files in onlineAssetsDir not tracked in nextMeta
  if (fs.existsSync(onlineAssetsDir)) {
    const tracked = new Set(Object.values(nextMeta).map((e) => e.fileName));
    for (const file of fs.readdirSync(onlineAssetsDir)) {
      if (!tracked.has(file)) {
        try {
          fs.unlinkSync(path.join(onlineAssetsDir, file));
        } catch {}
      }
    }
  }

  return { cacheMeta: nextMeta, removedIds };
}

export function pruneOnlineThumbs(onlineThumbsDir, maxThumbs = MAX_ONLINE_THUMBS) {
  if (!fs.existsSync(onlineThumbsDir)) return 0;
  const files = fs
    .readdirSync(onlineThumbsDir)
    .map((name) => {
      const fullPath = path.join(onlineThumbsDir, name);
      try {
        const st = fs.statSync(fullPath);
        if (!st.isFile()) return null;
        return { name, fullPath, mtimeMs: st.mtimeMs };
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  if (files.length <= maxThumbs) return 0;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const toDelete = files.slice(0, files.length - maxThumbs);
  let deleted = 0;
  for (const f of toDelete) {
    try {
      fs.unlinkSync(f.fullPath);
      deleted++;
    } catch {}
  }
  return deleted;
}
