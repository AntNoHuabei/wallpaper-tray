import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  Server,
  StdioServerTransport,
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema
} from "./mcp-sdk.mjs";
import { writeThemeFile } from "./theme.mjs";
import {
  ALL_SOURCES,
  ONLINE_SOURCES,
  ensureDir,
  normalizeId,
  loadState,
  saveState,
  recordHistory,
  pickNextCandidate
} from "./store.mjs";
import { createMediaBridge } from "./media.mjs";
import { createSourceManager } from "./sources.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getArg(prefix) {
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

const PLUGIN_ROOT = getArg("--plugin-root=") || path.resolve(__dirname, "..");
const DATA_DIR = getArg("--data-dir=") || path.join(PLUGIN_ROOT, "data");
const THEMES_DIR = path.join(PLUGIN_ROOT, "themes");
const THEME_FILE = path.join(THEMES_DIR, "aurora-dark.json");
const STATE_FILE = path.join(DATA_DIR, "state.json");
const APP_HTML_FILE = path.join(PLUGIN_ROOT, "server", "app.html");
const APP_URI = "ui://wallpaper-engine/panel.html";

ensureDir(DATA_DIR);
ensureDir(THEMES_DIR);

const media = createMediaBridge({ pluginRoot: PLUGIN_ROOT, dataDir: DATA_DIR });
const sources = createSourceManager({ pluginRoot: PLUGIN_ROOT, dataDir: DATA_DIR, media });

let allItems = sources.loadAllWallpapersSync();
let state = loadState(STATE_FILE, allItems);
let rotationTimer = null;
let switchLockPromise = Promise.resolve();

function withSwitchLock(taskFn) {
  const run = switchLockPromise.then(taskFn, taskFn);
  switchLockPromise = run.then(
    () => {},
    () => {}
  );
  return run;
}

function summarizeWallpaper(w) {
  if (!w) return null;
  return {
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
  };
}

function getPayload(pageOpts = {}) {
  const currentRaw =
    allItems.find((w) => w.id === state.currentId) ||
    allItems.find((w) => w.ready) ||
    allItems[0] ||
    null;
  const sourceCounts = sources.getSourceCounts(allItems);
  const pageData = sources.filterAndPaginate(allItems, {
    source: pageOpts.source || "all",
    filter: pageOpts.filter || "all",
    query: pageOpts.query || "",
    page: pageOpts.page || 1,
    pageSize: pageOpts.pageSize || 24,
    poolIds: state.rotation.poolIds
  });

  return {
    state,
    current: summarizeWallpaper(currentRaw),
    totalCount: allItems.length,
    sourceCounts,
    onlineSyncing: sources.isSyncingOnline(),
    lastSyncErrors: sources.getLastSyncErrors(),
    pageData
  };
}

function armRotationTimer() {
  if (rotationTimer) {
    clearTimeout(rotationTimer);
    rotationTimer = null;
  }
  if (!state.rotation.enabled || allItems.length <= 1) {
    state.nextSwitchAt = null;
    saveState(STATE_FILE, state);
    return;
  }
  const ms = Math.max(15000, Math.round(state.rotation.intervalMinutes * 60000));
  state.nextSwitchAt = Date.now() + ms;
  saveState(STATE_FILE, state);
  rotationTimer = setTimeout(() => {
    withSwitchLock(async () => {
      try {
        allItems = await sources.loadAllWallpapers();
        const dir = state.rotation.order === "random" ? "random" : "next";
        await performSwitch(dir, {});
      } catch {
      } finally {
        armRotationTimer();
      }
    });
  }, ms);
  rotationTimer.unref?.();
}

async function applyWallpaperObject(readyWp) {
  state.currentId = readyWp.id;
  state.lastSwitchedAt = Date.now();
  recordHistory(state, readyWp.id);
  writeThemeFile(THEME_FILE, readyWp, state);
  allItems = sources.loadAllWallpapersSync();
  armRotationTimer();
  return allItems.find((w) => w.id === readyWp.id) || readyWp;
}

