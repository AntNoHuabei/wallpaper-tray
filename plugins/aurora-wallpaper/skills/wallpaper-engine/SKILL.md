---
name: wallpaper-engine
description: >-
  Control the multi-source Antigravity wallpaper library (local Wallpaper Engine
  static wallpapers, Google Chromecast 4K, Bing 4K UHD, Wikimedia Commons
  featured photography, and local custom favorites): open the visual wallpaper
  switcher panel, switch wallpapers (next, previous, random, by source or
  keyword), favorite online wallpapers permanently, configure rotation and
  enabled sources, adjust opacity/surface, and sync online or local libraries.
---

# Aurora Multi-Source Dynamic Wallpapers

This plugin manages Antigravity wallpapers across 5 unified sources and
dynamically updates the active theme preset `Wallpaper Engine · 动态壁纸`:

1. `we` — Local **Wallpaper Engine** static wallpapers
2. `chromecast` — **Google Chromecast 4K** landscape photography (on-demand download)
3. `bing` — **Bing 4K UHD** daily photography (on-demand download)
4. `wikimedia` — **Wikimedia Commons** featured nature & wildlife photography (on-demand download)
5. `custom` — Local **favorites / custom folder** (`assets/custom/`)

Online wallpapers are downloaded on demand, automatically compressed to fit
Antigravity's 4 MiB theme limit, palette-extracted for adaptive dark accents,
and LRU-cached (keeping the 10 most recently used online wallpapers).

## Available Tools (MCP Server `aurora-wallpaper_wallpaper`)

- `open_wallpaper_panel` — Open the interactive wallpaper picker, source toggles, favorites, and rotation control UI (also available from the left sidebar and the side pane `+` menu under **壁纸切换**).
- `switch_wallpaper` — Immediately switch to `next`, `prev`, `random`, or a specific wallpaper (`action: "set"` with `id` or `query`). Accepts optional `source` (`"all"`, `"we"`, `"chromecast"`, `"bing"`, `"wikimedia"`, `"custom"`, `"cached"`).
- `configure_rotation` — Configure automatic switching (`enabled`, `intervalMinutes`, `order`, `enabledSources`, `poolIds`, `opacity`, `surface`, `autoPalette`).
- `list_wallpapers` — Inspect wallpaper counts and browse items with optional `source`, `query`, and `limit`.
- `rescan_wallpapers` — Sync online indexes and/or rescan local Wallpaper Engine and custom folder (`target`: `"all"`, `"online"`, `"we"`, `"custom"`).
- `save_favorite_wallpaper` — Permanently save the current (or specified `id`) wallpaper into `assets/custom/` so it is never evicted from the online LRU cache.

## Usage Guidelines

- When the user asks to browse wallpapers or open the wallpaper manager, call `open_wallpaper_panel`.
- When the user asks to switch to a specific source (e.g. "换一张 Bing 壁纸", "来张 Chromecast 4K 风景"), pass `source` to `switch_wallpaper`.
- When the user asks to enable/disable certain sources (e.g. "只轮播 Bing 和 Wallpaper Engine"), pass `enabledSources` to `configure_rotation`.
- When the user likes the current online wallpaper and wants to keep it (e.g. "收藏当前壁纸"), call `save_favorite_wallpaper`.
- Changes rewrite both `themes/aurora-dark.json` (dark mode) and `themes/aurora-light.json` (light mode) automatically; remind the user once if needed that they **must select the preset `Wallpaper Engine · 动态壁纸` under Settings > Appearance > Preset** (or click **Apply** on the matching Dark/Light theme card under `[Aurora 多源动态壁纸](customization://aurora-wallpaper)`) for wallpaper changes to take effect.
