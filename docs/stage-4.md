# 阶段 4 · 安装设计模式

如果已经装过 `dsb-design-studio-probe`，先停用或移除它。两个包各有一个「◇ 设计模式」入口，同时启用会显示两条同名入口。

1. 在 DS Bot 0.4.9 打开 **设置 → 插件 → 已安装插件 → 添加插件**。
2. 输入 `file:<dsb-canvas-0.1.0.tgz 的绝对路径>`，点 **安装**，启用 `dsb-canvas`。如果提示需重启，完全退出再打开。侧栏入口出现后可开画布。
3. 左栏点 **◇ 设计模式**。主区显示带网格的画布，底部为创作输入条，右侧为节点参数、素材和运行记录。右上 **关闭** 返回原会话。
4. 可以用创作条写提示词、模拟生成，或在画布上添加六种节点并连线。第一次打开会显示「还没配置渠道 · 仅模拟」。语音仍为模拟；没有配置渠道时生图、生视频也只生成模拟结果。
5. 手动验收时，先在测试会话向上滚动并写一行草稿，打开设计模式，创作一次并保存。关掉面板核对草稿和滚动位置，再打开核对项目与运行记录。要卸载时关闭面板，在已安装插件中针对 `dsb-canvas` 选择 **移除**。数据单独保存在下述目录。

## 数据与渠道

安装后，工作台在 DS Bot 数据目录下使用 `plugin-data/dsb-canvas/`。同目录的 `document.json` 保存项目、图版本和运行记录，`blobs/` 保存素材文件。浏览器开发版旧数据不会导入。

可以把包内的 [config.example.json](../config.example.json) 复制到上述目录，重命名为 `config.local.json`，按[渠道配置说明](stage-2.md)填写。凭据值由启动 DS Bot 的环境提供。重启宿主后读取最新配置。空配置可完成模拟流程。

桌面面板将保存、运行、确认、查询、取件和素材请求发给同源的 DS Bot 宿主。开发版依然可以单独运行用于回归。装好插件后直接打开 DS Bot 侧栏，无需启动开发服务。

## 构建与复测

在仓库根目录运行 `npm ci`（首次）、`npm run build` 和 `npm pack --ignore-scripts --offline --cache dist/.npm-cache --pack-destination dist`。Windows PowerShell 拦截 npm 脚本时使用 `npm.cmd`。产物是 `dist/dsb-canvas-0.1.0.tgz`。

在 Node.js 24 环境运行 `node scripts/test-stage4.mjs "<DS Bot 0.4.9 的 app.asar 路径>"`。隔离测试从安装包归档只读加载原 UI loader、侧栏和 Connection 相关模块，使用临时数据和隔离浏览器凭据。接口见 [0.4.9 API 对照](stage-4-host-contract.md)。

已通过隔离挂载、模拟创作、导入和预览、存盘、关闭和重新打开。合成会话的草稿、滚动位置和 DOM 均保留。鉴权测试使用原 Connection 签发的临时 Cookie，Cordis 生命周期与凭据存储由测试夹具提供。

真实桌面安装、真实会话恢复和付费出片待验。阶段 0 的实机结果只适用于旧探针。
