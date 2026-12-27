# 变更记录

## 0.5.0

**适配 DSH 0.4.0-rc.1。**

### 修复

- **重新被版本门槛拒绝**：`engines.dsh` 仍为 `^0.3.0-rc.2`，DSH 0.4.0-rc.1 据此
  判定 `incompatible-version`，bundle 再次被跳过（`rows: []`）。现改为
  `engines.dsh: "^0.4.0-rc.1"`（运行版本作为下界）；0.3.x 用户请留在 0.4.1。
- **timer 服务迁移**：DSH 0.4 按 `v0.4.0-alpha.2/cordis-std-timer` 把服务键从 `timer`
  改为 `std:timer`。客户端发送拦截的重试分支改用 `ctx.get('std:timer')`；服务
  缺失时仍保留全局 `setInterval` 兜底。

### 升级指南核对（0.3.0-rc.4 → 0.4.0-rc.1）

- 实际影响：`v0.4.0-alpha.2/cordis-std-timer`（已修复）。
- `v0.4.0-alpha.3/llm-type-map-declarations`：仅 TypeScript 类型合并位置变化，运行时
  消息来源不变；本插件为 JS，不受影响。
- 其余 `v0.4.0-alpha.1` / `-alpha.2` / `v0.3.0-rc.4` 条目均不涉及本插件的 surface
  （无 agentCarrier、无关联服务键、无 agent 创建、无 request-error、无工具注册表
  选择器、无工作区/子代理/压缩/CUA 相关调用）。
- 运行期核对：`agent/pre-step`、`attachments.readImage`、`tools.register`、
  `webServer.register`（含 `auth: 'required'`）、客户端 `conversation` 草稿附件 API、
  `settings.section` / `plugins.bundle.config` 两个 slot、`window.__ModuleLoader__.load`
  均与 0.4.0-rc.1 兼容。

## 0.4.1

**修复「发图了但 MiMo 没被调用」的两类漏网路径。**

### 根因

- **斜杠命令带图绕过发送拦截**：`/plan <文字>` 这类支持附件的命令由命令处理器
  直接把图片放进 Agent inbox（`agent.steer`），根本不经过
  `conversation.sendSession`。浏览器半的包装看不到这条路径，图片被原样送进模型
  （文本模型只看到「图片不可用」占位），表现就是「插件没生效」。
  普通消息发送正常，DSH 0.3.0-rc.4 下实测 `prepare` 与注入都正常。

### 修复

- **宿主侧兜底（核心修复）**：`agent/pre-step` 现在会检查本步骤新认领的用户消息；
  发现直接携带的 `image` 附件时，通过 `ctx.attachments.readImage()` 读取字节，
  调 MiMo 识别并注入同样的「MiMo 视觉识别结果」提示。覆盖 `/plan` 带图以及
  其他绕开 `sendSession` 直接进入 inbox 的图片；`autoConvertImages` 关闭时不接管。
- **客户端启动状态兜底**：若插件启动时的 `status` 拉取失败（`ready=false`），
  发送带图消息时会在拦截内部重新拉取一次，不再永久跳过。
- **服务重建兜底**：客户端用 `ctx.inject(['conversation'], ...)` 在 conversation
  服务晚到或重建时重新安装 `sendSession` 包装；原来的 300ms 定时重试保留。

### 验证

- 普通发图（DSH 0.3.0-rc.4）：`/mimo-vision/api/prepare` 返回 `ok`，会话日志出现
  `source.kind = "plugin:mimo-vision"` 的识别结果注入，模型据此回答图片内容。
- `/plan` 带图失败样本已定位到 `command/run → agent/inbox/spliced(image)`；
  宿主兜底通过单测（读取附件字节 → MiMo → 注入）。

## 0.4.0

**适配 DSH 0.3.0-rc.2**（上一份兼容基线为 0.2.1-rc.2）。

### 修复

