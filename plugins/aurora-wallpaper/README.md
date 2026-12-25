# Aurora 多源动态壁纸（Antigravity 插件）

`aurora-wallpaper` v3.0.0 —— 融合 **Wallpaper Engine 本地静态壁纸**、**Google Chromecast 4K**、**Bing 4K UHD**、**Wikimedia Commons 精选摄影** 与 **本地收藏夹** 的 Antigravity 壁纸管理插件。

## 核心特性

- **五大图库统一混播与开关**：
  - **Wallpaper Engine**：自动检测 Steam 路径，提取本地静态壁纸（`.tex` / `scene.pkg`）
  - **Google Chromecast 4K**：700+ 张实拍风景摄影
  - **Bing 4K UHD**：全球多地区每日精选超清壁纸
  - **Wikimedia Commons**：精选哺乳动物、鸟类、自然奇观、山川、瀑布、风光横版摄影
  - **本地收藏夹**（`assets/custom/`）：一键收藏喜欢的在线壁纸，也支持直接拖入本地图片
- **按需下载 & 严格存储封顶**：
  - 只缓存轻量文本索引，切到某张在线壁纸时才按需下载并自动缩放压至 **≤ 3.6 MiB**（满足 Antigravity 4 MiB 主题限制）与提取 4 色自适应主题配色
  - 在线原图缓存 LRU 自动保留 **最近 10 张**，在线缩略图缓存上限 **300 张**，总占用可控
  - 内置 `.NET` 下载助手自动继承 Windows 系统代理、15 秒超时保护、失败自动重试与离线降级
- **交互式切换面板（MCP App）**：
  - 5 源轮播开关与数量统计、分来源标签页与分页浏览（每页 24 张）、渐进缩略图加载
  - 定时自动轮播（支持 `√数量` 多源均衡加权随机）、透明度调节、显示位置（聊天/主页/全部）、自适应配色开关、一键收藏与快速打开本地收藏夹

## 环境要求

- Windows 10 / 11
- 已安装 **Antigravity**
- 已安装 **Node.js**（命令行可用 `node`）
- *(可选)* Steam 版 **Wallpaper Engine**（不安装也可直接使用 3 大在线 4K 图库与本地收藏夹）

## 快速安装

### 方式一：运行安装脚本（推荐）

双击运行本目录下的 `install.bat`，脚本会自动将插件复制到：

```text
%USERPROFILE%\.gemini\config\plugins\aurora-wallpaper
```

### 方式二：手动复制

将整个 `aurora-wallpaper` 目录复制到：

```text
C:\Users\<你的用户名>\.gemini\config\plugins\aurora-wallpaper
```

## 启用与使用

1. 重启 Antigravity（或在 **Plugins / Customizations** 中刷新），确认 **Aurora 多源动态壁纸** 插件已启用。
2. 进入 **Settings > Appearance > Preset**，选中主题预设 **`Wallpaper Engine · 动态壁纸`**。
3. 在对话中输入 **`打开壁纸切换面板`**（或从左侧边栏 / 右侧面板 `+` 菜单打开 **壁纸切换**），首次启动会自动在后台同步在线 4K 图库索引。
4. 支持自然语言控制，例如：
   - 「打开壁纸切换面板」
   - 「从 Bing 4K 随机换一张壁纸」 / 「换一张 Chromecast 风景」
   - 「收藏当前壁纸」
   - 「只轮播 Bing 和 Wallpaper Engine，每 15 分钟自动切换」
