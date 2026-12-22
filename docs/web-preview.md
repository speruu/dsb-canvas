# 无限画布 · 本地离线预览

面向 1.1.0 的第三个入口：不安装任何宿主插件，也能在本机浏览器里打开同一套画布，用作「创作起点」模板、统一风格与节点来源追溯的验收环境。

- 同一份前端源码：预览包由 `stage-1/entry.jsx` 预构建，和桌面宿主共用 `board.jsx`、`mount.jsx` 与 CSS，不复制实现。
- 同一份后端：预览服务直接复用 `stage-1/http.mjs` 的项目接口与 `stage-1/dev.mjs` 的 Host/Origin/CSP 防护。
- 完全离线：产物不含 `node_modules`，运行时不联网、不扫描本地 CLI、不调用任何真实渠道。

## 构建

```bash
node scripts/build-web-preview.mjs
```

产物写入 `dist/web-preview/`，只替换这个子目录，不清空 `dist/` 的其他内容：

| 文件 | 说明 |
| --- | --- |
| `app.js` | 预构建前端（React/React Flow 等已内联，无需 npm install） |
| `server.mjs` | 单文件服务端（运行时只依赖 Node 24 内置模块） |
| `start.mjs` | 启动入口 |
| `index.html` | 页面骨架，`data-home="{{HOME}}"` 由服务端按 `?home=1` 填充 |
| `LICENSE.txt` / `THIRD-PARTY-LICENSES.txt` | 项目许可与打包进产物的第三方许可原文 |
| `manifest.json` | 版本与每个文件的 SHA-256 |

构建脚本**不会移动或删除用户数据**。若发现旧版留下的 `dist/web-preview/data/`，构建立即停止并提示先自行备份，绝不替用户搬迁或清理。运行数据本身已经移出 `dist`（见下），`npm run build` 重建整个 `dist` 也不会影响项目。

## 运行

```bash
node dist/web-preview/start.mjs
```

- 只监听回环地址，端口由系统分配（`port: 0`），启动日志给出实际地址。
- 打开 `/` 会 302 到 `/?home=1`，即直接进入创作起点视图；只有显式 `home=1` 才渲染该视图。
- 数据目录默认在 `dist` 之外，与 DS Bot、DSH 的宿主目录互不相干：
  - Windows：`%LOCALAPPDATA%\dsb-canvas-web-preview\`
  - macOS/Linux：`$XDG_DATA_HOME/dsb-canvas-web-preview/` 或 `~/.local/share/dsb-canvas-web-preview/`
  - 可用 `DSB_WEB_PREVIEW_DATA` 指定其他目录。
- 不读取任何宿主配置：服务端固定使用未配置渠道的 provider，`config.local.json` 只会在上述数据目录内新增。

## 安全边界

沿用 `stage-1/dev.mjs` 的三层防护，预览服务不另写一套：

1. Host 必须是 `localhost:<实际端口>`（本机回环），否则 403。
2. 带 `Origin` 时必须是同源；`Sec-Fetch-Site` 只接受 `same-origin`/`none`；POST 必须同源，否则 403。
3. 统一响应头：`cache-control: no-store`、`x-content-type-options: nosniff`、CSP（`default-src 'self'`，`frame-ancestors 'none'`，`object-src 'none'`）。

静态入口只放行 `/`、`/index.html`、`/app.js`、`/favicon.ico`，不做目录映射，不存在路径穿越。

## 生成：未配置时只能模拟

预览包把 provider 固定为未配置状态，并且 `local: []`：

- 真实的图片/视频/音频请求没有可用渠道，`allowSimulation: false` 的确认会直接 409 拦下，绝不会外呼；
- `allowSimulation: true`（画布默认的模拟路径）落到本地模拟产物，可用来演练工作流，不产生费用；
- 本地订阅（Codex CLI 等）不扫描、不执行，`/local-status` 始终为不可用。

## `/?home=1` 契约

服务端把页面骨架里的 `{{HOME}}` 替换为 `1`（普通入口为空），应用容器带上 `data-home="1"`：

```html
<div id="design-studio-app" data-home="1"></div>
```

独立启动经 `/` → `/?home=1` 重定向进入创作起点，不依赖手动拼接参数。

## 限制

- 不提供真实生成、本地订阅执行和支付；需要真实生成的验收请在桌面宿主里做。
- 预览数据独立存放，删掉该目录即清空，请用画布自带的导出功能备份。
- 该目录不是插件包：不要把它塞进 DS Bot / DSH 的插件目录，两个宿主的入口仍是 `dist/host.mjs` 与 `dist/dsh/`。

## 复用性改动

`stage-1/dev.mjs` 只做了两处最小改动，原有行为不变：

- 导出 `securityHeaders`、`loopbackHost`、`foreignRequest`，供预览服务复用同一套防护；
- `esbuild` 改为在 `startDevServer()` 内部动态引入，避免预览包的服务端单文件把打包器一起带进运行时。