- **版本门槛过期，整个 bundle 被跳过**：此前只有 `peerDependencies` 指向
  `@deepseek-ai/dsh-* ^0.2.0-rc.2`，且没有 `engines.dsh`，DSH 0.3.0-rc.2 据此判定
  `incompatible-version`，`rows` 为空。现在声明 `engines.dsh: "^0.3.0-rc.2"`；
  宿主半本来就不 import 任何 `@deepseek-ai/*`，那些旧 peer 依赖（包括
  `@deepseek-ai/cordis ~4.0.5`，当前是 4.2.0）已全部删除。
- **客户端发送拦截静默失效**：DSH 0.3.x 的会话草稿附件 API 改了名字：
  - `serializeDraftImages(ids)` → `serializeDraftAttachments(ids)`，返回
    `{ attachments: SubmitAttachment[] }`（图片项为 `{type:'image', mediaType, data, name?}`）
  - `releaseDraftImage(id)` / `releaseDraftImages(attachments)` → `releaseDraftAttachment(id)`
  - `sendSession(session, text, attachmentIds, mode, signal, accept?)` 新增第 6 个 `accept` 回调
  - 区分图片与文件要用 `resolveDraftAttachments(ids)`（`kind: 'image' | 'file'`）

  旧代码先 `typeof this.serializeDraftImages !== 'function'` 再回退原生流程，因此
  0.3.x 上**不报错，只是不再自动识别图片**。现已改为能力探测 + 当前 API 优先，
  旧 API 仅作防御性回退。
- **混发图片与文件**：只把图片 id 交给 `serializeDraftAttachments` 和 MiMo，
  文件 id 原样留在原始 `sendSession` 中，不会被吞掉。
- **`accept` 回调丢失**：wrapper 现在转发 `...rest`，否则输入框不会在 Host 接受时结算。
- **草稿释放**：发送成功后才释放图片草稿（失败保留以便重试），并改用
  `releaseDraftAttachment(id)`。
- **WebServer 路由默认认证**：0.3 起 `webServer.register` 默认 `auth: 'required'`；
  路由显式声明认证，客户端 `fetch` 补 `credentials: 'same-origin'` 随同源 Cookie 发送。
  未登录的直连请求现在会得到 401/403，这是预期行为。

### 其他

- `dsh.client.inject` 追加 `@deepseek-ai/dsh-client-ui-conversation`，保证会话服务所在
  包先到达；`settings.section` 与 `plugins.bundle.config` 两个座位、`ctx.tools.register`、
  `agent/pre-step`、`credentials` 等接口已逐一核对仍与 0.3.0-rc.2 匹配。
- 客户端只用 React 19 下的稳定 API（`createElement` / `useState` / `useEffect` /
  `useReducer` / `useRef`），无需改动。
- **兼容范围**：本版声明支持 `^0.3.0-rc.2`（0.3.x）；不再声明 0.2.x。
  旧客户端 API 分支仅用于同一 0.3 线内的防御性回退。

## 0.3.1

**修复 MiMo v2.6 调用「有返回但内容不对」的问题。**

用户配了 `mimo-v2.6-pro`，调用不报错，但识别结果异常：要么描述只覆盖图片一角，
要么整段空白。

### 根因（三条，叠加）

1. **`max_completion_tokens` 被推理过程吃掉。**
   v2.6 系列是推理模型，会先产出独立的 `reasoning_content`，与正文**共用同一份
   token 预算**。预算被推理耗尽时 `finish_reason` 变成 `length`，正文被截断甚至为空，
   而接口仍回 HTTP 200 —— 只判断 `response.ok` 发现不了。

2. **代码从未读取 `finish_reason` / `reasoning_tokens`。**
   这两个信号在 `lib/mimo.js` 里出现 0 次，所以「被截断」和「真的没有内容」
   被当成同一回事，用户只看到「MiMo 返回了空的识别结果」。

3. **默认模型 `mimo-v2.5-pro` 已从接口下线。**
   `/v1/models` 现在只剩 `mimo-v2.6-pro`、`mimo-v2.6-flash`、
   `mimo-v2.6-pro-ultraspeed`（v2.5 只剩 asr/tts）。填 v2.5 会直接 HTTP 400。

