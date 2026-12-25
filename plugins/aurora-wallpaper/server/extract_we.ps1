param(
    [string]$WorkshopDir = '',
    [string]$PluginRoot = ''
)

$ErrorActionPreference = 'Stop'

if (-not $PluginRoot) {
    $PluginRoot = Split-Path -Parent $PSScriptRoot
}

if (-not $WorkshopDir) {
    $steamPath = (Get-ItemProperty -Path 'HKCU:\Software\Valve\Steam' -ErrorAction SilentlyContinue).SteamPath
    $candidates = @()
    if ($steamPath) {
        $candidates += (Join-Path $steamPath 'steamapps\workshop\content\431960')
        $vdf = Join-Path $steamPath 'steamapps\libraryfolders.vdf'
        if (Test-Path $vdf) {
            Get-Content $vdf | Select-String '"path"\s+"([^"]+)"' | ForEach-Object {
                $lib = $_.Matches[0].Groups[1].Value -replace '\\\\', '\'
                $candidates += (Join-Path $lib 'steamapps\workshop\content\431960')
            }
        }
    }
    $candidates += 'C:\Program Files (x86)\Steam\steamapps\workshop\content\431960'
    $candidates += 'C:\Program Files\Steam\steamapps\workshop\content\431960'
    foreach ($c in ($candidates | Select-Object -Unique)) {
        if ($c -and (Test-Path $c)) { $WorkshopDir = $c; break }
    }
}

if (-not $WorkshopDir -or -not (Test-Path $WorkshopDir)) {
    Write-Error "Wallpaper Engine workshop directory not found."
    exit 1
}

$assetsDir = Join-Path $PluginRoot 'assets'
$thumbsDir = Join-Path $PluginRoot 'thumbs'
New-Item -ItemType Directory -Path $assetsDir -Force | Out-Null
New-Item -ItemType Directory -Path $thumbsDir -Force | Out-Null

