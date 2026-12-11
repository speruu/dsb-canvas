# 设计工作台数据模型（阶段 1，schemaVersion 1）

项目独立于 Bot。**图草稿可编辑；图版本、素材版本和运行输入不可变；撤销只改图。** 所有业务 ID 使用 UUID，不用文件名、绝对路径、画布库 ID 或数据库行号作为外部身份。一个节点的业务 ID 由本模块生成，渲染器只消费它。

## 实体与引用

| 实体 | 字段（除注明可空外，均必填） | 引用与生命周期 |
|---|---|---|
| Project | `id, name, createdAt` | 数据隔离根。阶段 1 本机单用户、一个默认项目，不把“能打开全局面板”当作权限；以后扩展项目列表和授权，不改实体 ID。 |
| Graph | `id, projectId, name, headRevisionId`（初始为空）, `draftSeq, draft`；`draft={nodes,edges}` | 当前可编辑图。保存时携带上次看到的 `draftSeq`；过期返回 409，不覆盖另一窗口。发生内容变化就建立新 Revision 并移动头，只读刷新不建版本。 |
| Revision | `id, projectId, graphId, parentRevisionId`（首版为空）, `seq, createdAt, graph` | 冻结整份节点和边。保存发生改变才追加；从旧稿恢复将来用新版本表示，不改原版本。 |
| Node | `id, kind, version, title, position:{x,y}, parentId`（可空）, `params` | 图内身份；同一节点在多个版本中保留 ID。`version` 是节点参数/端口合同版本。`group` 是纯布局节点，子坐标相对父组，不参与执行；阶段 1 不套组。 |
| Edge | `id, source:{nodeId,portId}, target:{nodeId,portId}` | 连线引用同一图里的节点和稳定端口 ID。当前一个输入端口只接一条边，每个输入值是单值。将来数组端口要新增合同，不偷偷改变单值语义。 |
| Asset | `id, projectId, name, kind, createdAt` | 逻辑素材身份；可拥有多个版本。当前每次导入都创建独立素材，内容可复用同一个 blob；生成的 Mock 素材另建身份。 |
| AssetVersion | `id, projectId, assetId, seq, createdAt, kind, mediaType, byteLength, sha256`（模拟时为空）, `source` | 版本不可变。导入、模拟、真实生成的来源分别为 `import`、`mock`、`live`。生成来源记录 `nodeRunId`。图和运行引用固定的 **AssetVersion ID**。 |
| Run | `id, projectId, graphId, revisionId, status, mode, createdAt, finishedAt` | 针对已保存的 Revision 执行。模式为 `mock` 或 `live`。真实运行在宿主保存渠道和确认配置的摘要，避免换地址时续取原任务，或更改配置后继续提交原运行。 |
| NodeRun | `id, projectId, runId, nodeId, status, inputs, outputs` | `nodeId` 应按 Run 指定的 Revision 找；输入输出以端口 ID 为键。值是 `{kind:"text",text}` 或 `{kind:"image"|"video"|"audio",assetVersionId}`。布局组不产生 NodeRun。 |

状态文件顶层：`{schemaVersion, project, graph, revisions, assets, assetVersions, runs, nodeRuns}`。时间为 ISO 8601 UTC；`seq` 是所属图或素材内部的正序序号。图视图的数据（节点坐标、端口、属性）可以存入草稿，临时选中、视口、拖动过程和弹窗状态不写进图。所有 AssetVersion、Run 和 NodeRun 确认项目一致后才能访问，不能用 blob 哈希绕开素材版本查找。

## 节点合同 v1

