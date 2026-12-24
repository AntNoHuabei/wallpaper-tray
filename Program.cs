using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace WallpaperTray
{
    static class NativeMethods
    {
        public const int SPI_SETDESKWALLPAPER = 0x0014;
        public const int SPIF_UPDATEINIFILE = 0x01;
        public const int SPIF_SENDCHANGE = 0x02;

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("shcore.dll")]
        public static extern int SetProcessDpiAwareness(int awareness);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDPIAware();
    }

    public class AppConfig
    {
        public int intervalMinutes = 1;
        public bool paused = false;
        public List<string> sources = new List<string> { "chromecast", "bing", "wikimedia", "custom" };
    }

    public class WallpaperItem
    {
        public string pool = "";
        public string sourceLabel = "";
        public string title = "";
        public string detail = "";
        public string url = "";
        public string localPath = "";
    }

    public class CurrentRecord
    {
        public string source = "";
        public string title = "";
        public string detail = "";
        public string url = "";
        public string file = "";
        public int width = 0;
        public int height = 0;
        public long bytes = 0;
        public string updatedAt = "";
    }

    public class TrayAppContext : ApplicationContext
    {
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValueName = "WallpaperTray";
        private const string UserAgent = "AntigravityDesktopWallpaperTray/1.0 (Windows Desktop)";

        private readonly string _appDir;
        private readonly string _dataDir;
        private readonly string _cacheDir;
        private readonly string _sharedCustomDir;
        private readonly string _sharedPluginDataDir;
        private readonly string _configPath;
        private readonly string _historyPath;
        private readonly string _currentPath;
        private readonly string _logPath;

        private readonly JavaScriptSerializer _json = new JavaScriptSerializer { MaxJsonLength = 20 * 1024 * 1024 };
        private readonly Random _rng = new Random();
        private readonly object _rngLock = new object();
        private readonly Encoding _utf8NoBom = new UTF8Encoding(false);

        private AppConfig _config;
        private List<string> _history = new List<string>();
        private CurrentRecord _current = null;
        private int _isRotating = 0;

        private NotifyIcon _trayIcon;
        private Icon _appIcon;
        private System.Windows.Forms.Timer _timer;
        private ContextMenuStrip _menu;
        private Control _uiDispatcher;

        private ToolStripMenuItem _statusItem;
        private ToolStripMenuItem _nextItem;
        private ToolStripMenuItem _pauseItem;
        private ToolStripMenuItem _saveItem;
        private ToolStripMenuItem _autostartItem;
        private readonly Dictionary<int, ToolStripMenuItem> _intervalItems = new Dictionary<int, ToolStripMenuItem>();
        private readonly Dictionary<string, ToolStripMenuItem> _sourceItems = new Dictionary<string, ToolStripMenuItem>();

        public TrayAppContext()
        {
            _appDir = AppDomain.CurrentDomain.BaseDirectory;
            _dataDir = Path.Combine(_appDir, "data");
            _cacheDir = Path.Combine(_appDir, "wallpapers");
            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string pluginRoot = Path.Combine(userProfile, @".gemini\config\plugins\google-wallpapers");
            _sharedPluginDataDir = Path.Combine(pluginRoot, "data");
            _sharedCustomDir = Directory.Exists(pluginRoot)
                ? Path.Combine(pluginRoot, "custom-wallpapers")
                : Path.Combine(_appDir, "custom-wallpapers");

            Directory.CreateDirectory(_dataDir);
            Directory.CreateDirectory(_cacheDir);
            Directory.CreateDirectory(_sharedCustomDir);

            _configPath = Path.Combine(_dataDir, "config.json");
            _historyPath = Path.Combine(_dataDir, "history.json");
            _currentPath = Path.Combine(_dataDir, "current.json");
            _logPath = Path.Combine(_dataDir, "app.log");

            LoadConfig();
            LoadHistory();
            EnsureAutostartOnFirstRun();

            BuildTrayUi();
            SetupTimer();

            // Trigger an initial rotation shortly after startup so tray icon appears immediately
            Task.Run(async () =>
            {
                await Task.Delay(500);
                if (!_config.paused)
                {
                    await RotateWallpaperAsync(false);
                }
            });
        }

        private void BuildTrayUi()
        {
            _uiDispatcher = new Control();
            IntPtr _ = _uiDispatcher.Handle;

            _appIcon = CreateTrayIcon();
            _menu = new ContextMenuStrip();

            _statusItem = new ToolStripMenuItem("正在准备 4K 桌面壁纸...");
            _statusItem.Enabled = false;
            _menu.Items.Add(_statusItem);
            _menu.Items.Add(new ToolStripSeparator());

            _nextItem = new ToolStripMenuItem("立即换一张", null, OnNextClick);
            _menu.Items.Add(_nextItem);

            _pauseItem = new ToolStripMenuItem(_config.paused ? "继续自动轮换" : "暂停自动轮换", null, OnPauseToggleClick);
            _menu.Items.Add(_pauseItem);

            ToolStripMenuItem intervalMenu = new ToolStripMenuItem("切换间隔");
            int[] intervals = new int[] { 1, 3, 5, 15, 30, 60 };
            string[] intervalLabels = new string[] { "1 分钟", "3 分钟", "5 分钟", "15 分钟", "30 分钟", "1 小时" };
            for (int i = 0; i < intervals.Length; i++)
            {
                int mins = intervals[i];
                ToolStripMenuItem item = new ToolStripMenuItem(intervalLabels[i]);
                item.Checked = (_config.intervalMinutes == mins);
                item.Click += (s, e) => SetIntervalMinutes(mins);
                _intervalItems[mins] = item;
                intervalMenu.DropDownItems.Add(item);
            }
            _menu.Items.Add(intervalMenu);

            ToolStripMenuItem sourceMenu = new ToolStripMenuItem("壁纸图库");
            AddSourceMenuItem(sourceMenu, "chromecast", "Google Chromecast 4K 风景");
            AddSourceMenuItem(sourceMenu, "bing", "Bing 4K UHD 每日精选");
            AddSourceMenuItem(sourceMenu, "wikimedia", "Wikimedia 自然与野生动物");
            AddSourceMenuItem(sourceMenu, "custom", "本地收藏夹");
            _menu.Items.Add(sourceMenu);

            _menu.Items.Add(new ToolStripSeparator());

            _saveItem = new ToolStripMenuItem("收藏当前壁纸", null, OnSaveCurrentClick);
            _saveItem.Enabled = false;
            _menu.Items.Add(_saveItem);

            ToolStripMenuItem openFolderItem = new ToolStripMenuItem("打开本地收藏夹", null, OnOpenCustomFolderClick);
            _menu.Items.Add(openFolderItem);

            _autostartItem = new ToolStripMenuItem("开机自动启动", null, OnAutostartToggleClick);
            _autostartItem.Checked = IsAutostartEnabled();
            _menu.Items.Add(_autostartItem);

            _menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem exitItem = new ToolStripMenuItem("退出", null, OnExitClick);
            _menu.Items.Add(exitItem);

            _trayIcon = new NotifyIcon();
            _trayIcon.Icon = _appIcon;
            _trayIcon.Text = "4K 桌面壁纸轮换器";
            _trayIcon.ContextMenuStrip = _menu;
            _trayIcon.Visible = true;
            _trayIcon.DoubleClick += OnNextClick;
        }

        private void AddSourceMenuItem(ToolStripMenuItem parent, string key, string label)
        {
            ToolStripMenuItem item = new ToolStripMenuItem(label);
            item.Checked = _config.sources.Contains(key);
            item.Click += (s, e) => ToggleSource(key);
            _sourceItems[key] = item;
            parent.DropDownItems.Add(item);
        }

        private Icon CreateTrayIcon()
        {
            using (Bitmap bmp = new Bitmap(32, 32))
            using (Graphics g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);

                using (GraphicsPath rounded = CreateRoundedRect(new Rectangle(2, 2, 28, 28), 7))
                {
                    using (LinearGradientBrush sky = new LinearGradientBrush(
                        new Rectangle(2, 2, 28, 28),
                        Color.FromArgb(66, 133, 244),
                        Color.FromArgb(52, 168, 83),
                        45f))
                    {
                        g.FillPath(sky, rounded);
                    }

                    g.SetClip(rounded);
                    using (SolidBrush sun = new SolidBrush(Color.FromArgb(255, 243, 176)))
                    {
                        g.FillEllipse(sun, 19, 6, 7, 7);
                    }
                    using (SolidBrush m1 = new SolidBrush(Color.FromArgb(230, 30, 41, 59)))
                    {
                        Point[] pts1 = new Point[] { new Point(1, 30), new Point(11, 14), new Point(20, 23), new Point(26, 16), new Point(32, 30) };
                        g.FillPolygon(m1, pts1);
                    }
                    using (SolidBrush m2 = new SolidBrush(Color.FromArgb(245, 15, 23, 42)))
                    {
                        Point[] pts2 = new Point[] { new Point(1, 31), new Point(14, 19), new Point(24, 27), new Point(32, 21), new Point(32, 31) };
                        g.FillPolygon(m2, pts2);
                    }
                    g.ResetClip();
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    return (Icon)Icon.FromHandle(hIcon).Clone();
                }
                finally
                {
                    NativeMethods.DestroyIcon(hIcon);
                }
            }
        }

        private GraphicsPath CreateRoundedRect(Rectangle bounds, int radius)
        {
            int d = radius * 2;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(bounds.X, bounds.Y, d, d, 180, 90);
            path.AddArc(bounds.Right - d, bounds.Y, d, d, 270, 90);
            path.AddArc(bounds.Right - d, bounds.Bottom - d, d, d, 0, 90);
            path.AddArc(bounds.X, bounds.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        private void SetupTimer()
        {
            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = Math.Max(1, _config.intervalMinutes) * 60 * 1000;
            _timer.Tick += (s, e) =>
            {
                if (!_config.paused)
                {
                    Task.Run(() => RotateWallpaperAsync(false));
                }
            };
            _timer.Enabled = !_config.paused;
        }

        private void OnNextClick(object sender, EventArgs e)
        {
            Task.Run(() => RotateWallpaperAsync(true));
        }

        private void OnPauseToggleClick(object sender, EventArgs e)
        {
            _config.paused = !_config.paused;
            SaveConfig();
            _pauseItem.Text = _config.paused ? "继续自动轮换" : "暂停自动轮换";
            _timer.Enabled = !_config.paused;
            WriteLog(_config.paused ? "Paused auto-rotation." : "Resumed auto-rotation.");
        }

        private void SetIntervalMinutes(int minutes)
        {
            _config.intervalMinutes = minutes;
            SaveConfig();
            foreach (KeyValuePair<int, ToolStripMenuItem> kv in _intervalItems)
            {
                kv.Value.Checked = (kv.Key == minutes);
            }
            _timer.Stop();
            _timer.Interval = minutes * 60 * 1000;
            if (!_config.paused) _timer.Start();
            WriteLog("Updated interval to " + minutes + " min.");
        }

        private void ToggleSource(string key)
        {
            if (_config.sources.Contains(key))
            {
                if (_config.sources.Count <= 1)
                {
                    ShowBalloon("至少保留一个壁纸图库", ToolTipIcon.Warning);
                    return;
                }
                _config.sources.Remove(key);
            }
            else
            {
                _config.sources.Add(key);
            }
            SaveConfig();
            foreach (KeyValuePair<string, ToolStripMenuItem> kv in _sourceItems)
            {
                kv.Value.Checked = _config.sources.Contains(kv.Key);
            }
            WriteLog("Active sources: " + string.Join(", ", _config.sources.ToArray()));
        }

        private void OnSaveCurrentClick(object sender, EventArgs e)
        {
            if (_current == null || string.IsNullOrEmpty(_current.file) || !File.Exists(_current.file))
            {
                ShowBalloon("当前还没有可收藏的壁纸", ToolTipIcon.Info);
                return;
            }
            try
            {
                Directory.CreateDirectory(_sharedCustomDir);
                string ext = Path.GetExtension(_current.file);
                if (string.IsNullOrEmpty(ext)) ext = ".jpg";
                string safeTitle = Regex.Replace(_current.title ?? "wallpaper", @"[^\w\-\u4e00-\u9fa5]+", "_").Trim('_');
                if (safeTitle.Length > 40) safeTitle = safeTitle.Substring(0, 40);
                if (string.IsNullOrEmpty(safeTitle)) safeTitle = "wallpaper";
                string fileName = string.Format("saved-{0}-{1}{2}", DateTime.Now.ToString("yyyyMMdd-HHmmss"), safeTitle, ext);
                string destPath = Path.Combine(_sharedCustomDir, fileName);
                File.Copy(_current.file, destPath, true);
                ShowBalloon("已收藏到本地收藏夹：" + fileName, ToolTipIcon.Info);
                WriteLog("Saved favorite: " + destPath);
            }
            catch (Exception ex)
            {
                ShowBalloon("收藏失败：" + ex.Message, ToolTipIcon.Error);
            }
        }

        private void OnOpenCustomFolderClick(object sender, EventArgs e)
        {
            try
            {
                Directory.CreateDirectory(_sharedCustomDir);
                Process.Start("explorer.exe", _sharedCustomDir);
            }
            catch (Exception ex)
            {
                WriteLog("WARN: Failed to open folder: " + ex.Message);
            }
        }

        private void OnAutostartToggleClick(object sender, EventArgs e)
        {
            bool enable = !IsAutostartEnabled();
            SetAutostart(enable);
            _autostartItem.Checked = IsAutostartEnabled();
        }

        private void OnExitClick(object sender, EventArgs e)
        {
            _timer.Stop();
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
            if (_appIcon != null) _appIcon.Dispose();
            if (_uiDispatcher != null) _uiDispatcher.Dispose();
            ExitThread();
        }

        private void EnsureAutostartOnFirstRun()
        {
            string marker = Path.Combine(_dataDir, ".autostart-initialized");
            if (!File.Exists(marker))
            {
                SetAutostart(true);
                try { File.WriteAllText(marker, DateTime.Now.ToString("o"), _utf8NoBom); } catch { }
            }
        }

        private bool IsAutostartEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    if (key == null) return false;
                    object val = key.GetValue(RunValueName);
                    return val != null && !string.IsNullOrEmpty(val.ToString());
                }
            }
            catch { return false; }
        }

        private void SetAutostart(bool enable)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key == null) return;
                    if (enable)
                    {
                        string exePath = Process.GetCurrentProcess().MainModule.FileName;
                        key.SetValue(RunValueName, "\"" + exePath + "\"");
                    }
                    else
                    {
                        key.DeleteValue(RunValueName, false);
                    }
                }
            }
            catch (Exception ex)
            {
                WriteLog("WARN: Autostart toggle failed: " + ex.Message);
            }
        }

        private void InvokeUi(Action action)
        {
            try
            {
                if (_uiDispatcher != null && !_uiDispatcher.IsDisposed && _uiDispatcher.IsHandleCreated)
                {
                    if (_uiDispatcher.InvokeRequired)
                    {
                        _uiDispatcher.BeginInvoke(action);
                    }
                    else
                    {
                        action();
                    }
                }
            }
            catch { }
        }

        private void ShowBalloon(string text, ToolTipIcon icon)
        {
            InvokeUi(() =>
            {
                try
                {
                    _trayIcon.BalloonTipTitle = "4K 桌面壁纸";
                    _trayIcon.BalloonTipText = text;
                    _trayIcon.BalloonTipIcon = icon;
                    _trayIcon.ShowBalloonTip(2500);
                }
                catch { }
            });
        }

        private async Task RotateWallpaperAsync(bool manualTrigger)
        {
            if (Interlocked.CompareExchange(ref _isRotating, 1, 0) != 0)
            {
                return;
            }

            InvokeUi(() =>
            {
                _nextItem.Enabled = false;
                _nextItem.Text = "正在拉取 4K 壁纸...";
            });

            try
            {
                Dictionary<string, List<WallpaperItem>> pools = BuildPools();
                List<string> keys = new List<string>(pools.Keys);
                if (keys.Count == 0)
                {
                    WriteLog("ERROR: No wallpaper pools available.");
                    if (manualTrigger) ShowBalloon("暂时无法连接壁纸图库，请稍后再试", ToolTipIcon.Warning);
                    return;
                }

                WallpaperItem picked = null;
                string savedPath = null;
                int imgW = 0, imgH = 0;
                long imgBytes = 0;

                string stamp = DateTime.Now.ToString("yyyyMMdd-HHmmss");
                string tmpFile = Path.Combine(_dataDir, "tmp-download.bin");

                for (int attempt = 1; attempt <= 10; attempt++)
                {
                    string poolKey = keys[NextRandom(keys.Count)];
                    List<WallpaperItem> list = pools[poolKey];
                    WallpaperItem cand = list[NextRandom(list.Count)];

                    if (_history.Contains(cand.url) && attempt <= 6)
                    {
                        continue;
                    }

                    try
                    {
                        string ext = ".jpg";
                        if (!string.IsNullOrEmpty(cand.localPath))
                        {
                            ext = Path.GetExtension(cand.localPath).ToLowerInvariant();
                            if (ext == ".jpeg") ext = ".jpg";
                            if (ext != ".jpg" && ext != ".png" && ext != ".bmp")
                            {
                                continue;
                            }
                            string target = Path.Combine(_cacheDir, "desktop-wall-" + stamp + ext);
                            if (!ValidateAndCopyImage(cand.localPath, target, out imgW, out imgH, out imgBytes))
                            {
                                continue;
                            }
                            savedPath = target;
                            picked = cand;
                            break;
                        }
                        else
                        {
                            if (File.Exists(tmpFile)) File.Delete(tmpFile);
                            await DownloadFileAsync(cand.url, tmpFile);
                            string target = Path.Combine(_cacheDir, "desktop-wall-" + stamp + ".jpg");
                            if (!ValidateAndCopyImage(tmpFile, target, out imgW, out imgH, out imgBytes))
                            {
                                continue;
                            }
                            savedPath = target;
                            picked = cand;
                            break;
                        }
                    }
                    catch (Exception ex)
                    {
                        WriteLog(string.Format("WARN: Attempt {0} failed for [{1}] {2}: {3}", attempt, poolKey, cand.url, ex.Message));
                    }
                }

                try { if (File.Exists(tmpFile)) File.Delete(tmpFile); } catch { }

                if (picked == null || string.IsNullOrEmpty(savedPath))
                {
                    WriteLog("ERROR: Failed to fetch a valid wallpaper after 10 attempts.");
                    if (manualTrigger) ShowBalloon("换图失败，请检查网络连接", ToolTipIcon.Warning);
                    return;
                }

                ApplyDesktopWallpaper(savedPath);

                // Clean up older wallpaper files
                try
                {
                    string keepName = Path.GetFileName(savedPath);
                    foreach (string f in Directory.GetFiles(_cacheDir, "desktop-wall-*.*"))
                    {
                        if (!string.Equals(Path.GetFileName(f), keepName, StringComparison.OrdinalIgnoreCase))
                        {
                            try { File.Delete(f); } catch { }
                        }
                    }
                }
                catch { }

                _history.Remove(picked.url);
                _history.Add(picked.url);
                if (_history.Count > 100)
                {
                    _history.RemoveRange(0, _history.Count - 100);
                }
                SaveHistory();

                _current = new CurrentRecord
                {
                    source = picked.sourceLabel,
                    title = picked.title,
                    detail = picked.detail,
                    url = picked.url,
                    file = savedPath,
                    width = imgW,
                    height = imgH,
                    bytes = imgBytes,
                    updatedAt = DateTime.Now.ToString("o")
                };
                WriteJson(_currentPath, _current);

                string shortTitle = string.IsNullOrEmpty(picked.title) ? picked.sourceLabel : picked.title;
                if (shortTitle.Length > 34) shortTitle = shortTitle.Substring(0, 34) + "...";
                string statusText = string.Format("{0} · {1} ({2}x{3})", picked.sourceLabel, shortTitle, imgW, imgH);
                string tooltipText = "4K 桌面壁纸: " + shortTitle;
                if (tooltipText.Length > 63) tooltipText = tooltipText.Substring(0, 63);

                InvokeUi(() =>
                {
                    _statusItem.Text = statusText;
                    _trayIcon.Text = tooltipText;
                    _saveItem.Enabled = true;
                });

                WriteLog(string.Format("OK: [{0}] {1} ({2}x{3}, {4} KB)", picked.sourceLabel, picked.title, imgW, imgH, imgBytes / 1024));
            }
            catch (Exception ex)
            {
                WriteLog("ERROR: Unexpected error in RotateWallpaperAsync: " + ex.Message);
            }
            finally
            {
                InvokeUi(() =>
                {
                    _nextItem.Text = "立即换一张";
                    _nextItem.Enabled = true;
                });
                Interlocked.Exchange(ref _isRotating, 0);
            }
        }

        private void ApplyDesktopWallpaper(string fullPath)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Control Panel\Desktop", true))
                {
                    if (key != null)
                    {
                        key.SetValue("WallpaperStyle", "10"); // Fill (no distortion)
                        key.SetValue("TileWallpaper", "0");
                    }
                }
            }
            catch (Exception ex)
            {
                WriteLog("WARN: Failed setting WallpaperStyle: " + ex.Message);
            }

            bool ok = NativeMethods.SystemParametersInfo(
                NativeMethods.SPI_SETDESKWALLPAPER,
                0,
                fullPath,
                NativeMethods.SPIF_UPDATEINIFILE | NativeMethods.SPIF_SENDCHANGE);

            if (!ok)
            {
                throw new Exception("SystemParametersInfo failed with Win32 error " + Marshal.GetLastWin32Error());
            }
        }

        private bool ValidateAndCopyImage(string inputPath, string outputPath, out int width, out int height, out long bytes)
        {
            width = 0;
            height = 0;
            bytes = 0;
            using (Image img = Image.FromFile(inputPath))
            {
                width = img.Width;
                height = img.Height;
                if (width < 1200 || height < 720 || width < height)
                {
                    return false;
                }
            }
            File.Copy(inputPath, outputPath, true);
            bytes = new FileInfo(outputPath).Length;
            return bytes > 1024;
        }

        private async Task DownloadFileAsync(string url, string destPath)
        {
            using (WebClient wc = new WebClient())
            {
                wc.Headers.Add("User-Agent", UserAgent);
                await wc.DownloadFileTaskAsync(new Uri(url), destPath);
            }
        }

        private string DownloadStringSync(string url)
        {
            using (WebClient wc = new WebClient())
            {
                wc.Encoding = Encoding.UTF8;
                wc.Headers.Add("User-Agent", UserAgent);
                return wc.DownloadString(url);
            }
        }

        private Dictionary<string, List<WallpaperItem>> BuildPools()
        {
            Dictionary<string, List<WallpaperItem>> pools = new Dictionary<string, List<WallpaperItem>>();
            List<string> active = new List<string>(_config.sources);

            if (active.Contains("chromecast"))
            {
                List<WallpaperItem> list = LoadChromecastPool();
                if (list.Count > 0) pools["chromecast"] = list;
            }
            if (active.Contains("bing"))
            {
                List<WallpaperItem> list = LoadBingPool();
                if (list.Count > 0) pools["bing"] = list;
            }
            if (active.Contains("wikimedia"))
            {
                List<WallpaperItem> list = LoadWikimediaPool();
                if (list.Count > 0) pools["wikimedia"] = list;
            }
            if (active.Contains("custom"))
            {
                List<WallpaperItem> list = LoadCustomPool();
                if (list.Count > 0) pools["custom"] = list;
            }
            return pools;
        }

        private void SeedCacheFromSharedPlugin(string fileName, string localCachePath)
        {
            if (File.Exists(localCachePath)) return;
            string sharedPath = Path.Combine(_sharedPluginDataDir, fileName);
            if (File.Exists(sharedPath))
            {
                try { File.Copy(sharedPath, localCachePath, false); } catch { }
            }
        }

        private List<WallpaperItem> LoadChromecastPool()
        {
            List<WallpaperItem> result = new List<WallpaperItem>();
            string cachePath = Path.Combine(_dataDir, "chromecast.json");
            SeedCacheFromSharedPlugin("chromecast.json", cachePath);

            bool needFetch = !File.Exists(cachePath) || (DateTime.Now - File.GetLastWriteTime(cachePath)).TotalDays > 7;
            if (needFetch)
            {
                try
                {
                    string raw = DownloadStringSync("https://raw.githubusercontent.com/dconnolly/chromecast-backgrounds/master/backgrounds.json");
                    if (raw.Length > 1024) File.WriteAllText(cachePath, raw, _utf8NoBom);
                }
                catch (Exception ex) { WriteLog("WARN: Chromecast refresh failed: " + ex.Message); }
            }
            if (!File.Exists(cachePath)) return result;

            try
            {
                ArrayList arr = _json.Deserialize<ArrayList>(File.ReadAllText(cachePath, _utf8NoBom));
                if (arr != null)
                {
                    foreach (object obj in arr)
                    {
                        Dictionary<string, object> dict = obj as Dictionary<string, object>;
                        if (dict == null || !dict.ContainsKey("url")) continue;
                        string rawUrl = Convert.ToString(dict["url"]);
                        string url4k = UpgradeChromecastUrl(rawUrl);
                        string author = dict.ContainsKey("author") ? Convert.ToString(dict["author"]) : "";
                        result.Add(new WallpaperItem
                        {
                            pool = "chromecast",
                            sourceLabel = "Google Chromecast 4K",
                            title = string.IsNullOrEmpty(author) ? "Google Landscape" : ("Photo by " + author),
                            url = url4k
                        });
                    }
                }
            }
            catch (Exception ex) { WriteLog("WARN: Parse chromecast failed: " + ex.Message); }
            return result;
        }

        private string UpgradeChromecastUrl(string url)
        {
            if (Regex.IsMatch(url, @"/s\d+[^/]*/")) return Regex.Replace(url, @"/s\d+[^/]*/", "/w3840-h2160-c/");
            if (Regex.IsMatch(url, @"=s\d+.*$")) return Regex.Replace(url, @"=s\d+.*$", "=w3840-h2160-c");
            if (Regex.IsMatch(url, @"=w\d+.*$")) return Regex.Replace(url, @"=w\d+.*$", "=w3840-h2160-c");
            return url;
        }

        private List<WallpaperItem> LoadBingPool()
        {
            List<WallpaperItem> result = new List<WallpaperItem>();
            string cachePath = Path.Combine(_dataDir, "bing.json");
            SeedCacheFromSharedPlugin("bing.json", cachePath);

            bool needFetch = !File.Exists(cachePath) || (DateTime.Now - File.GetLastWriteTime(cachePath)).TotalHours > 12;
            if (needFetch)
            {
                Dictionary<string, Dictionary<string, string>> byUrl = new Dictionary<string, Dictionary<string, string>>();
                if (File.Exists(cachePath))
                {
                    try
                    {
                        ArrayList oldArr = _json.Deserialize<ArrayList>(File.ReadAllText(cachePath, _utf8NoBom));
                        if (oldArr != null)
                        {
                            foreach (object obj in oldArr)
                            {
                                Dictionary<string, object> d = obj as Dictionary<string, object>;
                                if (d == null || !d.ContainsKey("url")) continue;
                                string u = Convert.ToString(d["url"]);
                                if (!byUrl.ContainsKey(u))
                                {
                                    byUrl[u] = new Dictionary<string, string>
                                    {
                                        { "title", d.ContainsKey("title") ? Convert.ToString(d["title"]) : "Bing 4K" },
                                        { "copyright", d.ContainsKey("copyright") ? Convert.ToString(d["copyright"]) : "" },
                                        { "url", u }
                                    };
                                }
                            }
                        }
                    }
                    catch { }
                }

                int[] idxs = new int[] { 0, 7 };
                string[] ccs = new string[] { "us", "cn", "jp", "de", "gb" };
                foreach (int idx in idxs)
                {
                    foreach (string cc in ccs)
                    {
                        try
                        {
                            string api = string.Format("https://www.bing.com/HPImageArchive.aspx?format=js&idx={0}&n=8&cc={1}", idx, cc);
                            string raw = DownloadStringSync(api);
                            Dictionary<string, object> root = _json.Deserialize<Dictionary<string, object>>(raw);
                            if (root == null || !root.ContainsKey("images")) continue;
                            ArrayList imgs = root["images"] as ArrayList;
                            if (imgs == null) continue;
                            foreach (object imObj in imgs)
                            {
                                Dictionary<string, object> im = imObj as Dictionary<string, object>;
                                if (im == null || !im.ContainsKey("urlbase")) continue;
                                string u = "https://www.bing.com" + Convert.ToString(im["urlbase"]) + "_UHD.jpg";
                                if (!byUrl.ContainsKey(u))
                                {
                                    byUrl[u] = new Dictionary<string, string>
                                    {
                                        { "title", im.ContainsKey("title") ? Convert.ToString(im["title"]) : "Bing 4K" },
                                        { "copyright", im.ContainsKey("copyright") ? Convert.ToString(im["copyright"]) : "" },
                                        { "url", u }
                                    };
                                }
                            }
                        }
                        catch { }
                    }
                }

                if (byUrl.Count > 0)
                {
                    List<Dictionary<string, string>> saved = new List<Dictionary<string, string>>(byUrl.Values);
                    if (saved.Count > 120) saved = saved.GetRange(saved.Count - 120, 120);
                    WriteJson(cachePath, saved);
                }
            }

            if (!File.Exists(cachePath)) return result;
            try
            {
                ArrayList arr = _json.Deserialize<ArrayList>(File.ReadAllText(cachePath, _utf8NoBom));
                if (arr != null)
                {
                    foreach (object obj in arr)
                    {
                        Dictionary<string, object> d = obj as Dictionary<string, object>;
                        if (d == null || !d.ContainsKey("url")) continue;
                        result.Add(new WallpaperItem
                        {
                            pool = "bing",
                            sourceLabel = "Bing 4K UHD",
                            title = d.ContainsKey("title") ? Convert.ToString(d["title"]) : "Bing 4K",
                            detail = d.ContainsKey("copyright") ? Convert.ToString(d["copyright"]) : "",
                            url = Convert.ToString(d["url"])
                        });
                    }
                }
            }
            catch (Exception ex) { WriteLog("WARN: Parse bing failed: " + ex.Message); }
            return result;
        }

        private List<WallpaperItem> LoadWikimediaPool()
        {
            List<WallpaperItem> result = new List<WallpaperItem>();
            string cachePath = Path.Combine(_dataDir, "wikimedia.json");
            SeedCacheFromSharedPlugin("wikimedia.json", cachePath);

            bool needFetch = !File.Exists(cachePath) || (DateTime.Now - File.GetLastWriteTime(cachePath)).TotalDays > 7;
            if (needFetch)
            {
                string[] cats = new string[]
                {
                    "Category:Featured_pictures_of_mammals",
                    "Category:Featured_pictures_of_birds",
                    "Category:Featured_pictures_of_natural_phenomena",
                    "Category:Featured_pictures_of_landscapes",
                    "Category:Featured_pictures_of_mountains",
                    "Category:Featured_pictures_of_waterfalls"
                };
                HashSet<string> seen = new HashSet<string>();
                List<Dictionary<string, string>> collected = new List<Dictionary<string, string>>();

                foreach (string cat in cats)
                {
                    try
                    {
                        string api = "https://commons.wikimedia.org/w/api.php?action=query&generator=categorymembers&gcmtitle=" +
                            Uri.EscapeDataString(cat) + "&gcmtype=file&gcmlimit=80&prop=imageinfo&iiprop=url|size|mime&iiurlwidth=3840&format=json";
                        string raw = DownloadStringSync(api);
                        Dictionary<string, object> root = _json.Deserialize<Dictionary<string, object>>(raw);
                        if (root == null || !root.ContainsKey("query")) continue;
                        Dictionary<string, object> query = root["query"] as Dictionary<string, object>;
                        if (query == null || !query.ContainsKey("pages")) continue;
                        Dictionary<string, object> pages = query["pages"] as Dictionary<string, object>;
                        if (pages == null) continue;

                        foreach (object pObj in pages.Values)
                        {
                            Dictionary<string, object> page = pObj as Dictionary<string, object>;
                            if (page == null || !page.ContainsKey("imageinfo")) continue;
                            ArrayList iis = page["imageinfo"] as ArrayList;
                            if (iis == null || iis.Count == 0) continue;
                            Dictionary<string, object> ii = iis[0] as Dictionary<string, object>;
                            if (ii == null) continue;
                            string mime = ii.ContainsKey("mime") ? Convert.ToString(ii["mime"]) : "";
                            if (mime != "image/jpeg") continue;
                            int w = ii.ContainsKey("width") ? Convert.ToInt32(ii["width"]) : 0;
                            int h = ii.ContainsKey("height") ? Convert.ToInt32(ii["height"]) : 0;
                            if (w < 1920 || h < 1080 || ((double)w / h) < 1.25) continue;

                            string u = (ii.ContainsKey("thumburl") && !string.IsNullOrEmpty(Convert.ToString(ii["thumburl"])))
                                ? Convert.ToString(ii["thumburl"])
                                : Convert.ToString(ii["url"]);
                            if (string.IsNullOrEmpty(u) || seen.Contains(u)) continue;
                            seen.Add(u);

                            string rawTitle = page.ContainsKey("title") ? Convert.ToString(page["title"]) : "Wikimedia Photo";
                            string cleanTitle = Regex.Replace(Regex.Replace(rawTitle, @"^File:", ""), @"\.[a-zA-Z0-9]+$", "");
                            collected.Add(new Dictionary<string, string>
                            {
                                { "title", cleanTitle },
                                { "category", cat.Replace("Category:Featured_pictures_of_", "") },
                                { "url", u }
                            });
                        }
                    }
                    catch { }
                }

                if (collected.Count > 0)
                {
                    WriteJson(cachePath, collected);
                }
            }

            if (!File.Exists(cachePath)) return result;
            try
            {
                ArrayList arr = _json.Deserialize<ArrayList>(File.ReadAllText(cachePath, _utf8NoBom));
                if (arr != null)
                {
                    foreach (object obj in arr)
                    {
                        Dictionary<string, object> d = obj as Dictionary<string, object>;
                        if (d == null || !d.ContainsKey("url")) continue;
                        string cat = d.ContainsKey("category") ? Convert.ToString(d["category"]) : "nature";
                        result.Add(new WallpaperItem
                        {
                            pool = "wikimedia",
                            sourceLabel = "Wikimedia (" + cat + ")",
                            title = d.ContainsKey("title") ? Convert.ToString(d["title"]) : "Wikimedia Featured",
                            url = Convert.ToString(d["url"])
                        });
                    }
                }
            }
            catch (Exception ex) { WriteLog("WARN: Parse wikimedia failed: " + ex.Message); }
            return result;
        }

        private List<WallpaperItem> LoadCustomPool()
        {
            List<WallpaperItem> result = new List<WallpaperItem>();
            if (!Directory.Exists(_sharedCustomDir)) return result;

            foreach (string f in Directory.GetFiles(_sharedCustomDir))
            {
                string ext = Path.GetExtension(f).ToLowerInvariant();
                if (ext == ".jpg" || ext == ".jpeg" || ext == ".png" || ext == ".bmp")
                {
                    result.Add(new WallpaperItem
                    {
                        pool = "custom",
                        sourceLabel = "本地收藏夹",
                        title = Path.GetFileNameWithoutExtension(f),
                        detail = f,
                        url = "local://" + Path.GetFileName(f),
                        localPath = f
                    });
                }
            }
            return result;
        }

        private int NextRandom(int maxExclusive)
        {
            lock (_rngLock)
            {
                return _rng.Next(maxExclusive);
            }
        }

        private void LoadConfig()
        {
            if (!File.Exists(_configPath))
            {
                _config = new AppConfig();
                SaveConfig();
                return;
            }
            try
            {
                AppConfig loaded = _json.Deserialize<AppConfig>(File.ReadAllText(_configPath, _utf8NoBom));
                _config = loaded ?? new AppConfig();
                if (_config.intervalMinutes < 1) _config.intervalMinutes = 1;
                if (_config.sources == null || _config.sources.Count == 0)
                {
                    _config.sources = new List<string> { "chromecast", "bing", "wikimedia", "custom" };
                }
            }
            catch
            {
                _config = new AppConfig();
            }
        }

        private void SaveConfig()
        {
            WriteJson(_configPath, _config);
        }

        private void LoadHistory()
        {
            if (!File.Exists(_historyPath)) return;
            try
            {
                List<string> loaded = _json.Deserialize<List<string>>(File.ReadAllText(_historyPath, _utf8NoBom));
                if (loaded != null) _history = loaded;
            }
            catch { }
        }

        private void SaveHistory()
        {
            WriteJson(_historyPath, _history);
        }

        private void WriteJson(string path, object obj)
        {
            try
            {
                File.WriteAllText(path, _json.Serialize(obj), _utf8NoBom);
            }
            catch { }
        }

        private void WriteLog(string msg)
        {
            try
            {
                string line = string.Format("[{0}] {1}", DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"), msg);
                List<string> lines = new List<string>();
                if (File.Exists(_logPath))
                {
                    string[] existing = File.ReadAllLines(_logPath, _utf8NoBom);
                    int start = Math.Max(0, existing.Length - 99);
                    for (int i = start; i < existing.Length; i++) lines.Add(existing[i]);
                }
                lines.Add(line);
                File.WriteAllLines(_logPath, lines.ToArray(), _utf8NoBom);
            }
            catch { }
        }
    }

    static class Program
    {
        [STAThread]
        static void Main()
        {
            try { NativeMethods.SetProcessDpiAwareness(1); }
            catch
            {
                try { NativeMethods.SetProcessDPIAware(); } catch { }
            }

            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | SecurityProtocolType.Tls12;
            ServicePointManager.DefaultConnectionLimit = 8;

            bool createdNew;
            using (Mutex mutex = new Mutex(true, @"Local\AntigravityDesktopWallpaperTray_SingleInstance", out createdNew))
            {
                if (!createdNew)
                {
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayAppContext());
            }
        }
    }
}