$csharp = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public class WeTexExtractor {
    public class PkgEntry {
        public string Name;
        public int Offset;
        public int Size;
    }

    public class ExtractResult {
        public bool Ok;
        public string Error;
        public int Width;
        public int Height;
        public long SizeBytes;
        public string PrimaryHex;
        public string BgHex;
        public string CardHex;
        public string CodeHex;
        public string SourceTex;
    }

    private static string ReadNullTerm(byte[] buf, ref int pos) {
        int start = pos;
        while (pos < buf.Length && buf[pos] != 0) pos++;
        string s = Encoding.ASCII.GetString(buf, start, pos - start);
        if (pos < buf.Length) pos++;
        return s;
    }

    private static int ReadInt32(byte[] buf, ref int pos) {
        int v = BitConverter.ToInt32(buf, pos);
        pos += 4;
        return v;
    }

    private static byte[] DecompressLz4(byte[] src, int srcOffset, int srcLen, int dstLen) {
        byte[] dst = new byte[dstLen];
        int s = srcOffset;
        int sEnd = srcOffset + srcLen;
        int d = 0;

        while (s < sEnd && d < dstLen) {
            int token = src[s++];
            int litLen = token >> 4;
            if (litLen == 15) {
                int b;
                do {
                    if (s >= sEnd) break;
                    b = src[s++];
                    litLen += b;
                } while (b == 255);
            }
            if (litLen > 0) {
                int copy = Math.Min(litLen, Math.Min(sEnd - s, dstLen - d));
                Buffer.BlockCopy(src, s, dst, d, copy);
                s += copy;
                d += copy;
            }
            if (s >= sEnd || d >= dstLen) break;

            int offset = src[s] | (src[s + 1] << 8);
            s += 2;
            if (offset == 0) break;

            int matchLen = (token & 0x0F) + 4;
            if ((token & 0x0F) == 15) {
                int b;
                do {
                    if (s >= sEnd) break;
                    b = src[s++];
                    matchLen += b;
                } while (b == 255);
            }

            int mPos = d - offset;
            if (mPos < 0) break;
            for (int i = 0; i < matchLen && d < dstLen; i++) {
                dst[d++] = dst[mPos++];
            }
        }
        return dst;
    }

    private static void DecodeRgb565(ushort c, out byte r, out byte g, out byte b) {
        int r5 = (c >> 11) & 31;
        int g6 = (c >> 5) & 63;
        int b5 = c & 31;
        r = (byte)((r5 << 3) | (r5 >> 2));
        g = (byte)((g6 << 2) | (g6 >> 4));
        b = (byte)((b5 << 3) | (b5 >> 2));
    }

    private static byte[] DecodeDxt(byte[] data, int width, int height, bool isDxt5) {
        byte[] rgba = new byte[width * height * 4];
        int bxCount = Math.Max(1, (width + 3) / 4);
        int byCount = Math.Max(1, (height + 3) / 4);
        int blockSize = isDxt5 ? 16 : 8;
        int pos = 0;
        byte[] r = new byte[4], g = new byte[4], b = new byte[4];
        byte[] a = new byte[8];

        for (int by = 0; by < byCount; by++) {
            for (int bx = 0; bx < bxCount; bx++) {
                if (pos + blockSize > data.Length) return rgba;
                ulong alphaBits = 0;
                if (isDxt5) {
                    a[0] = data[pos];
                    a[1] = data[pos + 1];
                    if (a[0] > a[1]) {
                        for (int k = 1; k <= 6; k++) a[k + 1] = (byte)(((7 - k) * a[0] + k * a[1]) / 7);
                    } else {
                        for (int k = 1; k <= 4; k++) a[k + 1] = (byte)(((5 - k) * a[0] + k * a[1]) / 5);
                        a[6] = 0; a[7] = 255;
                    }
                    alphaBits = 0;
                    for (int k = 0; k < 6; k++) alphaBits |= ((ulong)data[pos + 2 + k]) << (8 * k);
                    pos += 8;
                }

                ushort c0 = (ushort)(data[pos] | (data[pos + 1] << 8));
                ushort c1 = (ushort)(data[pos + 2] | (data[pos + 3] << 8));
                uint colorBits = BitConverter.ToUInt32(data, pos + 4);
                pos += 8;

                DecodeRgb565(c0, out r[0], out g[0], out b[0]);
                DecodeRgb565(c1, out r[1], out g[1], out b[1]);
                if (c0 > c1 || isDxt5) {
                    r[2] = (byte)((2 * r[0] + r[1]) / 3);
                    g[2] = (byte)((2 * g[0] + g[1]) / 3);
                    b[2] = (byte)((2 * b[0] + b[1]) / 3);
                    r[3] = (byte)((r[0] + 2 * r[1]) / 3);
                    g[3] = (byte)((g[0] + 2 * g[1]) / 3);
                    b[3] = (byte)((b[0] + 2 * b[1]) / 3);
                } else {
                    r[2] = (byte)((r[0] + r[1]) / 2);
                    g[2] = (byte)((g[0] + g[1]) / 2);
                    b[2] = (byte)((b[0] + b[1]) / 2);
                    r[3] = g[3] = b[3] = 0;
                }

                for (int py = 0; py < 4; py++) {
                    int y = by * 4 + py;
                    if (y >= height) continue;
                    for (int px = 0; px < 4; px++) {
                        int x = bx * 4 + px;
                        if (x >= width) continue;
                        int idx = py * 4 + px;
                        int ci = (int)((colorBits >> (2 * idx)) & 3);
                        byte alpha = isDxt5 ? a[(int)((alphaBits >> (3 * idx)) & 7)] : (byte)255;
                        int o = (y * width + x) * 4;
                        rgba[o] = r[ci];
                        rgba[o + 1] = g[ci];
                        rgba[o + 2] = b[ci];
                        rgba[o + 3] = alpha;
                    }
                }
            }
        }
        return rgba;
    }

    private static Bitmap BitmapFromRgba(byte[] rgba, int texW, int texH, int cropW, int cropH) {
        int w = Math.Min(cropW > 0 ? cropW : texW, texW);
        int h = Math.Min(cropH > 0 ? cropH : texH, texH);
        Bitmap bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        BitmapData bd = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        try {
            byte[] row = new byte[w * 4];
            for (int y = 0; y < h; y++) {
                int srcRow = y * texW * 4;
                if (srcRow + w * 4 > rgba.Length) break;
                for (int x = 0; x < w; x++) {
                    int si = srcRow + x * 4;
                    int di = x * 4;
                    row[di] = rgba[si + 2];     // B
                    row[di + 1] = rgba[si + 1]; // G
                    row[di + 2] = rgba[si];     // R
                    row[di + 3] = 255;          // Opaque wallpaper
                }
                Marshal.Copy(row, 0, IntPtr.Add(bd.Scan0, y * bd.Stride), w * 4);
            }
        } finally {
            bmp.UnlockBits(bd);
        }
        return bmp;
    }

    private static Bitmap DecodeTex(byte[] tex) {
        int pos = 0;
        string m1 = ReadNullTerm(tex, ref pos);
        if (!m1.StartsWith("TEXV")) return null;
        string m2 = ReadNullTerm(tex, ref pos);
        if (!m2.StartsWith("TEXI")) return null;

        int fmt = ReadInt32(tex, ref pos);
        int flags = ReadInt32(tex, ref pos);
        int texW = ReadInt32(tex, ref pos);
        int texH = ReadInt32(tex, ref pos);
        int imgW = ReadInt32(tex, ref pos);
        int imgH = ReadInt32(tex, ref pos);
        pos += 4; // unk

        string m3 = ReadNullTerm(tex, ref pos);
        if (!m3.StartsWith("TEXB")) return null;
        int texbVer = int.Parse(m3.Substring(4));
        int imageCount = ReadInt32(tex, ref pos);
        int fif = -1;
        if (texbVer >= 3) fif = ReadInt32(tex, ref pos);
        if (texbVer >= 4) {
            int isVideo = ReadInt32(tex, ref pos);
            if (isVideo != 0) return null;
        }

        int mipCount = ReadInt32(tex, ref pos);
        if (mipCount <= 0) return null;

        int mipW = ReadInt32(tex, ref pos);
        int mipH = ReadInt32(tex, ref pos);
        int isLz4 = 0;
        int decompSize = 0;
        if (texbVer >= 2) {
            isLz4 = ReadInt32(tex, ref pos);
            decompSize = ReadInt32(tex, ref pos);
        }
        int byteSize = ReadInt32(tex, ref pos);
        if (byteSize <= 0 || pos + byteSize > tex.Length) return null;

        byte[] payload;
        if (isLz4 != 0 && decompSize > 0) {
            payload = DecompressLz4(tex, pos, byteSize, decompSize);
        } else {
            payload = new byte[byteSize];
            Buffer.BlockCopy(tex, pos, payload, 0, byteSize);
        }

        // Check embedded JPEG / PNG / WebP / BMP
        bool isJpg = payload.Length > 3 && payload[0] == 0xFF && payload[1] == 0xD8 && payload[2] == 0xFF;
        bool isPng = payload.Length > 4 && payload[0] == 0x89 && payload[1] == 0x50 && payload[2] == 0x4E && payload[3] == 0x47;
        if (isJpg || isPng || fif == 2 || fif == 13) {
            using (var ms = new MemoryStream(payload))
            using (var img = Image.FromStream(ms)) {
                return new Bitmap(img);
            }
        }

        if (fmt == 0) {
            // RGBA8888
            if (payload.Length >= mipW * mipH * 4) {
                int cw = (imgW > 0 && imgW <= mipW) ? imgW : mipW;
                int ch = (imgH > 0 && imgH <= mipH) ? imgH : mipH;
                return BitmapFromRgba(payload, mipW, mipH, cw, ch);
            }
        } else if (fmt == 4 || fmt == 7) {
            byte[] rgba = DecodeDxt(payload, mipW, mipH, fmt == 4);
            int cw = (imgW > 0 && imgW <= mipW) ? imgW : mipW;
            int ch = (imgH > 0 && imgH <= mipH) ? imgH : mipH;
            return BitmapFromRgba(rgba, mipW, mipH, cw, ch);
        }

        return null;
    }

    private static bool IsBadTexName(string name) {
        string n = name.ToLowerInvariant();
        string[] bad = new[] {
            "mask", "normal", "particle", "effect", "flow", "noise", "spark",
            "cursor", "ripple", "vignette", "lens", "flare", "brush", "alpha",
            "smoke", "dust", "fog", "snow", "raindrop", "lut", "gradient", "glow"
        };
        foreach (string b in bad) {
            if (n.Contains(b)) return true;
        }
        return false;
    }

    private static void HslToRgb(double h, double s, double l, out int r, out int g, out int b) {
        double c = (1 - Math.Abs(2 * l - 1)) * s;
        double x = c * (1 - Math.Abs((h / 60.0) % 2 - 1));
        double m = l - c / 2.0;
        double r1 = 0, g1 = 0, b1 = 0;
        if (h < 60) { r1 = c; g1 = x; }
        else if (h < 120) { r1 = x; g1 = c; }
        else if (h < 180) { g1 = c; b1 = x; }
        else if (h < 240) { g1 = x; b1 = c; }
        else if (h < 300) { r1 = x; b1 = c; }
        else { r1 = c; b1 = x; }
        r = Math.Max(0, Math.Min(255, (int)Math.Round((r1 + m) * 255)));
        g = Math.Max(0, Math.Min(255, (int)Math.Round((g1 + m) * 255)));
        b = Math.Max(0, Math.Min(255, (int)Math.Round((b1 + m) * 255)));
    }

    private static string Hex(int r, int g, int b) {
        return string.Format("#{0:x2}{1:x2}{2:x2}", r, g, b);
    }

    private static void ExtractPalette(Bitmap bmp, out string primaryHex, out string bgHex, out string cardHex, out string codeHex) {
        double[] hueWeights = new double[36];
        double totalR = 0, totalG = 0, totalB = 0;
        int samples = 0;
        int stepX = Math.Max(1, bmp.Width / 40);
        int stepY = Math.Max(1, bmp.Height / 24);
        for (int y = 0; y < bmp.Height; y += stepY) {
            for (int x = 0; x < bmp.Width; x += stepX) {
                Color c = bmp.GetPixel(x, y);
                totalR += c.R; totalG += c.G; totalB += c.B; samples++;
                float sat = c.GetSaturation();
                float bri = c.GetBrightness();
                if (sat > 0.18f && bri > 0.12f && bri < 0.88f) {
                    int bucket = ((int)(c.GetHue() / 10.0f)) % 36;
                    hueWeights[bucket] += sat * (1.0 - Math.Abs(bri - 0.5));
                }
            }
        }
        int bestBucket = -1;
        double bestW = 0.5;
        for (int i = 0; i < 36; i++) {
            if (hueWeights[i] > bestW) { bestW = hueWeights[i]; bestBucket = i; }
        }
        double hue = bestBucket >= 0 ? (bestBucket * 10.0 + 5.0) : 175.0;
        if (bestBucket < 0 && samples > 0) {
            Color avg = Color.FromArgb((int)(totalR / samples), (int)(totalG / samples), (int)(totalB / samples));
            if (avg.GetSaturation() > 0.08f) hue = avg.GetHue();
        }
        int pr, pg, pb, br, bg, bb, cr, cg, cb, xr, xg, xb;
        HslToRgb(hue, 0.72, 0.58, out pr, out pg, out pb);
        HslToRgb(hue, 0.36, 0.055, out br, out bg, out bb);
        HslToRgb(hue, 0.32, 0.095, out cr, out cg, out cb);
        HslToRgb((hue + 18) % 360, 0.65, 0.74, out xr, out xg, out xb);
        primaryHex = Hex(pr, pg, pb);
        bgHex = Hex(br, bg, bb);
        cardHex = Hex(cr, cg, cb);
        codeHex = Hex(xr, xg, xb);
    }

    private static ImageCodecInfo GetJpegCodec() {
        foreach (var c in ImageCodecInfo.GetImageEncoders()) {
            if (c.MimeType == "image/jpeg") return c;
        }
        return null;
    }

    private static void SaveJpeg(Bitmap bmp, string path, long quality) {
        var codec = GetJpegCodec();
        using (var ep = new EncoderParameters(1)) {
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            bmp.Save(path, codec, ep);
        }
    }

    private static Bitmap ResizeMax(Bitmap src, int maxW, int maxH) {
        if (src.Width <= maxW && src.Height <= maxH) return new Bitmap(src);
        double scale = Math.Min((double)maxW / src.Width, (double)maxH / src.Height);
        int nw = Math.Max(1, (int)Math.Round(src.Width * scale));
        int nh = Math.Max(1, (int)Math.Round(src.Height * scale));
        Bitmap dst = new Bitmap(nw, nh, PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(dst)) {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.DrawImage(src, 0, 0, nw, nh);
        }
        return dst;
    }

    private static Bitmap MakeThumb(Bitmap src, int tw, int th) {
        Bitmap dst = new Bitmap(tw, th, PixelFormat.Format24bppRgb);
        double scale = Math.Max((double)tw / src.Width, (double)th / src.Height);
        int sw = (int)Math.Round(src.Width * scale);
        int sh = (int)Math.Round(src.Height * scale);
        int ox = (tw - sw) / 2;
        int oy = (th - sh) / 2;
        using (var g = Graphics.FromImage(dst)) {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.DrawImage(src, ox, oy, sw, sh);
        }
        return dst;
    }

    public static ExtractResult ExtractScene(string pkgPath, string fallbackPreviewPath, string outAssetPath, string outThumbPath) {
        var res = new ExtractResult();
        Bitmap chosen = null;
        try {
            if (File.Exists(pkgPath)) {
                using (var fs = File.OpenRead(pkgPath))
                using (var br = new BinaryReader(fs)) {
                    int vlen = br.ReadInt32();
                    br.ReadBytes(vlen);
                    int cnt = br.ReadInt32();
                    var entries = new List<PkgEntry>();
                    for (int i = 0; i < cnt; i++) {
                        int nlen = br.ReadInt32();
                        string name = Encoding.UTF8.GetString(br.ReadBytes(nlen));
                        int off = br.ReadInt32();
                        int sz = br.ReadInt32();
                        entries.Add(new PkgEntry { Name = name, Offset = off, Size = sz });
                    }
                    long dataStart = fs.Position;

                    // Rank .tex candidates: prefer non-bad names, non-spritesheet, largest image area
                    var texCandidates = new List<Tuple<double, PkgEntry>>();
                    foreach (var e in entries) {
                        if (!e.Name.EndsWith(".tex", StringComparison.OrdinalIgnoreCase)) continue;
                        if (e.Size < 256) continue;
                        fs.Position = dataStart + e.Offset;
                        byte[] hdr = br.ReadBytes(Math.Min(64, e.Size));
                        if (hdr.Length < 44) continue;
                        int flags = BitConverter.ToInt32(hdr, 22);
                        int imgW = BitConverter.ToInt32(hdr, 34);
                        int imgH = BitConverter.ToInt32(hdr, 38);
                        if (imgW <= 0 || imgH <= 0) continue;
                        double score = (double)imgW * imgH;
                        if (IsBadTexName(e.Name)) score *= 0.01;
                        if ((flags & 4) != 0) score *= 0.15; // spritesheet penalty
                        if (e.Name.ToLowerInvariant().Contains("bg") || e.Name.ToLowerInvariant().Contains("background")) score *= 1.5;
                        texCandidates.Add(Tuple.Create(score, e));
                    }
                    texCandidates.Sort((a, b) => b.Item1.CompareTo(a.Item1));

                    foreach (var cand in texCandidates) {
                        fs.Position = dataStart + cand.Item2.Offset;
                        byte[] raw = br.ReadBytes(cand.Item2.Size);
                        try {
                            Bitmap decoded = DecodeTex(raw);
                            if (decoded != null && decoded.Width >= 200 && decoded.Height >= 150) {
                                chosen = decoded;
                                res.SourceTex = cand.Item2.Name;
                                break;
                            }
                            if (decoded != null) decoded.Dispose();
                        } catch { }
                    }
                }
            }

            if (chosen == null && !string.IsNullOrEmpty(fallbackPreviewPath) && File.Exists(fallbackPreviewPath)) {
                using (var img = Image.FromFile(fallbackPreviewPath)) {
                    chosen = new Bitmap(img);
                    res.SourceTex = Path.GetFileName(fallbackPreviewPath);
                }
            }

            if (chosen == null) {
                res.Ok = false;
                res.Error = "No decodable static image found";
                return res;
            }

            using (Bitmap finalBmp = ResizeMax(chosen, 2560, 1440)) {
                long q = 88;
                SaveJpeg(finalBmp, outAssetPath, q);
                var fi = new FileInfo(outAssetPath);
                if (fi.Length > 3600000) {
                    SaveJpeg(finalBmp, outAssetPath, 78);
                    fi = new FileInfo(outAssetPath);
                }
                res.Width = finalBmp.Width;
                res.Height = finalBmp.Height;
                res.SizeBytes = fi.Length;

                using (Bitmap thumb = MakeThumb(finalBmp, 320, 180)) {
                    SaveJpeg(thumb, outThumbPath, 75);
                }

                string pHex, bHex, cHex, xHex;
                ExtractPalette(finalBmp, out pHex, out bHex, out cHex, out xHex);
                res.PrimaryHex = pHex;
                res.BgHex = bHex;
                res.CardHex = cHex;
                res.CodeHex = xHex;
                res.Ok = true;
            }
        } catch (Exception ex) {
            res.Ok = false;
            res.Error = ex.Message;
        } finally {
            if (chosen != null) chosen.Dispose();
        }
        return res;
    }
}
'@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies System.Drawing