async function performSwitch(action, opts = {}) {
  const sourceFilter =
    typeof opts.source === "string" &&
    (opts.source === "all" || opts.source === "cached" || ALL_SOURCES.includes(opts.source))
      ? opts.source
      : null;

  if (action === "set") {
    let target = null;
    if (typeof opts.id === "string" && opts.id.trim()) {
      const norm = normalizeId(opts.id);
      target =
        allItems.find((w) => w.id === norm) ||
        allItems.find((w) => w.id === opts.id.trim());
    } else if (typeof opts.query === "string" && opts.query.trim()) {
      const q = opts.query.trim().toLowerCase();
      const pool = sourceFilter && sourceFilter !== "all"
        ? allItems.filter((w) => w.source === sourceFilter)
        : allItems;
      target = pool.find(
        (w) =>
          w.title.toLowerCase().includes(q) ||
          w.id.toLowerCase() === q ||
          (w.detail && w.detail.toLowerCase().includes(q))
      );
    }

    if (!target) {
      return { ok: false, error: "\u672A\u627E\u5230\u5339\u914D\u7684\u58C1\u7EB8\uFF0C\u8BF7\u68C0\u67E5 ID \u6216\u5173\u952E\u8BCD\u3002" };
    }

    const ensured = await sources.ensureAssetReady(target, state.currentId);
    if (!ensured.ok) {
      return {
        ok: false,
        error: `\u4E0B\u8F7D\u6216\u51C6\u5907\u58C1\u7EB8\u5931\u8D25\uFF1A${ensured.error}`
      };
    }
    const applied = await applyWallpaperObject(ensured.wp);
    return { ok: true, wp: applied };
  }

  // next / prev / random with up to 5 retry attempts + offline fallback
  const excludeIds = new Set();
  let lastError = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    const cand = pickNextCandidate(allItems, state, action, {
      sourceFilter,
      excludeIds
    });
    if (!cand) break;
    const ensured = await sources.ensureAssetReady(cand, state.currentId);
    if (ensured.ok) {
      const applied = await applyWallpaperObject(ensured.wp);
      return { ok: true, wp: applied };
    }
    lastError = ensured.error || "download failed";
    excludeIds.add(cand.id);
  }

  // Offline fallback: pick any locally ready wallpaper
  let fallback = pickNextCandidate(allItems, state, action === "prev" ? "prev" : "random", {
    sourceFilter,
    onlyReady: true,
    excludeIds
  });
  if (!fallback) {
    fallback = pickNextCandidate(allItems, state, "random", { onlyReady: true });
  }
  if (fallback) {
    const ensured = await sources.ensureAssetReady(fallback, state.currentId);
    if (ensured.ok) {
      const applied = await applyWallpaperObject(ensured.wp);
      return {
        ok: true,
        wp: applied,
        fallbackNotice: lastError ? `\u5728\u7EBF\u6E90\u6682\u65F6\u4E0D\u53EF\u7528\uFF0C\u5DF2\u81EA\u52A8\u964D\u7EA7\u5230\u672C\u5730\u58C1\u7EB8` : ""
      };
    }
  }

  return {
    ok: false,
    error: lastError
      ? `\u5207\u6362\u58C1\u7EB8\u5931\u8D25\uFF1A${lastError}`
      : "\u5F53\u524D\u6CA1\u6709\u53EF\u7528\u7684\u58C1\u7EB8\uFF0C\u8BF7\u5148\u540C\u6B65\u5728\u7EBF\u56FE\u5E93\u6216\u626B\u63CF\u672C\u5730\u58C1\u7EB8\u3002"
  };
}

// Initial theme sync only if current wallpaper is already ready on disk
const initialWp = allItems.find((w) => w.id === state.currentId && w.ready) || allItems.find((w) => w.ready);
if (initialWp) {
  state.currentId = initialWp.id;
  writeThemeFile(THEME_FILE, initialWp, state);
}
armRotationTimer();

const server = new Server(
  {
    name: "aurora-wallpaper-server",
    version: "3.0.0"
  },
  {
    capabilities: {
      tools: {},
      resources: {}
    }
  }
);