### 修复

- **显式下发推理开关**：新增配置 `enableThinking`（默认 **关闭**）。
  关闭时请求体带 `thinking: { type: 'disabled' }`，实测 `reasoning_tokens` 归零，
  同一张图从 33s / 截断变成 13s / 完整。
- **读取 `finish_reason`**，结果新增 `truncated` 字段，如实标记「被预算截断」。
- **截断自动重试一次**：开着推理 → 先关推理重试；已关推理 → 预算翻倍重试
  （上限 32768）。只重试一次，避免服务端持续异常时反复烧钱。
- **空正文不再含糊**：区分「预算耗尽」与「真的空结果」。
  前者给出可操作提示（调高「最大输出 tokens」或关闭推理），
  并回显 reasoning token 数。
- **截断结果显式告知模型**：注入上下文与工具输出都会附加
  「结果因长度限制被截断，未覆盖图片全部内容」，避免模型把残缺描述当成已看过整张图。
- **默认值修正**：`model` → `mimo-v2.6-pro`；`maxTokens` → `8192`
  （这是**上限不是计费**，调高不增加花费，只为给推理留余量）。
- **模型下线给出可操作错误**：400 且响应体提到 model 时，列出当前可用模型 id，
  而不是笼统的「请求失败」。
- **网关兼容兜底**：不认 `thinking` 字段时去掉重试；原有
  「不认 `max_completion_tokens` → 改 `max_tokens`」保留。

### 兼容性

- 旧配置文件无需改动：缺 `enableThinking` 时按 `false` 走安全默认，
  即修复后的正确行为。
- 旧的 `maxTokens: 2048` 保持原值（不改写用户显式设置）。在推理关闭的前提下
  2048 已够用，实测可稳定产出 1400+ 字完整描述。

## 0.3.0

**改成可安装的 bundle 插件**（与 `dsh-better-sidebar` 同一种形态），并修掉内核升级到 0.2.x 后整页失效的问题。

### 破坏性变更

- **不再是「系统插件」**：删掉 `install.mjs`，安装统一走官方命令
  `dsh plugin --profile <profile> add dsh-mimo-vision`。包自带 `dsh.bundle.patch`，
  安装时自动把 `dsh-mimo-vision` 追加进 `dsh.profile.bundles`，无需手工改 profile。
- **profile `cordis.patch.yml` 里旧的手工 `- id: mimo-vision` 行必须删掉**，否则
  同一个插件会被挂载两次（重复的 HTTP 前缀路由会让整棵插件树启动失败）。
- **配置不再写进 profile 的 `cordis.patch.yml`**，改存
  `<DSH_HOME>/.dsh-mimo-vision.json`（密钥仍只写 `.credentials.yaml`）。
  这样插件配置与内核 profile 解耦，内核升级不再牵动插件状态。

### 修复（内核 0.2.x 兼容性）

这些是「更新版本后不兼容」的直接原因，逐条对照运行中的内核核实后修掉：

- **`ctx.configForms` 已不存在**（在 0.2.1-rc.2 的内核里零命中）：旧版设置页靠它
  读写表单，因此整页空白。改为插件自己的同源 HTTP 面 `/mimo-vision/api/*`
  （`status` / `fields` / `save` / `test` / `prepare` / `analyze`）。
- **`plugins.item` 座位已改为 `plugins.bundle.config`**（keyed by 包名）：
  旧 id 不再被任何宿主渲染，插件页卡片会静默消失。
- **发送拦截用了已删除的私有方法**：`resolveDraftAttachments()` / `encodeImage()` /
  `releaseDraftAttachments()` 在 0.2.x 都没有了，这正是「带图消息没反应」的原因。
  改用公开 API：`serializeDraftImages()` + `sendSession()` + `releaseDraftImage[s]()`。