$catalog = @()
$dirs = Get-ChildItem -Path $WorkshopDir -Directory | Sort-Object Name

foreach ($d in $dirs) {
    $id = $d.Name
    $pj = Join-Path $d.FullName 'project.json'
    if (-not (Test-Path $pj)) { continue }
    $meta = $null
    try { $meta = Get-Content $pj -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
    $type = if ($meta.type) { $meta.type.ToLowerInvariant() } else { '' }
    # Only include static/scene wallpapers (skip video, web, and pure preset duplicates with dependency)
    if ($meta.dependency) { continue }
    if ($type -ne 'scene') { continue }

    $title = if ($meta.title) { [string]$meta.title } else { $id }
    $pkgPath = Join-Path $d.FullName 'scene.pkg'
    $previewFile = Get-ChildItem -Path $d.FullName -Filter 'preview.*' -ErrorAction SilentlyContinue | Select-Object -First 1
    $previewPath = if ($previewFile) { $previewFile.FullName } else { '' }

    $outAsset = Join-Path $assetsDir ("wp_$id.jpg")
    $outThumb = Join-Path $thumbsDir ("wp_$id.jpg")

    $r = [WeTexExtractor]::ExtractScene($pkgPath, $previewPath, $outAsset, $outThumb)
    if ($r.Ok) {
        $catalog += [PSCustomObject]@{
            id = $id
            title = $title
            asset = "assets/wp_$id.jpg"
            thumb = "thumbs/wp_$id.jpg"
            width = $r.Width
            height = $r.Height
            sizeBytes = $r.SizeBytes
            sourceTex = $r.SourceTex
            palette = [PSCustomObject]@{
                primary = $r.PrimaryHex
                background = $r.BgHex
                card = $r.CardHex
                codeForeground = $r.CodeHex
            }
        }
        Write-Output "OK  $id | $($r.Width)x$($r.Height) | $([Math]::Round($r.SizeBytes/1KB))KB | $title"
    } else {
        Write-Output "SKIP $id | $($r.Error) | $title"
    }
}

$outCatalog = [PSCustomObject]@{
    workshopDir = $WorkshopDir
    updatedAt = (Get-Date).ToString('o')
    count = $catalog.Count
    wallpapers = $catalog
}

$catalogPath = Join-Path $assetsDir 'catalog.json'
$json = ConvertTo-Json -InputObject $outCatalog -Depth 5
[IO.File]::WriteAllText($catalogPath, $json, [Text.UTF8Encoding]::new($false))
Write-Output "DONE: Extracted $($catalog.Count) static wallpapers to $catalogPath"