| 节点 `kind` | 输入 → 输出 | 参数与校验 |
|---|---|---|
| 文本 `text` | 无 → `text:text` | `text` 去空白后非空，最长 4000 字符。 |
| 导入素材 `import` | 无 → `media:<所选素材类型>` | `assetVersionId` 必须指向本项目已保存、非占位的版本；未选择时不允许拉出连线。 |
| 生图 `image` | `prompt:text` 必填，`reference:image` 可选 → `image:image` | `size` 选 `1024x1024 / 1536x1024 / 1024x1536`。可选 `modelId` 缺省时用本地配置默认模型。真实参考图能力由图片协议决定。 |
| 生视频 `video` | `prompt:text` 必填，`reference:image` 为模拟预留 → `video:video` | `duration` 4–15 秒整数、`resolution` 480p/720p/1080p、`aspectRatio` 16:9/9:16/1:1。可选 `modelId` 缺省时用本地配置默认模型。 |
| 语音 `speech` | `text:text` 必填 → `audio:audio` | `voice` 为 `demo-female/demo-male`，`format` 为 MP3/WAV。 |
| 输出 `output` | `media:image|video|audio` 必填 → 无 | `label` 非空且至多 100 字符。模拟只在运行历史列出输入素材引用，未导出、未发送到聊天。 |

断开的必填输入和不合格参数在 UI 标红、阻止运行，但仍允许保存草稿；坏引用、无效端口、重复占用输入、类型不符及环路在前端连接和宿主保存/执行入口都拒绝。更换导入素材为不同媒体类型前须移除不兼容的连线，不静默断线。

## 持久化与执行边界

- 阶段 1 默认写工作区 `stage-1/.data/`，不写 profile。项目 JSON 由单个宿主进程串行更新，先写同目录临时文件并同步，再替换主文件。图、素材元数据、模拟运行/结果同一文件事务提交。媒体先按内容写入 `blobs/<sha256>`，再登记引用；失败至多留下不可见孤立 blob，不会登记失败文件。当前不做多写进程或自动回收。
- 编辑历史仅存图的快照，单窗口内有界（最多 100 步）；一次拖拽完成、一次连线、一次删除、一次编组分别提交，选择和视口不进历史。关闭重开恢复已保存图，不恢复撤销栈。撤销不会改 Run、素材文件、费用或交付，也不触发执行。
- 执行器按有向无环图拓扑顺序跑，一次手动执行一个已保存版本。模拟结果标注，无供应商请求、无费用、无任务轮询；执行后不自动往图里塞新节点。正式付费执行必须新增授权、持久提交意图、幂等、恢复与状态对账，不复用本轮单事务模拟假设。
- 将来从 JSON 迁移 SQLite 时保留这些 ID、引用与版本语义；只有版本化合同允许新增字段、类型或行为。当前宿主是单机开发入口，不暴露到局域网，不提供共享或多端同步。

## 阶段 3 的兼容扩展

- 图片／视频节点可额外带 `creation={prompt,reference}`。没有此字段的旧节点仍照原输入连线运行；用创作条编辑后，仅该节点换成内置提示词和参考输入，对应旧输入线随图编辑一起移除，可以撤销。常规参数仍只在 `node.params`，不复制到 `creation`。
- `reference` 可空；选中后记录 `{nodeId,assetVersionId,label}`。从素材库直接选取时 `nodeId` 为空，`assetVersionId` 必填；从画布选取时 `nodeId` 是具体节点 ID，固定到当时的素材版本。删除源节点后保留失效引用，可保存草稿，但宿主拒绝拿它生成。名称、改稿或新产物都不会替换已选 ID。
- Run 可新增 `targetNodeId`，创作条确认时保存该字段，继续沿用 `revisionId` 冻结运行输入。带目标只运行该节点及其必要依赖；全图确认保持原行为。已提交的运行不受随后删除草稿节点影响。

## 阶段 6 的兼容扩展

- 导出按数据合同复制项目记录。真实运行的迁移快照可带 `archived: true`，仍保留原运行、节点状态及已落盘素材，同时去掉渠道指纹和远端任务标识。迁入的历史不会占用当前版本的付费执行名额。
- 项目文件仍使用 `schemaVersion: 1`。媒体继续通过版本 ID 和内容哈希访问，导入包按清单验证后写入目标数据根的 `blobs/`。[归档格式与操作](stage-6.md)
