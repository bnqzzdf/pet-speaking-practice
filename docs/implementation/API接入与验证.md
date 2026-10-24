# API 接入与验证

更新：2026-10-24。实现由 GPT-6.1 Sol 子代理负责后端，父代理完成前端、接口复核及联调。保留现有固定题流程，默认不开启任何模型请求。

## 支持范围

| 功能 | OpenAI | DeepSeek | Gemini |
|---|---|---|---|
| 保存密钥、切换模型、显式连接测试 | 支持 | 支持 | 支持 |
| Part 3 根据回答生成搭档回应 | Responses API | Chat Completions | 适配器已实现，PET 应用不开放 |
| 基于真实转写的练后反馈 | 支持 | 支持 | PET 应用不开放 |
| 录音转写 | 独立 OpenAI Audio API | 复用另配的 OpenAI 密钥 | 本版不接 Gemini 音频 |
| 题目与回应朗读 | 浏览器设备语音 | 浏览器设备语音 | 不开放练习 |

默认模型为 `gpt-6-luna`、`deepseek-flash`、`gemini-3.8-flash`；转写默认 `gpt-transcribe`。模型名称可在页面修改，真实可用性取决于账号权限与服务地区。切换模型名称不会自动迁移其能力或请求参数。

Gemini 的当前条款限制面向、或可能由未成年人访问的应用，且区分专业/商业开发与消费者使用。保存密钥或勾选成人测试不能证明本 PET 应用满足这些要求。本版只开放虚构内容连接测试，练习入口由服务端明确拒绝。[Gemini API 条款](https://ai.google.dev/gemini-api/terms)

## 操作步骤

1. 启动 `npm run dev`，打开 `http://127.0.0.1:5173`。
2. 点击右上角 **API 设置**，选择 OpenAI 或 DeepSeek，填写对应密钥和模型名称。密钥不需要发到聊天中。
3. 如果要测试录音，展开 **录音转写 · OpenAI**，启用转写并配置 OpenAI 密钥。即使对话选 DeepSeek，也需要此独立密钥；选择 OpenAI 时复用同一密钥。
4. 勾选 **启用 API 练习** 和 **当前仅用成人录音或虚构文字测试**，保存。保存仅更新本机配置。
5. 点击 **测试连接**。它使用一条固定虚构短句，会真实调用所选服务，可能产生少量费用。成功只证明当时所选文本模型可用，不证明转写、设备音频或教学效果已验收。
6. 首页选择 **AI 搭档**、Part 3 和 **文字演示**，输入虚构的英文回答，检查回应是否相关、是否邀请继续讨论。原图和题目仍由固定内容包展示。
7. 成人录音测试时选择 **录音练习** 并确认数据发送范围。按“开始回答”录音，按“本轮说完了”保存并转写。失败后录音仍保留在本机，可用主按钮重新提交。
8. 结束录音练习后点击 **生成反馈**。引文来自未排除的真实转写；可以回听、核对转写、排除问题回答后重新生成。文字演示不会生成口语反馈。

设置只影响新练习的服务和模型。已有练习保持创建时的服务、对话模型和转写模型；关闭 API 或移除其有效密钥会阻止后续外部请求。进行中的页面须先暂停才能打开设置。

## 数据和密钥

| 数据 | 位置或流向 |
|---|---|
| 密钥 | 服务端内存；Windows 使用当前用户 DPAPI 加密写入 `.local/provider-keys.dpapi` |
| 普通配置 | `.local/provider-settings.json`，不含密钥 |
| 会话、录音、转写、反馈 | `.local/pet.sqlite`，默认本机保存 |
| API 录音 | 提交后发送到 OpenAI 转写；本机模式不发送 |
| API 搭档请求 | 当前题情境、选项、最近相关回答文字与上一条搭档回应，发送到锁定的文本服务 |
| API 反馈请求 | 未排除、非合成的有效回答文字，发送到锁定的文本服务 |
| 原图 | 保持本地加载，不上传给模型 |

可以使用启动进程的 `OPENAI_API_KEY`、`DEEPSEEK_API_KEY`、`GEMINI_API_KEY` 环境变量。环境变量优先，页面显示其来源，不能从页面假装清除；在启动环境移除后须重启服务。

页面的密钥输入为密码框，保存后清空。设置接口只返回是否配置及来源，不返回完整值或尾号；空字段保留旧值，移除使用单独操作。密钥不进入浏览器持久存储、诊断导出或提示词。DPAPI 通过标准输入接收数据，不把密钥放在子进程命令行。其他平台只保留内存密钥，不回退为明文文件；配置接口会显示存储方式。

不要将 `.local`、私有内容、录音或环境密钥加入版本控制。当前服务只面向本机回环地址；尚无家庭账号与生产角色隔离，不能直接开放至局域网或公网。

儿童真实数据接入仍属于原计划的待验收项。OpenAI 对低于 13 岁或当地数字同意年龄的儿童个人数据提出先实施 ZDR 的要求；`store:false` 仅是请求设置，不代表账户已获 ZDR。因此本次实现仍以成人/虚构数据验证为范围。[Under-18 guidance](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance)、[数据控制](https://developers.openai.com/api/docs/guides/your-data)

## 失败与流程约束

- **考试服务控制流程**：模型只返回搭档文本或反馈对象，不得到跳题、改图、结束考试等权限。图片确认与完整台词回执仍生效。
- **没有隐式演示后备**：API 失败明确显示错误，不把固定演示回应冒充模型结果。
- **有限重试**：每个录音片段转写、每个 Part 3 回应任务、每份相同证据的反馈最多两次尝试。转写/反馈次数写入 SQLite，重启不会重置。改变证据后视为新反馈任务。
- **超时**：文本请求 30 秒，转写每段 30 秒，反馈 90 秒；多个录音片段逐段处理。这些是截止时间，不是实测延迟承诺。
- **迟到结果**：请求等待发生在 SQLite 事务外；返回后复核会话、epoch、设备、配置或证据快照。暂停、删除、排除回答不会让旧任务推进新轮次。
- **转写失败**：保持当前回答未提交，已完成的本机录音不丢弃。达到重试上限后可暂停并重新作答；不会自动无限产生收费请求。
- **反馈证据**：引文必须逐字存在于真实、未排除的回答。无数字分、通过率或发音评价。引文校验只证明引用存在，不能保证建议的教学质量；语义仍需人工抽检。
- **请求边界**：固定服务域名，不接受自定义代理地址；响应大小、音频大小、文本长度均有限制。供应商原始报错正文不直接回显。

## 实现位置与接口

| 文件 | 用途 |
|---|---|
| `packages/api-contracts/providers.ts` | 页面/服务端共享数据类型 |
| `packages/ai-adapters/providers.ts` | 三家文本适配器、转写、结构校验及错误归一 |
| `apps/local-server/provider-settings.ts` | 密钥保存、配置校验、用途范围与配置冻结 |
| `apps/local-server/service.ts` | 转写提交、搭档任务、反馈、去重和竞态处理 |
| `apps/web/src/provider-settings.tsx` | 配置、保存与连接测试页面 |
| `apps/web/src/feedback-panel.tsx` | 练后反馈与引文展示 |
| `apps/web/src/errors.ts` | 面向使用者的中文错误提示 |

| 接口 | 行为 |
|---|---|
| `GET /api/provider-settings` | 返回脱敏配置与密钥来源 |
| `PUT /api/provider-settings` | 更新配置、`keys` 或单独 `clearKeys` |
| `POST /api/provider-settings/test` | `{provider}`；显式短句连接测试 |
| `POST /api/sessions` | 增加 `providerMode: demo/api`、`adultDataConfirmed`；原 `syntheticMode` 控制输入形式 |
| `POST /api/sessions/:id/events` | 真实 API 回答先转写，通过校验后提交 |
| `POST /api/sessions/:id/partner/retry` | `{deviceId}`；有限重试失败搭档任务 |
| `GET /api/sessions/:id/feedback` | 只读现有反馈，不自动调用模型 |
| `POST /api/sessions/:id/feedback` | 显式生成/更新反馈，核对证据后保存 |

OpenAI 使用 `/v1/responses`、`text.format` 严格 JSON schema 和 `store:false`；默认 Luna 关闭推理以避免短回应预算被推理占用。转写使用 multipart `/v1/audio/transcriptions`。[Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)、[Luna 模型](https://developers.openai.com/api/docs/models/gpt-6-luna)、[文件转写](https://developers.openai.com/api/docs/guides/speech-to-text)

DeepSeek 使用 `/chat/completions` 和 JSON object，提示词明确 JSON schema；验证结束原因、非空内容和本地结构，默认 Flash 关闭 thinking。[Chat completion](https://api-docs.deepseek.com/api/create-chat-completion/)、[JSON mode](https://api-docs.deepseek.com/guides/json_mode/)

Gemini 适配器使用仍有官方文档的 Legacy `generateContent` REST 路径，结构化返回字段为 `generationConfig.responseFormat.text`，不会把 SDK 的字段名直接当成 REST 字段。[Gemini REST 结构化输出](https://ai.google.dev/gemini-api/docs/generate-content/structured-output?hl=en)

## 验证与待完成

自动测试使用注入的模拟 HTTP 返回，不读取真实环境密钥、不发起供应商请求。覆盖三家请求契约、错误和拒绝、合成证据隔离、暂停/删除/排除竞态、重复提交、配置冻结、有限重试及 Windows DPAPI 实际加密往返。最终检查结果记录在 [进度与验收](进度与验收.md)。

手工验收仍需真实账号依次执行：文本连接测试 → Part 3 虚构内容 → 成人录音转写 → 断网/恢复 → 排除回答后的反馈；再验证实际 Windows/手机音频和费用。尚未实现货币预算与真实 usage 对账、供应商 TTS、固定音频听审、儿童数据配置或正式部署。本次不将这些原计划任务标记为完成。
