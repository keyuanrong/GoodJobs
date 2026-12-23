# GoodJobs 开发指南

## 从源码运行（外部浏览器）

开发人员可以用 Python 3.10 及以上版本运行 `python launch.py`。首次启动会在本地创建虚拟环境并联网下载依赖。配置好开发环境后也可运行 `python main.py`，按 Ctrl+C 结束。保留的 `start_backend.bat`、`start_backend.command` 及 `dist/GoodJobs.zip` 均属于源码版。

源码版沿用外部浏览器和油猴。桌面版用户可跳过本节。

1. 在电脑浏览器安装 [Tampermonkey 扩展](https://www.tampermonkey.net/)，允许运行用户脚本。用同一浏览器打开[本地控制台](http://127.0.0.1:8000/)。若提示端口被占用，先退出旧版服务。
2. 点「安装或更新脚本」并在油猴中确认。若只下载到文件，可以在油猴管理面板中导入。从旧版升级时，先停用旧脚本，只启用一份「GoodJobs · 三平台统一脚本」，避免重复运行。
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
node --test tests/test_*.cjs
```

以下集成测试需要 Node 能载入 Playwright。请先构建相应的压缩包。

- **桌面版**　在对应系统上运行 `node tests/desktop_smoke.cjs`。测试会在临时用户目录启动解压后的 Electron 应用，验证三步引导、三平台只筛选、控制台统计、退出重启、设置与浏览器数据保留。
- **源码版**　安装 Chrome 后运行 `node tests/browser_smoke.cjs`。测试会临时解压 `GoodJobs.zip`、启动独立服务，验证三平台只筛选流程，以及智联和前程无忧的投递回执、控制台统计和处理记录。

两组测试都使用模拟招聘页面，无法验证真实账号登录、线上页面变化或实际发送结果。

在 macOS 上构建桌面版后，可单独运行 `node tests/job51_live_screen.cjs --live` 检查前程无忧真实网页。测试使用临时目录和未登录的浏览器，从首页开始，每个关键词筛选 3 条，逐条核对岗位 ID、职位名、公司和评分，并检查打招呼与投递次数均为 0。测试需要联网，网站要求登录或验证时无法通过。

适配器与本地接口说明见[架构说明](ARCHITECTURE.md)。
