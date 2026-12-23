# 平台适配与本地评分

## 运行路径

1. `static/` 控制台将关键词、筛选规则和平台授权一起提交给 `POST /api/strategy/manual`。简历分析使用 `resume_service.py` 和 `local_strategy_service.py`。控制台传入 `previewOnly: true`，预览不覆盖当前生效配置。
2. `product_store.py` 在 `data/` 保存本地配置。只使用已确认并且包含关键词的策略。未确认时 `GET /client-config` 返回空关键词和只筛选模式。
3. `web_script.js` 负责 BOSS 直聘。`multi_platform_test.user.js` 负责智联与前程无忧。`build_unified_userscript.py` 将两者合并为统一脚本。桌面版在打包时将脚本内置到招聘窗口，源码版由本地 `GET /goodjobs.user.js` 提供给油猴安装。
4. 浏览器按域名选择适配器，拉取当前策略与版本。三平台从职位页读取 `platform`、`title`、`company`、`salary` 和 `detail`。智联与前程无忧同时核对 `externalId`、`url` 和 `detailSource`。详情缺失时写入动作日志并跳过。
5. `POST /get-job-score` 调用 `core.py` 在本机评分。`delivery_policy.py` 对评分和 `POST /api/execution/plan` 使用同一套拦截规则。浏览器执行前再次核对任务、规则版本、平台开关、当前岗位与执行计划。修改策略后需要重新开始。
6. 评分和动作日志通过 `decisionId` 关联。没有评分的详情失败单独列入报告。仪表盘的「已查看」包括没有完成评分的岗位。「打招呼」和「已投递」分开计数，待核对的投递会保留七天去重记录。

## 一体化桌面版

- `build_macos.py` 通过 PyInstaller 打包本地服务，`build_windows.py` 随包提供嵌入式 Python 和依赖。二者共用 `build_electron.py` 校验 Electron 归档，并将统一脚本写入构建目录中的 `preload.cjs`。应用内无需安装油猴。构建命令见[开发打包](DEVELOPMENT.md#开发打包)。
- `shell/main.cjs` 作为 Electron 主进程启动 `desktop.py` 子进程。服务绑定 `127.0.0.1` 的系统分配端口，通过标准输出管道返回地址和本次启动的随机凭证。服务校验 `Host` 与 `X-GoodJobs-Session`。控制台使用独立的内存分区，主进程只为其同源请求附加凭证。`GET /api/app-info` 返回 `embedded: true` 时，控制台跳过脚本安装和检测，显示三步引导。
- `shell/sites.cjs` 限定各平台窗口的导航范围。招聘窗口使用独立的持久分区 `persist:boss`、`persist:zhaopin`、`persist:job51`，与日常浏览器分开登录。`app_paths.py` 分离程序资源和个人数据。桌面服务在导入业务模块前切换至用户的 GoodJobs 目录，内置浏览器数据保存在其 `Browser/` 子目录。
- `shell/preload.cjs` 在受支持的顶层页面中以沙箱和上下文隔离方式运行适配器，为其提供所需的 `GM_*` 接口。`shell/bridge.cjs` 核验发起请求的主框架、站点、方法、路径与平台。主进程只转发读取策略、读取去重控制、岗位评分、执行计划和动作日志请求。招聘页面无法通过该接口修改策略或读取简历。
- 任务的跨窗口共享状态按平台存放在主进程内存中，应用重启后需重新开始。重复启动应用会切回现有控制台。关闭控制台主窗口会退出应用。若表单有未保存的修改，主进程会请求确认。取消时保留表单和后台服务，确认退出后服务检测到父进程管道关闭并停止。

## 源码版与外部浏览器

`launch.py` 或 `main.py` 启动本地服务，数据沿用项目路径。浏览器通过油猴加载 `unified_platform.user.js`。`GET /api/app-info` 从本地脚本头部读取版本。统一脚本只在 `http://127.0.0.1:8000/` 的顶层窗口报告版本。控制台监听 `goodjobs:ready`，也可发送 `goodjobs:check` 主动查询。脚本未加载或旧版没有响应时提示检查安装。此协议只控制提示，不参与登录、评分和投递授权。源码版可在终端按 Ctrl+C 停止服务。

## 适配约束

- BOSS 桌面版为每次详情请求创建独立的后台窗口，只接收该窗口在时限内返回的对应岗位数据。搜索页跳转、关闭或请求结束时销毁后台窗口。外部浏览器通过请求 ID 和岗位路径核对详情回执。跨页保留的启动信号只在原标签生效。沟通尝试受同源锁和本地七天记录保护。
- 智联和前程无忧的进度与暂停状态按平台分开保存。只有刚发起的跳转、正确结果页和当前关键词匹配才会自动续跑。与平台无关的新页面不得抢占任务。
- 智联优先核对右侧详情的标题、公司、薪资、链接和正文。只有匹配的当前详情区允许点击投递。旧版详情标签要求请求标记、完整 ID 和 URL 一致。
- 前程无忧的搜索接口只按真实岗位 ID 补充描述。无绑定 ID 的卡片不能仅凭同名同薪资直接投递。详情页申请还要认领一次性请求，防止刷新重复执行。应届生与校招子站只提示手动处理。
- 前程无忧桌面版在搜索页加载前监听该页的 `/api/job/search-pc` 响应，仅在当前文档保留最近一次搜索的职位字段。读取当前行 `.joblist-item-job` 的 `sensorsdata` 时核对标题和薪资，再按 ID 关联同一关键词和页码下的详情。若网站先返回 HTML，再返回职位 JSON，应以网站成功加载的数据为准。
- 修改适配逻辑后先跑对应的 Node 测试，再重新生成统一脚本与试用包。`tests/desktop_smoke.cjs` 通过 Playwright 启动打包后的 Electron 应用，`tests/browser_smoke.cjs` 使用 Chrome 加载源码包。两者都使用模拟招聘页面，不能验证真实登录态、网站最新 DOM 或实际投递结果。

## 边界

服务仅监听本机回环地址，配置、简历和日志保存在本机。它面向每个人在自己的电脑上使用。没有共享实例的账号隔离和多用户权限管理。
