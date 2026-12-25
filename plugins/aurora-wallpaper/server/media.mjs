import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { ensureDir } from "./store.mjs";

const defaultExecFileAsync = promisify(execFile);

function parseLastJson(stdout) {
  const text = String(stdout || "").trim();
  if (!text) throw new Error("Helper produced empty output");
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("{") && lines[i].endsWith("}")) {
      return JSON.parse(lines[i]);
    }
  }
  return JSON.parse(text);
}

export function createMediaBridge({ pluginRoot, dataDir, execFileAsync = defaultExecFileAsync }) {
  const helperScript = path.join(pluginRoot, "server", "online_helper.ps1");
  const extractScript = path.join(pluginRoot, "server", "extract_we.ps1");

  async function runPs(scriptPath, args, timeout = 60000) {
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath, ...args],
      { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }
    );
    return stdout;
  }

  return {
    async fetchOnlineIndexes(source = "all", indexDir) {
      ensureDir(indexDir);
      const out = await runPs(
        helperScript,
        ["-Action", "fetch-index", "-Source", source, "-IndexDir", indexDir, "-TimeoutMs", "15000"],
        90000
      );
      return parseLastJson(out);
    },

    async downloadOnlineWallpaper(url, outAsset, outThumb) {
      ensureDir(path.dirname(outAsset));
      ensureDir(path.dirname(outThumb));
      const out = await runPs(
        helperScript,
        [
          "-Action", "download-image",
          "-Url", url,
          "-OutAsset", outAsset,
          "-OutThumb", outThumb,
          "-TimeoutMs", "15000"
        ],
        45000
      );
      return parseLastJson(out);
    },

    async processLocalImage(inputPath, outThumb, outAsset = "") {
      ensureDir(path.dirname(outThumb));
      const args = ["-Action", "process-local", "-InputPath", inputPath, "-OutThumb", outThumb];
      if (outAsset) {
        ensureDir(path.dirname(outAsset));
        args.push("-OutAsset", outAsset);
      }
      const out = await runPs(helperScript, args, 30000);
      return parseLastJson(out);
    },

    async fetchThumbsBatch(tasks) {
      if (!Array.isArray(tasks) || tasks.length === 0) {
        return { ok: true, results: {} };
      }
      ensureDir(dataDir);
      const tmpReq = path.join(dataDir, `thumbs-req-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 10000)}.json`);
      fs.writeFileSync(tmpReq, JSON.stringify(tasks), "utf8");
      try {
        const out = await runPs(
          helperScript,
          ["-Action", "fetch-thumbs", "-InputJson", tmpReq, "-TimeoutMs", "10000"],
          45000
        );
        return parseLastJson(out);
      } finally {
        try { fs.unlinkSync(tmpReq); } catch {}
      }
    },

    async rescanWallpaperEngine() {
      return await runPs(extractScript, ["-PluginRoot", pluginRoot], 120000);
    },

    openCustomFolder(customDir) {
      ensureDir(customDir);
      const child = spawn("explorer.exe", [customDir], {
        detached: true,
        stdio: "ignore"
      });
      child.unref();
      return true;
    }
  };
}