- **工具定义不能再用内核 `defineTool()`**：profile 安装形态下
  `@deepseek-ai/dsh-tools` 会按 Node 目录查找解析到 `~/.dsh/profiles/node_modules`
  那批 junction，命中的是 npm 全局 dsh 的**旧副本**（0.1.0-rc.8），与桌面版
  内核（0.2.1-rc.2）形状不同。现在宿主半**零 `@deepseek-ai/*` import**，
  直接提交 `ctx.tools.register()` 接受的 JSON Schema 形态。
- **`output.schema` 的属性级 `required: true` 不合法**：内核
  `assertSupportedJsonSchema` 只认标准 JSON Schema，必填由顶层 `required`
  数组表达。旧写法会让整个插件在启动时抛 `JsonSchemaError`。
- **注入消息的来源必须是 `plugin:<包名>`**：session 格式 v4 拒收裸
  `kind: 'plugin'`，会拒绝重开会话。
- **`webServer` / `credentials` 改为可选依赖**：走 `ctx.inject([...])`，
  没有这些服务的 profile 里插件照常激活，而不是把整棵树拖进 pending。

### 新增

- `locale/zh.json` + `locale/en.json`：插件管理页与设置页显示本地化标题/描述。
- `icon.svg`：插件行图标。
- 双挂载保护：`cordis.patch.yml` 用 `!!js` 在同一个包被其它聚合 bundle 挂载时
  自动让位。

## 0.2.2

**包名改为 `dsh-mimo-vision`**（从 `@deepseek-ai/dsh-mimo-vision`），以便公开发布。

### 为什么改名

`@deepseek-ai` 是 DeepSeek 官方 scope（维护者 `imccyu` / `tianyicui-deepseek`），第三方 `npm publish` 会被 403 拒绝。现在是无 scope 包名，与生态惯例一致（`dsh-context` / `dsh-better-sidebar` 等）。

### 破坏性变更

- **`dsh.profile.bundles` 里的包名变了**：旧条目 `@deepseek-ai/dsh-mimo-vision` 必须换成 `dsh-mimo-vision`。两个都留着会让插件**加载两次**。
- **profile `cordis.patch.yml` 里用户层 row 的 `name` 必须跟着改**：`applyEntryPatches` 会比对 `name`，不一致就整条跳过 —— 不改的话保存过的配置会**静默失效**（`model` / `defaultPrompt` 等回落默认值）。
- **设置命名空间（row id `mimo-vision`）没变**，所以配置值和凭据都不用迁移，`install.mjs` 会就地检测并提示这两处。
- **客户端模块 id 必须等于包名**：`dsh-client-modules` 的 `arrive()` 要求 bundle 注册的 id 与包名一致，否则判定 `loaded without registering`，**所有插件的 UI 都会报 Failed to load plugins**。已同步 `lib/client.js` 的 `id`。

### 修复

- `install.mjs` 不再误报「手工 insert 残留」：它现在按顶层条目切块，只对真正的 `- insert:` 重复块报警，并单独识别「用户层 row 仍是旧包名」这种需要迁移的情况（此前把用户保存的配置行误判为残留）。

### 新增

- `integration.mjs` 增加 `[F] 包名一致性`：package.json 的 `name`、客户端注册 id、补丁 row 的 `name` 三方必须一致，row 的 `id` 必须仍是 `mimo-vision`，且包名不得占用 `@deepseek-ai` scope。
- 补 `repository` / `homepage` / `bugs` 字段，npm 页面才有源码链接。

## 0.2.1

设置页改为**全量复用内核 primitives 组件**，并按 0.2.0-rc.2 的真实 CSS 指标逐项对齐；同时修掉两个功能缺陷与一个样式注入缺陷。

对齐依据：直接从运行中的 Electron 内核 `F:\软件\dsh\resources\app.asar` 取出 `@deepseek-ai/dsh@0.2.0-rc.2` 的 primitives 源码与 CSS（该版本导出 282 个符号），逐条抄下签名与数值，不靠猜。

### 修复

