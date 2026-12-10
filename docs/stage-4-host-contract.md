# DS Bot 0.4.9 接口对照

以实机已通过的 `dsb-design-studio-probe-0.0.1.tgz`、它的 `src/desktop.mjs` 和本机 DS Bot 0.4.9 的包内源码为依据。探针归档与原验收记录的 SHA-256 相同。下表把探针已经执行的接口与本阶段从宿主源码核实的接口分开。

| 接口 | 0.0.1 探针怎么用 | 0.1.0 怎么接 |
|---|---|---|
| 插件发现 | 包内 `dsh.bundle.patch` 指向 `./cordis.patch.yml`，补丁以同一包名作为 `id` 和 `name` 插入宿主入口，`main` 解析到 `host.mjs`。浏览器入口声明为 `dsBot.ui: { name, entry: "./dist/desktop.mjs", inject: ["react"] }`。 | 保留这一结构，包名及补丁 ID 为 `dsb-canvas`，显示名为「设计模式」。宿主入口改为打包后的 `./dist/host.mjs`。0.4.9 的 `ui-plugins.js` 按已启用且可用的 bundle 读取 `dsBot.ui`。 |
| 左栏全局入口 | `ctx.slot({ name: 'sidebar.panellist', id: panelId, label: '设计模式' }, Icon)`，图标组件返回 ◇。 | 用相同字段，`panelId = 'dsb-canvas'`。0.4.9 按 ID 而非标签区分入口，两包并存会出现两项同名入口。建议安装时先停用或移除探针。 |
| 打开与关闭 | `ctx.slot({ name: 'main', key: panelId }, Panel)`，其中 `key` 与左栏 `id` 相等。 | 使用相同配对。宿主 `sidebar-slots.js:24–57` 按 `key` 找面板，`69–73` 渲染宿主关闭按钮，并在 `app.js:1170–1172` 通过 `hidden` 保留原会话。 |
| React 与槽签名 | `ctx.get('react')` 取宿主 React 接口，外壳调用其中的 `createElement/useRef/useEffect`。槽注册是两个实参 `ctx.slot(spec, Component)`。 | 外壳照用。0.4.9 的 `ui/src/main.js:59–60` 还提供 `Fragment/useState/useMemo/useCallback`。`plugin-runtime.js:217–247` 将槽注册绑定到插件生命周期。内部画布仍由随包构建的 React root 渲染。 |
| 静态文件和样式 | 入口由 `/api/ui-plugins/manifest` 发现，浏览器加载 `/api/ui-plugins/files/…` 内的模块。探针把 React Flow CSS 作为字符串打包，写入面板自己的 Shadow Root。关闭时卸载 React root。 | 原样复用该机制，将 React Flow CSS 与现有画布 CSS 一起装进 Shadow Root。构建产物为自带依赖的本地模块。宿主静态扫描器及资源授权见 `ui-plugins.js:335–377,424–507`。 |
| 数据路由 | `host.mjs` 的 `apply()` 为空，探针没有数据路由。 | 0.4.9 的 Connection 服务提供 `ctx.connection.fetch.register({ path, methods, requestBody, fetch })`，通过宿主 Cordis `inject = ['connection']` 获取。由宿主 `/api` 处理器承接请求。逐个注册 `GET /api/design-studio`、`GET …/media` 和五个 `POST`：`/save`、`/run`、`/confirm`、`/action`、`/upload`。POST 使用 `streaming`，插件沿用原请求体上限。宿主自身管理卸载时的路由撤销。 |
| 鉴权、端口 | 原探针只经过 UI 资源授权。 | `client-connection/src/index.ts:141–160` 的 `/api` 入口先执行浏览器凭据及 Host/Origin 检查，再按路径分发，`rpc-host.ts:128–136,207–250` 对已注册的精确路由限制为 owner。浏览器同源请求自动带宿主签发的 Cookie，视频和图片也用同源地址。宿主报 55585 时走该端口，代码只使用相对 URL。裸请求收到 401 表示到达鉴权层；因鉴权先于路由查找，必须再用登录后的目标 200 和未知路径 404 区分注册状态。 |
| 数据根 | 探针不落盘。 | 桌面启动器 `src/main.mjs:865–895` 把用户选择的数据目录作为 `DSH_HOME` 传给宿主，并单独设置 profile 子目录为工作目录。以此接到 `<DSH_HOME>/plugin-data/dsb-canvas/`，存放 `document.json`、`blobs/` 和可选的 `config.local.json`。插件启动需要宿主给出的绝对数据根。 |

真实客户端的入口、关闭恢复与空画布证据来自阶段 0。阶段 4 使用新包复跑原组件隔离测试，实机安装和新版交互由操作者验收。
