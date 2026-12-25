# WallpaperTray

> 轻量级 Windows 原生 4K 桌面壁纸自动轮换托盘工具（单文件仅 ~34 KB，零第三方依赖，高分屏清晰，开机自启）
>
> A lightweight native Windows system tray app (~34 KB single `.exe`, zero external dependencies) that automatically rotates your desktop wallpaper with curated 4K photography.

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D6?logo=windows)
![Runtime](https://img.shields.io/badge/.NET%20Framework-4.x%20Built--in-512BD4)
![License](https://img.shields.io/badge/License-MIT-green)

## 功能特性 / Features

- **多图库 4K 高清混播**（自动去重、过滤竖图与低分辨率图片）：
  - **Google Chromecast 4K 风景摄影**：原生请求 Google CDN `3840×2160` 超清实拍风景（700+ 张）
  - **Bing 4K UHD 每日精选**：拉取微软 Bing 全球多地区每日精选 `_UHD.jpg`（自然风光、野生动物、极地、人文纪实），并自动增量缓存
  - **Wikimedia Commons 精选摄影**：通过官方 MediaWiki API 拉取哺乳动物、鸟类、自然奇观、山川、瀑布、风光 6 大精选分类的高清横版摄影（`3840px`）
  - **本地收藏夹混播**：放入任意 `.jpg` / `.png` / `.bmp` 图片（例如你收藏的国家地理壁纸）即可自动加入轮换
- **极简轻量原生托盘**：
  - 单文件编译仅约 **34 KB**，基于 Windows 自带 `.NET Framework 4.x`，无需安装额外运行库
  - 原生 Win32 GUI（`/target:winexe`），**零控制台黑框闪烁**，支持 HiDPI 高分屏清晰渲染
  - 使用 Win32 `SystemParametersInfo` 无缝切换壁纸，自动设置填充模式（`WallpaperStyle=10`）防止画面拉伸
  - 单实例互斥锁（`Mutex`），防止重复运行出现多个托盘图标
- **便捷右键菜单**：
  - 实时显示当前壁纸来源、标题与分辨率（悬停托盘图标亦可查看）
  - **双击图标 / 立即换一张**：随时手动切图
  - **暂停 / 继续自动轮换**
  - **动态切换间隔**：支持 `1 分钟`、`3 分钟`、`5 分钟`、`15 分钟`、`30 分钟`、`1 小时`
  - **独立开关各图库**：随时勾选或取消任意图库
  - **一键收藏当前壁纸**：把喜欢的壁纸直接保存到本地收藏夹
  - **开机自动启动**：通过当前用户注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 控制，无需管理员权限

---

## 快速使用 / Quick Start

### 方式一：直接下载发布版（推荐）

1. 前往 [Releases](https://github.com/AntNoHuabei/wallpaper-tray/releases/latest) 下载最新的 `WallpaperTray.exe`。
2. 放到你喜欢的任意目录（例如 `D:\Tools\WallpaperTray\`），双击运行即可。
3. 程序会在右下角系统托盘显示一个蓝绿渐变山峰图标，自动拉取第一张 4K 壁纸并默认开启开机自启（可在右键菜单随时关闭）。

### 方式二：从源码本地编译

Windows 10 / 11 自带 `.NET Framework 4.x` 编译器（`csc.exe`），无需安装 Visual Studio 或 .NET SDK：

```powershell
git clone https://github.com/AntNoHuabei/wallpaper-tray.git
cd wallpaper-tray
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

编译完成后会在当前目录生成 `WallpaperTray.exe`，直接双击运行即可。

---

## 目录与配置说明 / Configuration

程序首次运行后会在自身所在目录生成以下子目录：

```text
WallpaperTray/
├── WallpaperTray.exe
├── wallpapers/           # 当前生效的桌面壁纸缓存（自动清理旧图）
├── custom-wallpapers/    # 本地壁纸收藏夹（若已安装 Antigravity google-wallpapers 插件则自动共享其收藏夹）
└── data/
    ├── config.json       # 轮换间隔、暂停状态、启用的图库列表
    ├── current.json      # 当前壁纸元数据（来源、标题、分辨率、原图链接）
    ├── history.json      # 最近 100 张轮换记录（用于防重复）
    └── app.log           # 运行日志（保留最近 100 行）
```

### `data/config.json` 示例

```json
{
  "intervalMinutes": 1,
  "paused": false,
  "sources": ["chromecast", "bing", "wikimedia", "custom"]
}
```

---

## 为什么不是传统 Windows 服务（Session 0）？

自 Windows Vista 起，Windows 引入了 **Session 0 隔离机制**，传统系统服务运行在无交互界面的 Session 0 中，无法直接调用 `SystemParametersInfo(SPI_SETDESKWALLPAPER)` 修改当前登录用户的桌面壁纸。

因此本工具采用 **当前用户会话常驻托盘 + `HKCU\...\Run` 开机自启** 的标准 Windows 桌面架构，既稳定可靠、支持多显示器与高分屏，又不需要管理员权限。

---

## Antigravity 配套插件 / Antigravity Plugin

仓库 `plugins/aurora-wallpaper/` 目录提供同源的 **Antigravity 多源动态壁纸插件（v3.0.0）**，将本项目的 4K 在线壁纸源（Google Chromecast 4K、Bing 4K UHD、Wikimedia 精选摄影）与本地 Wallpaper Engine 静态壁纸、本地收藏夹融合进 Antigravity 界面主题（同时支持深色/浅色模式）与可视化切换面板。

> **使用提示**：安装插件后，请先在 Antigravity 的 **Settings → Appearance → Preset** 中选择 **`Wallpaper Engine · 动态壁纸`**（或在插件详情页 **Themes** 中点击 **Apply**），切换壁纸才会生效。详见 [plugins/aurora-wallpaper/README.md](plugins/aurora-wallpaper/README.md)。

---

## 许可证 / License

[MIT License](LICENSE)
