# 接入其他本地订阅

本版的正式图片订阅适配器为 Codex。渠道的按量付费接口与用户已购买的本地订阅是两种不同来源。接入其他提供方前，先确认其公开接口允许在本地使用订阅额度生成图片。只能聊天、仅能读图或要求单独付费的接口不能标成订阅生图。

## DS Bot 只读状态

桌面设置页的 `stage-1/host-agents.mjs` 通过同源 `POST /api/bot` 仅查询 `{"endpoint":"local-agents","payload":{}}`。依据为 [DS Bot 0.4.12 的宿主通道](https://github.com/Fei-Craft/DS-Bot/blob/v0.4.12/ds-bot/src/host/channel.js)。显示检测项名称、登录状态、编号配置和自定义项数量。禁止持久化响应、执行返回的命令、自动切换来源或把登录状态当作生图权限。独立开发版不查询该接口。

## 通用 CLI 接口 · dsb-image-v1

[DS Bot 本地代理](https://github.com/Fei-Craft/DS-Bot/blob/v0.4.12/ds-bot/src/host/local-agents/index.js) 注册统一的 LLM 路由，工作目录、权限和工具与会话绑定。未找到适合插件独立提交图片并按任务取回成品的无会话接口。画布复用列表，只通过自己登记的适配器生成，不创建或改写 Bot 会话。

1. 管理员通过宿主环境变量 `DSB_IMAGE_CLI_<别名>` 指向经过审核、实现本协议的可执行程序。别名为大写字母开头的 1 至 24 位大写字母、数字或下划线。使用绝对路径，Windows 需要 exe。只在可信环境登记程序，它将以宿主用户身份运行。普通聊天 CLI 需要实现对应的适配程序。
2. 程序收到 `--dsb-capabilities` 时仅检测自身已有的订阅登录与图片能力。返回单个 JSON，例如 `{"protocol":"dsb-image-v1","signedIn":true,"image":true,"billing":"subscription","maxRefs":2}`。参考上限 0 至 5，不允许探测时生成、收费或启动登录。确认后重新核验。
3. 收到 `--dsb-generate` 时，从标准输入读取一行 JSON，字段为 protocol、operationId、ratio、prompt、references。每个参考包含 mediaType 和 base64。独立工作目录中只写本次的 result.png，标准输出返回 `{"protocol":"dsb-image-v1","operationId":"原任务编号","file":"result.png","count":1}`，成功退出。不得把其他账户、历史任务或外部文件作为本次结果。
4. 超时、输出异常或服务中断后先检查服务商记录。插件不自动重发，不接受从项目或界面传入的命令、返回路径或凭据。按量服务请使用独立渠道或明确计费的桥接接口。

### Antigravity 实验适配

仅供明确选择试用的用户。通过 `DSB_AGY_CLI` 指定 agy 程序绝对路径，`DSB_AGY_ARTIFACTS` 指定已有的本机产物根目录，子目录按会话 UUID 命名。重启宿主，手动选择实验来源。检测仅看程序参数及目录，不判断账号权益。单次只发送文字，不附参考图。使用 [官方非交互模式](https://antigravity.google/docs/cli/headless/) 与本次会话的[权限限制](https://antigravity.google/docs/cli/permissions/)，不传入跳过审批参数。仅接受匹配会话的成功事件和唯一新 PNG。不同版本可能使用不同产物目录、事件或工具名称，失败时务必核对额度。此项尚未通过真实订阅出图验证。

## 接口与边界

`stage-1/local-jobs.mjs` 的 `localRoutes` 接收宿主注册的适配器数组。当前默认注册 Codex，额外来源由宿主显式配置。实现通过代码审核后在宿主内注册，前端只传来源 ID。不要向用户开放任意可执行路径、命令模板、会话文件或密钥输入框。

| 字段 | 约定 |
| --- | --- |
| id / name | 稳定唯一的来源标识、面向用户的名称。标识只使用小写字母、数字和短横线。 |
| maxRefs | 可提交的参考图数量，0 到 5。界面和宿主都校验。 |
| status() | 只读检测，返回 available、reason。检测不可触发生图。说明中不得包含账号、令牌、原始诊断日志或内部路径。 |
| generate(input) | 接收 prompt、ratio、references、dataRoot、operationId。参考素材仅含校验过的 bytes、mediaType。一次提交只接受一个属于本次任务的 PNG，返回 bytes 和 mediaType。 |

## 放行条件

1. 在隔离目录验证无安装、未登录、权限受限和正常登录。检测失败时不影响其他来源。
2. 用户选择来源并确认可外发内容、费用类别和数量。宿主提交前重新检查该 ID 和能力，失效时停止，禁止切换其他来源重试。
3. 用可公开的合成素材验证文生图、参考图上限和不支持的输入。验证真实返回的文件类型、尺寸、归属、保存与回读，独立核对额度来源。
4. 模拟重复提交、重载、超时和不确定结果。只保留一次提交记录。发布前在真实桌面进行一次有授权的端到端验收。
5. 更新支持列表并写清实际验证范围。测试替身只在测试进程注册，不进入正式来源列表。
