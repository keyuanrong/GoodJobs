# GoodJobs 求职控制台

一个在电脑上运行的求职辅助工具。根据本地规则筛选 BOSS 直聘、智联招聘和前程无忧的职位。默认只记录结果，不发送消息或简历。当前版本适合小范围试用。

## 新手从这里开始

**[下载介绍视频《多行业求职全流程》](https://github.com/keyuanrong/resume-agent/releases/download/v2026.1216.4/GoodJobs-Tour.mp4)**（1 分 34 秒，约 25 MB） · [查看发布说明和文件校验值](https://github.com/keyuanrong/resume-agent/releases/tag/v2026.1216.4)

视频从选择简历、在本机分析开始，演示如何调整岗位和评分条件、只在 BOSS 直聘打招呼，以及查看处理记录。公司黑名单从 00:41 开始，七天去重从 01:20 开始。片中的岗位和沟通记录均为示例。

桌面版内置浏览器、三平台脚本和 Python 运行环境。**完整解压，双击打开**，无需安装 Python、油猴或脚本，也不用输入命令。

| 电脑 | 点击下载桌面版 | 双击打开 |
| --- | --- | --- |
| Windows x64 | [Windows 一体版（约 178 MB）](https://github.com/keyuanrong/resume-agent/releases/download/v2026.1216.4/GoodJobs-Windows-x64.zip) | `GoodJobs.exe`，请保留同一文件夹中的其他文件 |
| Apple 芯片 Mac（M 系列） | [Mac 一体版（约 142 MB）](https://github.com/keyuanrong/resume-agent/releases/download/v2026.1216.4/GoodJobs-macOS-arm64.zip) | `GoodJobs.app`，访达里可能显示为 GoodJobs |

请按表格选择压缩包。GitHub 的「Code → Download ZIP」和「Source code」提供开发用源码。

试用包尚未使用 GoodJobs 的发行证书签名。Mac 版只有本地签名，未使用 Apple Developer ID 签名，也未完成 Apple 公证。系统可能提醒核实来源或阻止启动。请通过可信渠道获取应用。

1. **保存条件**　在 GoodJobs 控制台输入一个岗位名，保留首次使用的默认设置「只筛选，不发送」和每个关键词 3 个岗位，点「保存筛选条件」。也可以选择本机简历生成关键词和评分规则。
2. **登录运行**　点控制台右侧的招聘平台。首次使用时，在 GoodJobs 打开的窗口里登录该平台。进入职位搜索页，点左下角「开始」。倒计时期间可以调整地区、薪资，运行中可暂停或继续。
3. **查看结果**　回到控制台，点顶部「处理记录」查看评分和跳过原因。可在 GoodJobs 菜单选择「返回控制台」，或按 Mac 的 `⌘+1`、Windows 的 `Ctrl+1`。

结束时先暂停任务，再点控制台右上角「退出应用」。关闭控制台主窗口也会退出整个应用。下次打开会保留已保存的设置，请先确认发送模式再点「开始」。

### 遇到问题

- **浏览器里已经登录了，应用还要登录**　GoodJobs 与日常浏览器分开保存登录信息。首次使用每个平台、登录过期或出现验证时，请在应用内按网站提示操作。
- **找不到「开始」**　从 GoodJobs 控制台打开平台，确认已登录并进入职位搜索页。应届生和校招外链需要本人处理。
- **无法启动**　请确认压缩包与电脑系统匹配并已完整解压。Windows 版请从解压后的文件夹内启动，单独复制 `GoodJobs.exe` 无法运行。

## 开启自动发送前

检查平台已有简历、当前关键词、排除词和最低匹配分。选择「自动发送」、勾选允许的平台并保存。之后在相应平台点击「开始」会执行真实操作。只筛选模式可以查看三个平台，不会占用新的七天发送去重记录。

| 平台 | 自动发送的行为 | 需要本人处理的情况 |
| --- | --- | --- |
| BOSS 直聘 | 向符合条件且未联系过的岗位发起首次沟通 | 无法确认搜索词时请先手动搜索。源码版还需允许浏览器打开职位详情窗口 |
| 智联招聘 | 核对右侧详情与岗位链接后点击「立即投递」，使用智联简历和平台默认招呼 | 旧版链接列表只筛选。遇到确认、补充信息或回执不明时手动核对 |
| 前程无忧 | 按真实岗位 ID 关联职位描述，核实后使用平台简历投递 | 应届生和校招外链请自行登录并申请。缺少可靠 ID 或完整描述时跳过 |

- 三个平台都不自动回复，不上传本机简历。遇到登录、验证或访问限制请先在网站自行处理。
- 「打招呼」与「已投递」分开统计。「已投递」表示网站显示了明确的投递回执，不代表招聘方已读。遇到「继续沟通」、选择简历或其他无法确认结果的提示，请到招聘网站核对投递记录。
- 更改筛选条件后重新开始。发送结果不明时，请先在网站检查，避免重复联系。旧版 BOSS 浏览记录可能保留至七天到期。清空去重会影响三个平台。
- 网站结构、账号权限和网站弹窗都可能影响识别与投递。建议先用「只筛选，不发送」核对结果。请遵守招聘平台使用规则和频率限制。

## 分享给其他人

只分享对应系统的原始桌面版压缩包。自行打包时，压缩包位于 `dist/`。请勿转发运行过的项目文件夹、个人配置、简历及网站登录数据。在共用电脑上请先退出招聘账号。桌面版与源码版分开保存，不会自动迁移原有数据。

- Mac 桌面版使用 `~/Library/Application Support/GoodJobs/`。
- Windows 桌面版使用 `%LOCALAPPDATA%\GoodJobs\`。
- 桌面版的 `Browser/` 子目录保存内置浏览器数据。源码版的配置和简历在项目的 `data/`，日志在项目根目录。

## 从源码运行（外部浏览器）

开发人员可以用 Python 3.10 及以上版本运行 `python launch.py`。首次启动会在本地创建虚拟环境并联网下载依赖。配置好开发环境后也可运行 `python main.py`，按 Ctrl+C 结束。保留的 `start_backend.bat`、`start_backend.command` 及 `dist/GoodJobs.zip` 均属于源码版。

源码版沿用外部浏览器和油猴。桌面版用户可跳过本节。

1. 在电脑浏览器安装 [Tampermonkey 扩展](https://www.tampermonkey.net/)，允许运行用户脚本。用同一浏览器打开[本地控制台](http://127.0.0.1:8000/)。若提示端口被占用，先退出旧版服务。
2. 点「安装或更新脚本」并在油猴中确认。若只下载到文件，可以在油猴管理面板中导入。只启用统一脚本，停用旧版单平台脚本。
3. 回到控制台点「刷新检测」。看到「脚本已连接」后刷新招聘网站，按前述步骤登录运行。检测仅确认脚本能响应，登录和账号验证仍需本人完成。

## 开发打包

在项目根目录选择需要的构建命令。输出位于 `dist/`，构建缓存位于 `build/`。桌面版打包时会自动生成统一脚本，并下载、校验对应平台的 Electron 运行环境。更新内置脚本需要重新打包。

**macOS**　在 Mac 上使用独立的 Python 环境。脚本用 PyInstaller 打包本地服务，生成 `GoodJobs.app` 和与构建环境架构对应的 `GoodJobs-macOS-<架构>.zip`。

```bash
python -m pip install -r requirements-macos.txt
python build_macos.py
```

**Windows x64**　运行 `python build_windows.py`。脚本会下载并校验嵌入式 Python 和锁定版本的依赖，生成 `GoodJobs-Windows-x64.zip`。

**源码版**　运行 `python build_unified_userscript.py` 更新项目中的统一脚本。运行 `python build_release.py` 生成供外部浏览器使用的 `GoodJobs.zip`。

## 开发与测试

已有本地环境可以安装 `requirements-dev.txt` 后运行测试。无须准备个人配置文件。

```bash
python -m pip install -r requirements-dev.txt
python build_unified_userscript.py
python -m unittest discover
node --test test_*.cjs
```

以下集成测试需要 Node 能载入 Playwright。请先构建相应的压缩包。

- **桌面版**　在对应系统上运行 `node tests/desktop_smoke.cjs`。测试会在临时用户目录启动解压后的 Electron 应用，验证三步引导、三平台只筛选、控制台统计、退出重启、设置与浏览器数据保留。
- **源码版**　安装 Chrome 后运行 `node tests/browser_smoke.cjs`。测试会临时解压 `GoodJobs.zip`、启动独立服务，验证三平台只筛选流程，以及智联和前程无忧的投递回执、控制台统计和处理记录。

两组测试都使用模拟招聘页面，无法验证真实账号登录、线上页面变化或实际发送结果。

适配器与本地接口说明见[架构说明](docs/ARCHITECTURE.md)。
