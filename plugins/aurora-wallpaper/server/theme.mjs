import fs from "node:fs";
import path from "node:path";

export const DEFAULT_PALETTE = {
  primary: "#2ee6a6",
  background: "#061217",
  card: "#0b1e25",
  codeForeground: "#7de8d2"
};

export const THEME_LABEL = "Wallpaper Engine \u00B7 \u52A8\u6001\u58C1\u7EB8";

function isHex6(hex) {
  return typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex);
}

function withAlpha(hex, alphaHex) {
  const clean = isHex6(hex) ? hex : DEFAULT_PALETTE.primary;
  return `${clean}${alphaHex}`;
}

function hexToRgb(hex) {
  const clean = isHex6(hex) ? hex : DEFAULT_PALETTE.primary;
  return {
    r: parseInt(clean.slice(1, 3), 16),
    g: parseInt(clean.slice(3, 5), 16),
    b: parseInt(clean.slice(5, 7), 16)
  };
}

function rgbToHex(r, g, b) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${clamp(r).toString(16).padStart(2, "0")}${clamp(g).toString(16).padStart(2, "0")}${clamp(b).toString(16).padStart(2, "0")}`;
}

function rgbToHue(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d === 0) return 175;
  let h;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h = Math.round(h * 60);
  return h < 0 ? h + 360 : h;
}

function hslToHex(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) { r1 = c; g1 = x; }
  else if (h < 120) { r1 = x; g1 = c; }
  else if (h < 180) { g1 = c; b1 = x; }
  else if (h < 240) { g1 = x; b1 = c; }
  else if (h < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return rgbToHex((r1 + m) * 255, (g1 + m) * 255, (b1 + m) * 255);
}

function darkenHex(hex, factor) {
  if (!isHex6(hex)) return "#040c10";
  const { r, g, b } = hexToRgb(hex);
  return rgbToHex(r * factor, g * factor, b * factor);
}

function buildWallpapers(wp, state) {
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
  return wallpapers;
}

export function buildTheme(wp, state) {
  const pal = state.autoPalette && wp?.palette ? wp.palette : DEFAULT_PALETTE;
  const bg = isHex6(pal.background) ? pal.background : DEFAULT_PALETTE.background;
  const primary = isHex6(pal.primary) ? pal.primary : DEFAULT_PALETTE.primary;
  const cardBase = isHex6(pal.card) ? pal.card : DEFAULT_PALETTE.card;
  const codeFg = isHex6(pal.codeForeground) ? pal.codeForeground : DEFAULT_PALETTE.codeForeground;

  return {
    id: "aurora-dark",
    label: THEME_LABEL,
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
    wallpapers: buildWallpapers(wp, state)
  };
}

export function buildLightTheme(wp, state) {
  const pal = state.autoPalette && wp?.palette ? wp.palette : DEFAULT_PALETTE;
  const rawPrimary = isHex6(pal.primary) ? pal.primary : DEFAULT_PALETTE.primary;
  const { r, g, b } = hexToRgb(rawPrimary);
  const hue = rgbToHue(r, g, b);

  // High-contrast light palette tinted subtly by the active wallpaper's dominant hue
  const bg = hslToHex(hue, 0.22, 0.96);
  const sidebar = hslToHex(hue, 0.2, 0.93);
  const sidebarStrong = hslToHex(hue, 0.22, 0.89);
  const cardBase = hslToHex(hue, 0.24, 0.985);
  const primary = hslToHex(hue, 0.68, 0.34);
  const codeFg = hslToHex((hue + 14) % 360, 0.62, 0.31);

  return {
    id: "aurora-light",
    label: THEME_LABEL,
    mode: "light",
    seeds: {
      background: bg,
      foreground: "#121b20",
      primary,
      primaryForeground: "#ffffff",
      codeForeground: codeFg,
      sidebar,
      card: withAlpha(cardBase, "e8"),
      homeGlow: withAlpha(primary, "24"),
      border: withAlpha(primary, "26"),
      cardBorder: withAlpha(primary, "33"),
      link: codeFg,
      success: "#12805c",
      warning: "#9c6500",
      error: "#c62839",
      sidebarStrong,
      cardStrong: withAlpha(cardBase, "f7"),
      borderStrong: withAlpha(primary, "45"),
      cardBorderStrong: withAlpha(primary, "54")
    },
    syntax: {
      comment: "#5c707a",
      punctuation: "#4a5d66",
      property: "#0369a1",
      deleted: "#c62839",
      inserted: "#12805c",
      tag: "#0f766e",
      constant: "#9c6500",
      number: "#9c6500",
      string: "#047857",
      attrName: "#0e7490",
      builtin: "#0284c7",
      operator: "#3e5560",
      variable: "#1a2a33",
      attrValue: "#047857",
      keyword: primary,
      function: "#1d4ed8",
      className: "#92400e",
      regex: "#be123c"
    },
    wallpapers: buildWallpapers(wp, state)
  };
}

export function writeThemeFile(themeFile, wp, state) {
  if (!wp || !wp.asset) return false;
  const dir = path.dirname(themeFile);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const darkTheme = buildTheme(wp, state);
  const lightTheme = buildLightTheme(wp, state);
  const lightFile = path.join(dir, "aurora-light.json");

  // Write both dark and light paired presets in-place so Antigravity refreshes
  // live regardless of whether the user is in Dark or Light appearance mode.
  fs.writeFileSync(themeFile, JSON.stringify(darkTheme, null, 2) + "\n", "utf8");
  fs.writeFileSync(lightFile, JSON.stringify(lightTheme, null, 2) + "\n", "utf8");
  return true;
}
