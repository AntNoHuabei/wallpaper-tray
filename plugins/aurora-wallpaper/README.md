# Aurora 多源动态壁纸（Antigravity 插件）

`aurora-wallpaper` v3.0.0 —— 融合 **Wallpaper Engine 本地静态壁纸**、**Google Chromecast 4K**、**Bing 4K UHD**、**Wikimedia Commons 精选摄影** 与 **本地收藏夹** 的 Antigravity 壁纸管理插件，同时支持 **深色（Dark）与浅色（Light）** 两种外观模式。

## 核心特性

- **五大图库统一混播与开关**：
  - **Wallpaper Engine**：自动检测 Steam 路径，提取本地静态壁纸（`.tex` / `scene.pkg`）
  - **Google Chromecast 4K**：700+ 张实拍风景摄影
  - **Bing 4K UHD**：全球多地区每日精选超清壁纸
  - **Wikimedia Commons**：精选哺乳动物、鸟类、自然奇观、山川、瀑布、风光横版摄影
  - **本地收藏夹**（`assets/custom/`）：一键收藏喜欢的在线壁纸，也支持直接拖入本地图片
- **深浅双模式自适应配色**：
  - 每次切换壁纸时同步生成配对的 `aurora-dark.json`（深色）与 `aurora-light.json`（浅色）主题，无论 Antigravity 使用深色还是浅色模式都能实时生效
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

## 启用与使用（重要）

> **⚠️ 必做步骤（否则点击壁纸背景不会变化！）**
>
> 安装完插件后，**必须先在 Antigravity 中选中本插件的主题预设 `Wallpaper Engine · 动态壁纸`**，壁纸切换才会生效：
>
> - **入口一（设置页）**：点击左下角 **Settings（设置）→ Appearance（外观）→ Preset（主题预设）**，在下拉列表中选择 **`Wallpaper Engine · 动态壁纸`**（请确保你当前所处的深色 Dark / 浅色 Light 模式下已选中该预设）。
> - **入口二（插件页一键应用）**：打开 **Plugins / Customizations → Aurora 多源动态壁纸 → Themes**，点击与你当前界面深浅模式一致的那张 **`Wallpaper Engine · 动态壁纸`** 卡片上的 **Apply** 按钮。

完成上述启用步骤后：

1. 重启 Antigravity（若刚安装未在列表看到插件/主题，重启一次即可刷新缓存），确认 **Aurora 多源动态壁纸** 插件已开启。
2. 在对话中输入 **`打开壁纸切换面板`**（或从左侧边栏 / 右侧面板 `+` 菜单打开 **壁纸切换**），首次启动会自动在后台同步在线 4K 图库索引。
3. 支持面板点击及自然语言控制，例如：
   - 「打开壁纸切换面板」
   - 「从 Bing 4K 随机换一张壁纸」 / 「换一张 Chromecast 风景」
   - 「收藏当前壁纸」
   - 「只轮播 Bing 和 Wallpaper Engine，每 15 分钟自动切换」

## 常见问题排查

- **点击壁纸后背景没有变化？**
  1. 首先检查 **Settings → Appearance → Preset** 是否已选中 **`Wallpaper Engine · 动态壁纸`**（切回 `Default` 或其他内置主题时，插件不会强制接管你的主题）。
  2. 如果你切换了 Antigravity 的 **Dark / Light（深浅色模式）**，需要在新模式下重新确认一次 Preset 为 **`Wallpaper Engine · 动态壁纸`**。
  3. 检查面板中的「显示位置」：若选的是 **聊天背景**，则仅对话区域显示壁纸；想主页也同步显示请选 **主页 + 聊天**。
