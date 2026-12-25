param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('fetch-index', 'download-image', 'process-local', 'fetch-thumbs')]
    [string]$Action,
    [string]$Source = 'all',
    [string]$IndexDir = '',
    [string]$Url = '',
    [string]$InputPath = '',
    [string]$OutAsset = '',
    [string]$OutThumb = '',
    [string]$InputJson = '',
    [int]$TimeoutMs = 15000
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)

$csharp = @'
using System;
using System.Collections;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public class AuroraOnlineHelper {
    private const string UserAgent = "AuroraWallpaper/3.0 (Windows; Antigravity)";
    private static readonly Encoding Utf8NoBom = new UTF8Encoding(false);

    static AuroraOnlineHelper() {
        try {
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | SecurityProtocolType.Tls12;
            ServicePointManager.DefaultConnectionLimit = 12;
        } catch { }
    }

    private static JavaScriptSerializer NewJson() {
        return new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
    }

    private static string Sha256Short(string input) {
        using (var sha = SHA256.Create()) {
            byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(input ?? ""));
            var sb = new StringBuilder(8);
            for (int i = 0; i < 4; i++) sb.Append(hash[i].ToString("x2"));
            return sb.ToString();
        }
    }

    private static byte[] HttpGetBytes(string url, int timeoutMs, int maxBytes) {
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = "GET";
        req.UserAgent = UserAgent;
        req.Timeout = timeoutMs;
        req.ReadWriteTimeout = timeoutMs;
        req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
        req.AllowAutoRedirect = true;

        using (var resp = (HttpWebResponse)req.GetResponse())
        using (var stream = resp.GetResponseStream())
        using (var ms = new MemoryStream()) {
            if (stream == null) throw new Exception("Empty HTTP response stream");
            byte[] buf = new byte[32768];
            int total = 0;
            int read;
            while ((read = stream.Read(buf, 0, buf.Length)) > 0) {
                total += read;
                if (total > maxBytes) throw new Exception("Response exceeded max allowed size");
                ms.Write(buf, 0, read);
            }
            return ms.ToArray();
        }
    }

    private static string HttpGetString(string url, int timeoutMs) {
        byte[] data = HttpGetBytes(url, timeoutMs, 12 * 1024 * 1024);
        return Encoding.UTF8.GetString(data);
    }

    private static void WriteAtomicText(string path, string content) {
        string dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        string tmp = path + ".tmp." + Guid.NewGuid().ToString("N").Substring(0, 6);
        File.WriteAllText(tmp, content, Utf8NoBom);
        if (File.Exists(path)) File.Delete(path);
        File.Move(tmp, path);
    }

    private static string UpgradeChromecastUrl(string url, string sizeParam) {
        if (string.IsNullOrEmpty(url)) return url;
        if (Regex.IsMatch(url, @"/s\d+[^/]*/")) return Regex.Replace(url, @"/s\d+[^/]*/", "/" + sizeParam + "/");
        if (Regex.IsMatch(url, @"=s\d+.*$")) return Regex.Replace(url, @"=s\d+.*$", "=" + sizeParam);
        if (Regex.IsMatch(url, @"=w\d+.*$")) return Regex.Replace(url, @"=w\d+.*$", "=" + sizeParam);
        return url;
    }

    private static Dictionary<string, object> FetchChromecast(string indexDir, int timeoutMs) {
        var res = new Dictionary<string, object>();
        try {
            string raw = HttpGetString("https://raw.githubusercontent.com/dconnolly/chromecast-backgrounds/master/backgrounds.json", timeoutMs);
            var json = NewJson();
            var arr = json.Deserialize<ArrayList>(raw);
            var items = new List<Dictionary<string, object>>();
            var seen = new HashSet<string>();

            if (arr != null) {
                foreach (object obj in arr) {
                    var dict = obj as Dictionary<string, object>;
                    if (dict == null || !dict.ContainsKey("url")) continue;
                    string rawUrl = Convert.ToString(dict["url"]);
                    if (string.IsNullOrEmpty(rawUrl)) continue;
                    string fullUrl = UpgradeChromecastUrl(rawUrl, "w3840-h2160-c");
                    string thumbUrl = UpgradeChromecastUrl(rawUrl, "w360-h202-c");
                    if (!seen.Add(fullUrl)) continue;

                    string author = dict.ContainsKey("author") ? Convert.ToString(dict["author"]) : "";
                    string title = string.IsNullOrWhiteSpace(author) ? "Google Landscape" : ("Photo by " + author.Trim());
                    string id = "cc:" + Sha256Short(fullUrl);

                    items.Add(new Dictionary<string, object> {
                        { "id", id },
                        { "source", "chromecast" },
                        { "sourceLabel", "Chromecast 4K" },
                        { "title", title },
                        { "detail", author ?? "" },
                        { "fullUrl", fullUrl },
                        { "thumbUrl", thumbUrl }
                    });
                }
            }

            if (items.Count == 0) throw new Exception("Chromecast index returned 0 items");

            var doc = new Dictionary<string, object> {
                { "source", "chromecast" },
                { "updatedAt", DateTime.UtcNow.ToString("o") },
                { "count", items.Count },
                { "items", items }
            };
            WriteAtomicText(Path.Combine(indexDir, "chromecast.json"), json.Serialize(doc));
            res["ok"] = true;
            res["count"] = items.Count;
        } catch (Exception ex) {
            res["ok"] = false;
            res["error"] = ex.Message;
        }
        return res;
    }

    private static Dictionary<string, object> FetchBing(string indexDir, int timeoutMs) {
        var res = new Dictionary<string, object>();
        try {
            var json = NewJson();
            string indexPath = Path.Combine(indexDir, "bing.json");
            var byUrl = new Dictionary<string, Dictionary<string, object>>();
            var order = new List<string>();

            if (File.Exists(indexPath)) {
                try {
                    var oldDoc = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(indexPath, Utf8NoBom));
                    if (oldDoc != null && oldDoc.ContainsKey("items")) {
                        var oldItems = oldDoc["items"] as ArrayList;
                        if (oldItems != null) {
                            foreach (object obj in oldItems) {
                                var d = obj as Dictionary<string, object>;
                                if (d == null || !d.ContainsKey("fullUrl")) continue;
                                string u = Convert.ToString(d["fullUrl"]);
                                if (!string.IsNullOrEmpty(u) && !byUrl.ContainsKey(u)) {
                                    byUrl[u] = d;
                                    order.Add(u);
                                }
                            }
                        }
                    }
                } catch { }
            }

            int[] idxs = new[] { 0, 7 };
            string[] ccs = new[] { "us", "cn", "jp", "de", "gb" };
            int perReqTimeout = Math.Min(timeoutMs, 10000);
            int fetchedCalls = 0;

            foreach (int idx in idxs) {
                foreach (string cc in ccs) {
                    try {
                        string api = string.Format("https://www.bing.com/HPImageArchive.aspx?format=js&idx={0}&n=8&cc={1}", idx, cc);
                        string raw = HttpGetString(api, perReqTimeout);
                        var root = json.Deserialize<Dictionary<string, object>>(raw);
                        if (root == null || !root.ContainsKey("images")) continue;
                        var imgs = root["images"] as ArrayList;
                        if (imgs == null) continue;
                        fetchedCalls++;
                        foreach (object imObj in imgs) {
                            var im = imObj as Dictionary<string, object>;
                            if (im == null || !im.ContainsKey("urlbase")) continue;
                            string urlbase = Convert.ToString(im["urlbase"]);
                            if (string.IsNullOrEmpty(urlbase)) continue;
                            string fullUrl = "https://www.bing.com" + urlbase + "_UHD.jpg";
                            string thumbUrl = "https://www.bing.com" + urlbase + "_400x240.jpg";
                            if (!byUrl.ContainsKey(fullUrl)) {
                                string title = im.ContainsKey("title") ? Convert.ToString(im["title"]) : "Bing 4K";
                                string copyright = im.ContainsKey("copyright") ? Convert.ToString(im["copyright"]) : "";
                                byUrl[fullUrl] = new Dictionary<string, object> {
                                    { "id", "bing:" + Sha256Short(fullUrl) },
                                    { "source", "bing" },
                                    { "sourceLabel", "Bing 4K" },
                                    { "title", string.IsNullOrWhiteSpace(title) ? "Bing 4K" : title.Trim() },
                                    { "detail", copyright ?? "" },
                                    { "fullUrl", fullUrl },
                                    { "thumbUrl", thumbUrl }
                                };
                                order.Add(fullUrl);
                            }
                        }
                    } catch { }
                }
            }

            if (order.Count == 0) throw new Exception("Bing API returned 0 images");
            if (order.Count > 120) {
                order = order.GetRange(order.Count - 120, 120);
            }
            var items = new List<Dictionary<string, object>>();
            for (int i = order.Count - 1; i >= 0; i--) {
                items.Add(byUrl[order[i]]);
            }

            var doc = new Dictionary<string, object> {
                { "source", "bing" },
                { "updatedAt", DateTime.UtcNow.ToString("o") },
                { "count", items.Count },
                { "items", items }
            };
            WriteAtomicText(indexPath, json.Serialize(doc));
            res["ok"] = true;
            res["count"] = items.Count;
            res["fetchedCalls"] = fetchedCalls;
        } catch (Exception ex) {
            res["ok"] = false;
            res["error"] = ex.Message;
        }
        return res;
    }

    private static Dictionary<string, object> FetchWikimedia(string indexDir, int timeoutMs) {
        var res = new Dictionary<string, object>();
        try {
            var json = NewJson();
            string[] cats = new[] {
                "Category:Featured_pictures_of_mammals",
                "Category:Featured_pictures_of_birds",
                "Category:Featured_pictures_of_natural_phenomena",
                "Category:Featured_pictures_of_landscapes",
                "Category:Featured_pictures_of_mountains",
                "Category:Featured_pictures_of_waterfalls"
            };
            var seen = new HashSet<string>();
            var items = new List<Dictionary<string, object>>();
            int perReqTimeout = Math.Min(timeoutMs, 12000);

            foreach (string cat in cats) {
                try {
                    string api = "https://commons.wikimedia.org/w/api.php?action=query&generator=categorymembers&gcmtitle=" +
                        Uri.EscapeDataString(cat) + "&gcmtype=file&gcmlimit=60&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=2560&format=json";
                    string raw = HttpGetString(api, perReqTimeout);
                    var root = json.Deserialize<Dictionary<string, object>>(raw);
                    if (root == null || !root.ContainsKey("query")) continue;
                    var query = root["query"] as Dictionary<string, object>;
                    if (query == null || !query.ContainsKey("pages")) continue;
                    var pages = query["pages"] as Dictionary<string, object>;
                    if (pages == null) continue;

                    string catLabel = cat.Replace("Category:Featured_pictures_of_", "").Replace("_", " ");
                    foreach (object pObj in pages.Values) {
                        var page = pObj as Dictionary<string, object>;
                        if (page == null || !page.ContainsKey("imageinfo")) continue;
                        var iis = page["imageinfo"] as ArrayList;
                        if (iis == null || iis.Count == 0) continue;
                        var ii = iis[0] as Dictionary<string, object>;
                        if (ii == null) continue;
                        string mime = ii.ContainsKey("mime") ? Convert.ToString(ii["mime"]) : "";
                        if (mime != "image/jpeg") continue;
                        int w = ii.ContainsKey("width") ? Convert.ToInt32(ii["width"]) : 0;
                        int h = ii.ContainsKey("height") ? Convert.ToInt32(ii["height"]) : 0;
                        if (w < 1920 || h < 1080 || ((double)w / h) < 1.25) continue;

                        string fullUrl = (ii.ContainsKey("thumburl") && !string.IsNullOrEmpty(Convert.ToString(ii["thumburl"])))
                            ? Convert.ToString(ii["thumburl"])
                            : Convert.ToString(ii["url"]);
                        if (string.IsNullOrEmpty(fullUrl) || !seen.Add(fullUrl)) continue;

                        string thumbUrl = Regex.Replace(fullUrl, @"/\d+px-", "/360px-");
                        string rawTitle = page.ContainsKey("title") ? Convert.ToString(page["title"]) : "Wikimedia Photo";
                        string cleanTitle = Regex.Replace(Regex.Replace(rawTitle, @"^File:", ""), @"\.[a-zA-Z0-9]+$", "");

                        items.Add(new Dictionary<string, object> {
                            { "id", "wiki:" + Sha256Short(fullUrl) },
                            { "source", "wikimedia" },
                            { "sourceLabel", "Wikimedia" },
                            { "title", cleanTitle },
                            { "detail", catLabel },
                            { "fullUrl", fullUrl },
                            { "thumbUrl", thumbUrl }
                        });
                    }
                } catch { }
            }

            if (items.Count == 0) throw new Exception("Wikimedia API returned 0 images");

            var doc = new Dictionary<string, object> {
                { "source", "wikimedia" },
                { "updatedAt", DateTime.UtcNow.ToString("o") },
                { "count", items.Count },
                { "items", items }
            };
            WriteAtomicText(Path.Combine(indexDir, "wikimedia.json"), json.Serialize(doc));
            res["ok"] = true;
            res["count"] = items.Count;
        } catch (Exception ex) {
            res["ok"] = false;
            res["error"] = ex.Message;
        }
        return res;
    }

    public static string FetchIndexes(string source, string indexDir, int timeoutMs) {
        Directory.CreateDirectory(indexDir);
        var results = new Dictionary<string, object>();
        string s = (source ?? "all").ToLowerInvariant();
        if (s == "all" || s == "chromecast") results["chromecast"] = FetchChromecast(indexDir, timeoutMs);
        if (s == "all" || s == "bing") results["bing"] = FetchBing(indexDir, timeoutMs);
        if (s == "all" || s == "wikimedia") results["wikimedia"] = FetchWikimedia(indexDir, timeoutMs);

        var outObj = new Dictionary<string, object> {
            { "ok", true },
            { "results", results }
        };
        return NewJson().Serialize(outObj);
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

    private static Dictionary<string, string> ExtractPalette(Bitmap bmp) {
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
        return new Dictionary<string, string> {
            { "primary", Hex(pr, pg, pb) },
            { "background", Hex(br, bg, bb) },
            { "card", Hex(cr, cg, cb) },
            { "codeForeground", Hex(xr, xg, xb) }
        };
    }

    private static ImageCodecInfo GetJpegCodec() {
        foreach (var c in ImageCodecInfo.GetImageEncoders()) {
            if (c.MimeType == "image/jpeg") return c;
        }
        return null;
    }

    private static void SaveJpegAtomic(Bitmap bmp, string path, long quality) {
        string dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        string tmp = path + ".tmp." + Guid.NewGuid().ToString("N").Substring(0, 6);
        var codec = GetJpegCodec();
        using (var ep = new EncoderParameters(1)) {
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            bmp.Save(tmp, codec, ep);
        }
        if (File.Exists(path)) File.Delete(path);
        File.Move(tmp, path);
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

    private static Dictionary<string, object> SaveProcessedBitmap(Bitmap src, string outAsset, string outThumb, bool enforceLandscape) {
        var res = new Dictionary<string, object>();
        if (enforceLandscape && (src.Width < 1200 || src.Height < 720 || src.Width < src.Height)) {
            res["ok"] = false;
            res["error"] = string.Format("Image dimensions {0}x{1} do not meet landscape HD minimum (1200x720)", src.Width, src.Height);
            return res;
        }

        Bitmap finalBmp = ResizeMax(src, 2560, 1440);
        try {
            long finalSize = 0;
            if (!string.IsNullOrEmpty(outAsset)) {
                SaveJpegAtomic(finalBmp, outAsset, 88);
                var fi = new FileInfo(outAsset);
                if (fi.Length > 3600000) {
                    SaveJpegAtomic(finalBmp, outAsset, 78);
                    fi = new FileInfo(outAsset);
                }
                if (fi.Length > 3600000) {
                    using (Bitmap smaller = ResizeMax(finalBmp, 1920, 1080)) {
                        SaveJpegAtomic(smaller, outAsset, 80);
                        fi = new FileInfo(outAsset);
                        res["width"] = smaller.Width;
                        res["height"] = smaller.Height;
                    }
                } else {
                    res["width"] = finalBmp.Width;
                    res["height"] = finalBmp.Height;
                }
                finalSize = fi.Length;
            } else {
                res["width"] = src.Width;
                res["height"] = src.Height;
            }

            if (!string.IsNullOrEmpty(outThumb)) {
                using (Bitmap thumb = MakeThumb(finalBmp, 320, 180)) {
                    SaveJpegAtomic(thumb, outThumb, 75);
                }
            }

            res["ok"] = true;
            res["sizeBytes"] = finalSize;
            res["palette"] = ExtractPalette(finalBmp);
            return res;
        } finally {
            finalBmp.Dispose();
        }
    }

    public static string DownloadAndProcess(string url, string outAsset, string outThumb, int timeoutMs) {
        var json = NewJson();
        try {
            byte[] raw = HttpGetBytes(url, timeoutMs, 25 * 1024 * 1024);
            using (var ms = new MemoryStream(raw))
            using (var img = Image.FromStream(ms))
            using (var bmp = new Bitmap(img)) {
                var res = SaveProcessedBitmap(bmp, outAsset, outThumb, true);
                return json.Serialize(res);
            }
        } catch (Exception ex) {
            return json.Serialize(new Dictionary<string, object> {
                { "ok", false },
                { "error", ex.Message }
            });
        }
    }

    public static string ProcessLocal(string inputPath, string outThumb, string outAsset) {
        var json = NewJson();
        try {
            if (!File.Exists(inputPath)) throw new FileNotFoundException("Local image not found", inputPath);
            using (var img = Image.FromFile(inputPath))
            using (var bmp = new Bitmap(img)) {
                var res = SaveProcessedBitmap(bmp, outAsset, outThumb, false);
                if (string.IsNullOrEmpty(outAsset) && (bool)res["ok"]) {
                    res["sizeBytes"] = new FileInfo(inputPath).Length;
                }
                return json.Serialize(res);
            }
        } catch (Exception ex) {
            return json.Serialize(new Dictionary<string, object> {
                { "ok", false },
                { "error", ex.Message }
            });
        }
    }

    public static string FetchThumbsBatch(string inputJsonPath, int timeoutMs) {
        var json = NewJson();
        try {
            var arr = json.Deserialize<ArrayList>(File.ReadAllText(inputJsonPath, Utf8NoBom));
            var tasks = new List<Dictionary<string, string>>();
            if (arr != null) {
                foreach (object o in arr) {
                    var d = o as Dictionary<string, object>;
                    if (d == null) continue;
                    string id = d.ContainsKey("id") ? Convert.ToString(d["id"]) : "";
                    string url = d.ContainsKey("url") ? Convert.ToString(d["url"]) : "";
                    string outPath = d.ContainsKey("outPath") ? Convert.ToString(d["outPath"]) : "";
                    if (!string.IsNullOrEmpty(id) && !string.IsNullOrEmpty(url) && !string.IsNullOrEmpty(outPath)) {
                        tasks.Add(new Dictionary<string, string> {
                            { "id", id },
                            { "url", url },
                            { "outPath", outPath }
                        });
                    }
                }
            }

            var results = new ConcurrentDictionary<string, bool>();
            int perThumbTimeout = Math.Min(timeoutMs, 10000);
            Parallel.ForEach(tasks, new ParallelOptions { MaxDegreeOfParallelism = 4 }, item => {
                string id = item["id"];
                try {
                    byte[] raw = HttpGetBytes(item["url"], perThumbTimeout, 5 * 1024 * 1024);
                    using (var ms = new MemoryStream(raw))
                    using (var img = Image.FromStream(ms))
                    using (var bmp = new Bitmap(img))
                    using (var thumb = MakeThumb(bmp, 320, 180)) {
                        SaveJpegAtomic(thumb, item["outPath"], 75);
                    }
                    results[id] = true;
                } catch {
                    results[id] = false;
                }
            });

            var dict = new Dictionary<string, bool>();
            foreach (var kv in results) dict[kv.Key] = kv.Value;

            return json.Serialize(new Dictionary<string, object> {
                { "ok", true },
                { "results", dict }
            });
        } catch (Exception ex) {
            return json.Serialize(new Dictionary<string, object> {
                { "ok", false },
                { "error", ex.Message }
            });
        }
    }
}
'@

Add-Type -TypeDefinition $csharp -ReferencedAssemblies System.Drawing, System.Web.Extensions

switch ($Action) {
    'fetch-index' {
        Write-Output ([AuroraOnlineHelper]::FetchIndexes($Source, $IndexDir, $TimeoutMs))
    }
    'download-image' {
        Write-Output ([AuroraOnlineHelper]::DownloadAndProcess($Url, $OutAsset, $OutThumb, $TimeoutMs))
    }
    'process-local' {
        Write-Output ([AuroraOnlineHelper]::ProcessLocal($InputPath, $OutThumb, $OutAsset))
    }
    'fetch-thumbs' {
        Write-Output ([AuroraOnlineHelper]::FetchThumbsBatch($InputJson, $TimeoutMs))
    }
}
