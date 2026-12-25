import fs from "node:fs";
import path from "node:path";

export const DEFAULT_PALETTE = {
  primary: "#2ee6a6",
  background: "#061217",
  card: "#0b1e25",
  codeForeground: "#7de8d2"
};

function isHex6(hex) {
  return typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex);
}

function withAlpha(hex, alphaHex) {
  const clean = isHex6(hex) ? hex : DEFAULT_PALETTE.primary;
  return `${clean}${alphaHex}`;
}

function darkenHex(hex, factor) {
  if (!isHex6(hex)) return "#040c10";
  const r = Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(1, 3), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(3, 5), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(hex.slice(5, 7), 16) * factor)));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export function buildTheme(wp, state) {
  const pal = state.autoPalette && wp?.palette ? wp.palette : DEFAULT_PALETTE;
  const bg = isHex6(pal.background) ? pal.background : DEFAULT_PALETTE.background;
  const primary = isHex6(pal.primary) ? pal.primary : DEFAULT_PALETTE.primary;
  const cardBase = isHex6(pal.card) ? pal.card : DEFAULT_PALETTE.card;
  const codeFg = isHex6(pal.codeForeground) ? pal.codeForeground : DEFAULT_PALETTE.codeForeground;

  const wallpapers = {};
  if (wp?.asset) {
    const relSrc = wp.asset.replace(/\\/g, "/");
    if (state.surface === "chat" || state.surface === "both") {
      wallpapers.chat = {
        src: relSrc,
        rendering: "auto",
        opacity: state.opacity
      };
    }
    if (state.surface === "home" || state.surface === "both") {
      const homeOpacity = Math.round(Math.min(1, Math.max(0.65, state.opacity + 0.25)) * 100) / 100;
      wallpapers.home = {
        src: relSrc,
        rendering: "auto",
        opacity: homeOpacity
      };
    }
  }

  return {
    id: "aurora-dark",
    label: "Wallpaper Engine \u00B7 \u52A8\u6001\u58C1\u7EB8",
    mode: "dark",
    seeds: {
      background: bg,
      foreground: "#e8f1f2",
      primary,
      primaryForeground: "#061114",
      codeForeground: codeFg,
      sidebar: darkenHex(bg, 0.82),
      card: withAlpha(cardBase, "e6"),
      homeGlow: withAlpha(primary, "2e"),
      border: withAlpha(primary, "29"),
      cardBorder: withAlpha(primary, "36"),
      link: codeFg,
      success: "#3ee69a",
      warning: "#f2c96b",
      error: "#ff7b89",
      sidebarStrong: darkenHex(bg, 0.68),
      cardStrong: withAlpha(darkenHex(cardBase, 0.88), "f5"),
      borderStrong: withAlpha(primary, "4d"),
      cardBorderStrong: withAlpha(primary, "5c")
    },
    syntax: {
      comment: "#7a949c",
      punctuation: "#9ab3bc",
      property: "#7dd3fc",
      deleted: "#ff7b89",
      inserted: "#3ee69a",
      tag: "#5eead4",
      constant: "#f2c96b",
      number: "#f2c96b",
      string: "#6ee7b7",
      attrName: "#67e8f9",
      builtin: "#38bdf8",
      operator: "#94c8d1",
      variable: "#d8f3f0",
      attrValue: "#a7f3d0",
      keyword: primary,
      function: "#60d5f5",
      className: "#fde68a",
      regex: "#fca5a5"
    },
    wallpapers
  };
}

export function writeThemeFile(themeFile, wp, state) {
  if (!wp || !wp.asset) return false;
  const dir = path.dirname(themeFile);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const theme = buildTheme(wp, state);
  const content = JSON.stringify(theme, null, 2) + "\n";
  const tmpFile = `${themeFile}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, content, "utf8");
  try {
    fs.renameSync(tmpFile, themeFile);
  } catch {
    fs.writeFileSync(themeFile, content, "utf8");
    try { fs.unlinkSync(tmpFile); } catch {}
  }
  return true;
}