- **样式表从未注入**：`ctx.effect(() => () => { … })` 的双层箭头把「插入 `<style>`」推迟到了卸载时刻，所以设置页一直没有插件自己的布局样式。改为挂载即注入（cordis 的 `effect(callback)` 立即执行回调，把返回值当清理函数）。
- **两个座位的字段 id 会重复**：`idPrefix` 由 controller 生成却没进 `injected()`，导致 `props.idPrefix` 为 `undefined`，`settings.section` 与 `plugins.item` 生成同名 `plugin-config-mimo-*`。已把 `idPrefix` 放进注入面；布尔行自建的 help 区 id 也改成带实例前缀（原先写死 `mimo-<field>-help`）。
- **插件页重复说明文字**：`plugins.item` 的 page 视图不再渲染 `mimo-pageIntro`（`ItemDetail` 已渲染标题与摘要），只保留 `summary` 视图的纯文本契约。

### 变更

- 布尔项改用官方 `Switch`（`role="switch"` + `aria-checked`，轨道 36×20 / thumb 16px / `translateX(16px)`），外层行照 `DeveloperToolsRow` 真实 CSS：`space-between` / `gap:24px` / `padding:16px 0` / `border-bottom:.5px solid border-l2`。
- 「测试连接」改用 `Button variant="outline" size="sm"`（28px / 12px / `radius-sm` / 边框 `.5px border-l3`）；模型候选改用 `Pill`（24px / `padding:0 8px` / `radius:999px` / `bg-layer-2`）；「已覆盖」由 `SettingsValueField` 内部渲染的 `Tag` 承担。
- 长解释改走官方 help 折叠：`SettingsValueField` / `SettingsSecretField` 内建 `help={{ label, content }}`（ⓘ 按钮 + `role="region"` + `aria-describedby`），布尔行与多行字段自建的字段壳也照抄同一套（`.helpButton` 24×24 / `radius-sm` / `label-tertiary`，`.help` 12px / 1.6 / `label-secondary`）。
- 字段分隔线改为官方真实值 **`0.5px solid var(--dsw-alias-border-l2)`**（此前误为 1px）；section `max-width:720px`、title `16px/500/24px`、intro `14px/22px`、提示 `state-success-primary` / `state-warn-label`。
- 文案收短：`autoConvertHint`、`modelHint`、`apiKeyHint`、`apiKeyUnset`、`statusLine` 全部压到一行；`testOk` 去掉 ✓ emoji（改为「已连接 · N 个模型」）；长解释挪进新增的 `autoConvertHelp`。
- `defaultPrompt` / `systemPrompt` 渲染为多行 `<textarea>`（primitives 无 textarea 组件），结构同构官方 `.field`，样式照抄官方 `.input`（`.5px` 边框 / `radius-md` / `bg-layer-3` / 13px / 1.5）；暂存、校验、清除语义仍走官方 `settingsTextField`。
- 内核缺少 `Switch` 时不再退回 `input[type=checkbox]`（正是要清掉的手写控件），改为行内只读提示。

### 自检

四套脚本全绿：`schema-check` 24、`smoke` 62、`integration` 82、`verify-profile` 11。

`integration.mjs` 新增 [C] 渲染层 / [D] 样式表 / [E] 文案三组断言（带一个最小元素树与 hook 运行时，好让两个座位真被渲染一遍）：布尔项是 `Switch` 且树里没有 `input[type=checkbox]`、`Button{variant:'outline',size:'sm'}`、`Pill`、两个座位字段 id 无交集、page 视图无重复说明；CSS 含 `.5px` / `720px` / `16px` / `warn-label` 且不含 `state-success-secondary` / `text-decoration:underline` / `mimo-check` / `mimo-test` / `mimo-modelChip`；zh-en 字典键完全对齐。

## 0.2.0

从「拷进内核目录的静态插件」重构为 **profile 级永久插件**，并把配置体系、通信层、图片调用方式整体换到 rc.7/rc.8 的官方机制上。

### 破坏性变更