const TOOLS = [
  {
    name: "open_wallpaper_panel",
    title: "\u58C1\u7EB8\u5207\u6362",
    description: "Open the interactive multi-source wallpaper manager panel (Wallpaper Engine, Google Chromecast 4K, Bing 4K UHD, Wikimedia Commons, and local favorites) to preview, switch, favorite, or configure rotation.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    },
    _meta: {
      ui: {
        resourceUri: APP_URI
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "\u58C1\u7EB8\u5207\u6362", hideFloatingComposer: true },
          { type: "global", title: "\u58C1\u7EB8\u5207\u6362" }
        ]
      }
    }
  },
  {
    name: "switch_wallpaper",
    title: "Switch wallpaper",
    description: "Switch the active Antigravity wallpaper immediately to next, prev, random, or a specific wallpaper by ID or keyword across enabled sources (or a specific source such as bing, chromecast, wikimedia, we, custom).",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["next", "prev", "random", "set"],
          description: "How to switch: next, prev, random, or set (requires id or query)."
        },
        id: {
          type: "string",
          description: 'Exact wallpaper ID (e.g. we:3035352006, bing:..., cc:..., wiki:..., custom:...) when action is "set".'
        },
        query: {
          type: "string",
          description: 'Case-insensitive title substring to match when action is "set".'
        },
        source: {
          type: "string",
          enum: ["all", "we", "chromecast", "bing", "wikimedia", "custom", "cached"],
          description: "Optional source filter to switch within a specific wallpaper source."
        }
      },
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["model", "app"]
      }
    }
  },
  {
    name: "configure_rotation",
    title: "Configure wallpaper rotation and sources",
    description: "Configure automatic wallpaper rotation, interval, order, enabled wallpaper sources (we, chromecast, bing, wikimedia, custom), custom rotation pool, opacity, display surface (chat/home/both), or adaptive theme palette.",
    inputSchema: {
      type: "object",
      properties: {
        enabled: {
          type: "boolean",
          description: "Enable or disable automatic time-interval rotation."
        },
        intervalMinutes: {
          type: "number",
          description: "Minutes between automatic switches (0.25 to 1440)."
        },
        order: {
          type: "string",
          enum: ["sequential", "random"],
          description: "Rotation order: sequential or random."
        },
        enabledSources: {
          type: "array",
          items: {
            type: "string",
            enum: ["we", "chromecast", "bing", "wikimedia", "custom"]
          },
          description: "Enabled wallpaper sources participating in rotation (at least one)."
        },
        poolIds: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of wallpaper IDs to pin in rotation (empty array = all enabled sources)."
        },
        opacity: {
          type: "number",
          description: "Chat wallpaper opacity from 0.1 to 1.0."
        },
        surface: {
          type: "string",
          enum: ["chat", "home", "both"],
          description: "Where to display the wallpaper: chat, home, or both."
        },
        autoPalette: {
          type: "boolean",
          description: "Whether to adapt the dark theme accent colors to the active wallpaper."
        }
      },
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["model", "app"]
      }
    }
  },
  {
    name: "list_wallpapers",
    title: "List wallpapers",
    description: "List available wallpapers across Wallpaper Engine, Chromecast 4K, Bing 4K, Wikimedia, and local favorites with optional source filter, search query, and limit.",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: ["all", "we", "chromecast", "bing", "wikimedia", "custom", "cached"],
          description: "Filter by source (default: all)."
        },
        query: {
          type: "string",
          description: "Optional keyword search."
        },
        limit: {
          type: "number",
          description: "Maximum items to include in text summary (default 30, max 60)."
        }
      },
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["model", "app"]
      }
    }
  },
  {
    name: "rescan_wallpapers",
    title: "Sync and rescan wallpapers",
    description: "Refresh online wallpaper indexes (Chromecast 4K, Bing 4K, Wikimedia) and/or rescan local Wallpaper Engine and custom favorites.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: ["all", "online", "we", "custom"],
          description: "What to refresh: all (default), online, we (Wallpaper Engine), or custom."
        }
      },
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["model", "app"]
      }
    }
  },
  {
    name: "save_favorite_wallpaper",
    title: "Save favorite wallpaper",
    description: "Permanently save the current wallpaper (or a specified wallpaper ID) to the local custom favorites folder so it is never evicted from online cache.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Optional wallpaper ID to save; defaults to the currently active wallpaper."
        }
      },
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["model", "app"]
      }
    }
  },
  {
    name: "app_list_page",
    title: "List paginated wallpapers for UI",
    description: "Return a paginated, filtered slice of wallpapers for the interactive panel.",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string" },
        filter: { type: "string" },
        query: { type: "string" },
        page: { type: "number" },
        pageSize: { type: "number" }
      },
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["app"]
      }
    }
  },
  {
    name: "app_get_thumbnails",
    title: "Fetch thumbnails for panel",
    description: "Return base64 JPEG thumbnails for the requested wallpaper IDs, downloading and caching online thumbnails on demand.",
    inputSchema: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          items: { type: "string" }
        }
      },
      required: ["ids"],
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["app"]
      }
    }
  },
  {
    name: "app_open_custom_folder",
    title: "Open local favorites folder",
    description: "Open the local custom favorites folder in Windows Explorer.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false
    },
    _meta: {
      ui: {
        visibility: ["app"]
      }
    }
  }
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: "Aurora Multi-Source Wallpaper Manager",
      description: "Interactive panel for switching, favoriting, and rotating local & online 4K wallpapers",
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: {
          prefersBorder: false
        }
      }
    }
  ]
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${req.params.uri}`);
  }
  const html = fs.readFileSync(APP_HTML_FILE, "utf8");
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
        _meta: {
          ui: {
            prefersBorder: false
          }
        }
      }
    ]
  };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const args = req.params.arguments || {};

  if (name === "open_wallpaper_panel") {
    allItems = await sources.loadAllWallpapers();
    const stale = sources.getStaleOnlineSources();
    if (stale.length > 0 && !sources.isSyncingOnline()) {
      sources.refreshOnlineIndexes("all").then(async () => {
        allItems = await sources.loadAllWallpapers();
      });
    }
    const payload = getPayload();
    const rotStr = state.rotation.enabled
      ? `\u5DF2\u5F00\u542F\uFF08\u6BCF ${state.rotation.intervalMinutes} \u5206\u949F\uFF0C${state.rotation.order === "random" ? "\u968F\u673A" : "\u987A\u5E8F"}\uFF09`
      : "\u5DF2\u5173\u95ED";
    const c = payload.sourceCounts;
    return {
      content: [
        {
          type: "text",
          text: `\u58C1\u7EB8\u63A7\u5236\u9762\u677F\u5DF2\u6253\u5F00\u3002\u5F53\u524D\u58C1\u7EB8\uFF1A${payload.current?.title || "\u65E0"}\uFF08${payload.current?.sourceLabel || "-"}\uFF09\u3002\u56FE\u5E93\u7EDF\u8BA1\uFF1AWE ${c.we} / Chromecast ${c.chromecast} / Bing ${c.bing} / Wikimedia ${c.wikimedia} / \u6536\u85CF ${c.custom}\uFF0C\u5B9A\u65F6\u5207\u6362\uFF1A${rotStr}\u3002`
        }
      ],
      structuredContent: payload
    };
  }

  if (name === "list_wallpapers") {
    allItems = await sources.loadAllWallpapers();
    const limit = Math.max(1, Math.min(60, Number(args.limit) || 30));
    const payload = getPayload({
      source: args.source || "all",
      query: args.query || "",
      page: 1,
      pageSize: limit
    });
    const c = payload.sourceCounts;
    const lines = payload.pageData.items.map(
      (w) =>
        `${w.id === state.currentId ? "\u2605 " : "  "}[${w.sourceLabel}] ${w.id} | ${w.title}${w.width ? ` (${w.width}x${w.height})` : ""}${w.cached && ONLINE_SOURCES.includes(w.source) ? " [\u5DF2\u7F13\u5B58]" : ""}`
    );
    return {
      content: [
        {
          type: "text",
          text: `\u56FE\u5E93\u603B\u8BA1 ${c.all} \u5F20\uFF08WE ${c.we} / Chromecast ${c.chromecast} / Bing ${c.bing} / Wikimedia ${c.wikimedia} / \u672C\u5730\u6536\u85CF ${c.custom} / \u5728\u7EBF\u5DF2\u7F13\u5B58 ${c.cached}\uFF09\uFF0C\u5F53\u524D\u7B5B\u9009\u5339\u914D ${payload.pageData.totalFiltered} \u5F20\uFF0C\u663E\u793A\u524D ${lines.length} \u6761\uFF1A\n${lines.join("\n")}`
        }
      ],
      structuredContent: payload
    };
  }

  if (name === "switch_wallpaper") {
    return await withSwitchLock(async () => {
      allItems = await sources.loadAllWallpapers();
      const action = args.action || (args.id || args.query ? "set" : "next");
      const res = await performSwitch(action, {
        id: args.id,
        query: args.query,
        source: args.source
      });
      if (!res.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: res.error }]
        };
      }
      const payload = getPayload();
      const note = res.fallbackNotice ? `\uFF08${res.fallbackNotice}\uFF09` : "";
      const dims = res.wp.width ? `\uFF08${res.wp.width}\u00D7${res.wp.height}\uFF09` : "";
      return {
        content: [
          {
            type: "text",
            text: `\u5DF2\u5207\u6362\u58C1\u7EB8\u4E3A\uFF1A[${res.wp.sourceLabel}] ${res.wp.title}${dims}${note}\u3002`
          }
        ],
        structuredContent: payload
      };
    });
  }

  if (name === "configure_rotation") {
    allItems = await sources.loadAllWallpapers();
    if (typeof args.enabled === "boolean") state.rotation.enabled = args.enabled;
    if (typeof args.intervalMinutes === "number" && Number.isFinite(args.intervalMinutes)) {
      state.rotation.intervalMinutes = Math.max(0.25, Math.min(1440, args.intervalMinutes));
    }
    if (args.order === "sequential" || args.order === "random") {
      state.rotation.order = args.order;
    }
    if (Array.isArray(args.enabledSources)) {
      const valid = Array.from(
        new Set(args.enabledSources.filter((s) => typeof s === "string" && ALL_SOURCES.includes(s)))
      );
      if (valid.length === 0) {
        return {
          isError: true,
          content: [{ type: "text", text: "\u81F3\u5C11\u9700\u8981\u4FDD\u7559 1 \u4E2A\u542F\u7528\u7684\u58C1\u7EB8\u6765\u6E90\u3002" }]
        };
      }
      state.enabledSources = valid;
    }
    if (Array.isArray(args.poolIds)) {
      const validIds = new Set(allItems.map((w) => w.id));
      state.rotation.poolIds = Array.from(
        new Set(args.poolIds.map(normalizeId).filter((id) => validIds.has(id)))
      );
    }
    if (typeof args.opacity === "number" && Number.isFinite(args.opacity)) {
      state.opacity = Math.round(Math.max(0.1, Math.min(1, args.opacity)) * 100) / 100;
    }
    if (args.surface === "chat" || args.surface === "home" || args.surface === "both") {
      state.surface = args.surface;
    }
    if (typeof args.autoPalette === "boolean") {
      state.autoPalette = args.autoPalette;
    }

    const cur = allItems.find((w) => w.id === state.currentId && w.ready) || allItems.find((w) => w.ready);
    if (cur) writeThemeFile(THEME_FILE, cur, state);
    armRotationTimer();
    const payload = getPayload();
    const rotText = state.rotation.enabled
      ? `\u5B9A\u65F6\u5207\u6362\u5DF2\u5F00\u542F\uFF08\u6BCF ${state.rotation.intervalMinutes} \u5206\u949F\uFF0C${state.rotation.order === "random" ? "\u968F\u673A" : "\u987A\u5E8F"}\uFF09`
      : "\u5B9A\u65F6\u5207\u6362\u5DF2\u5173\u95ED";
    return {
      content: [
        {
          type: "text",
          text: `\u5DF2\u66F4\u65B0\u8BBE\u7F6E\uFF1A${rotText}\uFF0C\u542F\u7528\u6765\u6E90\uFF1A${state.enabledSources.join(", ")}\uFF0C\u4F4D\u7F6E\uFF1A${state.surface}\uFF0C\u900F\u660E\u5EA6\uFF1A${Math.round(state.opacity * 100)}%\u3002`
        }
      ],
      structuredContent: payload
    };
  }

  if (name === "rescan_wallpapers") {
    const target = ["all", "online", "we", "custom"].includes(args.target) ? args.target : "all";
    const notes = [];

    if (target === "all" || target === "we") {
      try {
        await media.rescanWallpaperEngine();
        notes.push("Wallpaper Engine \u626B\u63CF\u5B8C\u6210");
      } catch (err) {
        if (target === "we") {
          return {
            isError: true,
            content: [{ type: "text", text: `\u626B\u63CF Wallpaper Engine \u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}` }]
          };
        }
        notes.push("Wallpaper Engine \u672A\u68C0\u6D4B\u5230\u6216\u8DF3\u8FC7");
      }
    }

    if (target === "all" || target === "online") {
      const syncRes = await sources.refreshOnlineIndexes("all");
      const okParts = [];
      const errParts = [];
      if (syncRes?.results) {
        for (const [k, v] of Object.entries(syncRes.results)) {
          if (v?.ok) okParts.push(`${k}(${v.count})`);
          else errParts.push(`${k}: ${v?.error || "failed"}`);
        }
      }
      if (okParts.length > 0) notes.push(`\u5728\u7EBF\u56FE\u5E93\u5DF2\u540C\u6B65\uFF1A${okParts.join(", ")}`);
      if (errParts.length > 0) notes.push(`\u90E8\u5206\u5728\u7EBF\u6E90\u5931\u8D25\uFF1A${errParts.join("; ")}`);
    }

    allItems = await sources.loadAllWallpapers();
    if (!allItems.some((w) => w.id === state.currentId)) {
      const fallback = allItems.find((w) => w.ready) || allItems[0];
      if (fallback) state.currentId = fallback.id;
    }
    const cur = allItems.find((w) => w.id === state.currentId && w.ready);
    if (cur) writeThemeFile(THEME_FILE, cur, state);
    armRotationTimer();

    const payload = getPayload();
    const c = payload.sourceCounts;
    return {
      content: [
        {
          type: "text",
          text: `${notes.join("\uFF1B") || "\u626B\u63CF\u5B8C\u6210"}\u3002\u5F53\u524D\u5171 ${c.all} \u5F20\u58C1\u7EB8\uFF08WE ${c.we} / Chromecast ${c.chromecast} / Bing ${c.bing} / Wikimedia ${c.wikimedia} / \u6536\u85CF ${c.custom}\uFF09\u3002`
        }
      ],
      structuredContent: payload
    };
  }

  if (name === "save_favorite_wallpaper") {
    allItems = await sources.loadAllWallpapers();
    const targetId = args.id ? normalizeId(args.id) : state.currentId;
    const wp = allItems.find((w) => w.id === targetId);
    if (!wp) {
      return {
        isError: true,
        content: [{ type: "text", text: "\u672A\u627E\u5230\u8981\u6536\u85CF\u7684\u58C1\u7EB8\u3002" }]
      };
    }
    const res = await sources.saveFavorite(wp, state.currentId);
    if (!res.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: `\u6536\u85CF\u5931\u8D25\uFF1A${res.error}` }]
      };
    }
    allItems = await sources.loadAllWallpapers();
    const payload = getPayload();
    const msg = res.alreadyExists
      ? `\u300C${wp.title}\u300D\u5DF2\u5728\u672C\u5730\u6536\u85CF\u5939\u4E2D\u3002`
      : `\u5DF2\u5C06\u300C${wp.title}\u300D\u6C38\u4E45\u6536\u85CF\u5230\u672C\u5730\u6536\u85CF\u5939\uFF08assets/custom/${res.fileName}\uFF09\u3002`;
    return {
      content: [{ type: "text", text: msg }],
      structuredContent: payload
    };
  }

  if (name === "app_list_page") {
    allItems = await sources.loadAllWallpapers();
    const payload = getPayload({
      source: args.source || "all",
      filter: args.filter || "all",
      query: args.query || "",
      page: args.page || 1,
      pageSize: args.pageSize || 24
    });
    return {
      content: [{ type: "text", text: `Page ${payload.pageData.page}/${payload.pageData.totalPages} (${payload.pageData.totalFiltered} items)` }],
      structuredContent: payload
    };
  }

  if (name === "app_get_thumbnails") {
    allItems = sources.loadAllWallpapersSync();
    const thumbs = await sources.resolveThumbnails(allItems, args.ids || []);
    return {
      content: [{ type: "text", text: `Loaded ${Object.keys(thumbs).length} thumbnails` }],
      structuredContent: { thumbs }
    };
  }

  if (name === "app_open_custom_folder") {
    try {
      media.openCustomFolder(sources.paths.customAssetsDir);
      return {
        content: [{ type: "text", text: `\u5DF2\u6253\u5F00\u672C\u5730\u6536\u85CF\u5939\uFF1A${sources.paths.customAssetsDir}` }],
        structuredContent: { ok: true, dir: sources.paths.customAssetsDir }
      };
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: `\u6253\u5F00\u6536\u85CF\u5939\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}` }]
      };
    }
  }

  return {
    isError: true,
    content: [{ type: "text", text: `Unknown tool: ${name}` }]
  };
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Non-blocking background sync of stale/missing online indexes right after startup
  const stale = sources.getStaleOnlineSources();
  if (stale.length > 0) {
    sources.refreshOnlineIndexes("all").then(async () => {
      allItems = await sources.loadAllWallpapers();
    }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("Fatal MCP server error:", err);
  process.exit(1);
});