- **安装位置**：不再拷贝到 `<dsh>/node_modules/@deepseek-ai/`，改为装进 `<DSH_HOME>/profiles/<profile>/node_modules/` 并登记到该 profile 的 `dsh.profile.bundles`。`install.mjs` 会检测旧残留并给出清理命令 —— **升级前请先删掉旧拷贝**，否则两个版本会同时加载。
- **设置页座位**：`settings.plugin.item` → **`settings.section`**（设置侧栏一页）+ **`plugins.item`**（插件页卡片）。前者在 rc.6+ 的客户端里根本不存在，这正是历史版本设置页出不来的原因。
- **配置存储**：`MIMO_VISION_CONFIG`（一个塞满 JSON 的凭据）→ 拆成 **插件 Config 的 volatile 字段**（写在 profile 的 `cordis.patch.yml`，由 `@deepseek-ai/dsh-settings` 投影成表单）+ **独立密钥引用** `MIMO_VISION_API_KEY`（写在 `.credentials.yaml`）。
  首次启动会自动迁移：旧 JSON 里的密钥写进新引用、其余字段补进配置（**不覆盖**用户已在设置页保存过的值），然后删除旧引用。
- **客户端 ↔ 宿主通道**：typert Remote / `connection.rpc` SRC 回退 → **同源 HTTP 面** `/mimo-vision/api/{status,test,prepare,analyze}`（`webServer` prefix 路由）。
  原因：rc.6+ 的客户端只挂载编译期生成的 Remote 清单，运行时注册的 `TypertRemoteService` 在浏览器侧永远 pending。
- **模型名称**：不再限定 `mimo-v2.5-pro` / `mimo-v2.5` 白名单，改为自由文本；「测试连接」成功后可从候选 id 点选。

### 修复

- **启动崩溃**：`static inject` 漏 `tools` → 报 `cannot get property "tools" without inject`，导致整棵插件树 FAILED、dsh 起不来。现在 `inject = ['tools', 'webServer', 'credentials']`。
- **工具参数形态**：`parameters` 曾写成 JSON Schema 形态（`{type:'object',properties,required:[]}`），`defineTool` 会抛 `parameters.type must be a value schema object`。现改为属性映射形态（属性级 `required: true`），并抽成 `MIMO_ANALYZE_TOOL_PARAMETERS` 供自检脚本编译验证。
- **客户端 API 过时**：`draftImages` / `releaseDraftImages` → rc.8 实际的 `resolveDraftAttachments` / `encodeImage` / `releaseDraftAttachments`。
- **自动识别静默失效**：密钥状态原先只由设置页组件在挂载时读取，用户整场会话不打开设置页就永远不会触发识别。现由 `apply` 主动读取，并在 `connection/reset` 与凭据变更事件上刷新。
- **配置嵌套残留**：归一化时逐个解开 volatile 引用（Loader 传入的字段是 `{get(): T}` 引用对象，不是裸值），并保留对历史嵌套 `config` 字段的展平。

### 其它

- 图片识别从「`node -e` 子进程 + argv 传 base64」改为宿主**进程内 `fetch`**，去掉 `subprocess` / `sandboxPolicy` 注入面；`max_completion_tokens` 被网关拒绝时自动改用 `max_tokens` 重试一次。
- 错误信息对 `sk-` / `tp-` 密钥片段脱敏。
- 图片体积硬上限：单张 12 MB、总量 40 MB、最多 16 张、请求体 48 MB，超限报错而非静默截断。
- 暂存条目按会话合并 + 10 分钟 TTL，读取即删，避免长时间挂着的会话泄漏内存。
- 新增四套离线自检脚本：`schema-check.mjs`、`smoke.mjs`、`integration.mjs`、`verify-profile.mjs`。

## 0.1.1

- 修复客户端挂载失败：rc.6 客户端仅挂载编译期生成的 Remote 清单（`dsh-api-remotes`），运行时注册的 `remote.mimoVision` 永远 pending；改为经内置 connection RPC 通道直连宿主 gateway（宿主端 SRC 回退链路）。

## 0.1.0

- 由动态插件 pkg-14 迁移为全局静态插件（通信层改用 typert Remote，逻辑等价）。
