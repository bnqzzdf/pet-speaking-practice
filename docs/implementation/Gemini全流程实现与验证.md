# Gemini 全流程实现与验证

更新：2026-10-25。对应 [体验改造方案](../PET模拟考试体验改造方案.md)。本次实现本机应用的 Gemini 语音主路径，不需要 OpenAI API key。

## 使用

1. `npm install`，已有私有题包可直接 `npm run dev`；首次需 `npm run import:content`。
2. 打开 `http://127.0.0.1:5173`，在 API 设置选择 Gemini、填写密钥，点击「使用 Gemini 全流程」，开启现有 API 测试开关并保存。
3. 选择「AI 搭档」「录音练习」，点击「开始模拟」，允许麦克风。首次会为所选题组准备固定题音频，进度显示在页面；同一文本/模型/音色命中缓存后不再次生成。
4. Part 1/4 自动播题、开始录音；检测到说话后静音约 2.4 秒提交。没有检测到发言不会把静音当作回答。Part 2 从首次发言起按所选时长结束（1／2／3 分钟；单项默认 3 分钟，完整练习默认 1 分钟），显示本段已用时间，思考停顿不提前截断；「我说完了」可提前结束。辅助模式从录音开始计时，暂停后新录音段重新计时。时长选项存入会话，旧会话缺失该字段时按模式使用默认值。
5. Part 3 自动进入 Live；直接说话，约 1.6 秒停顿后交给搭档。插话会立即停止本地播放，并通知 Gemini 中断。「说完了」是可选手动结束本轮。「结束讨论」确认后进入 Part 4。
6. 考后查看/导出完整对话和回听录音，点击「生成反馈」。需要字幕与手动轮次时，新建前开启「辅助练习」。

首次用户点击只用于解锁浏览器音频和授权麦克风，不需要逐题点播放。页面刷新后需要点击「恢复声音」；切到后台会暂停。首次声音准备会真实调用 Gemini，耗时和额度取决于所选题组；保存设置本身不调用供应商。

## 服务和模型

| 职责                           | 默认模型                | 实现                                         |
| ------------------------------ | ----------------------- | -------------------------------------------- |
| 普通回答转写、Live 录音核对    | `gemini-3.5-transcribe` | Interactions REST，逐字模式、英式英语提示    |
| 固定考官题目、兼容模式搭档朗读 | `gemini-3.8-flash-tts`  | Interactions REST，原文输入、单人音色、WAV   |
| Part 3 双向音频                | `gemini-3.8-live`       | 本地 WebSocket 网关，原生音频与输入/输出转写 |
| 练后文字反馈、兼容模式搭档     | `gemini-3.8-flash`      | 现有结构化文本适配器                         |

默认考官 Kore，搭档 Puck。模型与音色在新建会话时冻结。关掉实时讨论可用「录音 → Gemini 转写 → 文本搭档 → Gemini TTS」自动轮次；关掉自然语音后回到手动设备语音。旧设置保留原转写供应商，使用全流程按钮显式迁移。

依据 [Gemini 转写](https://ai.google.dev/gemini-api/docs/transcribe)、[TTS](https://ai.google.dev/gemini-api/docs/speech-generation)、[Live 能力](https://ai.google.dev/gemini-api/docs/live-api/capabilities)、[Live WebSocket 协议](https://ai.google.dev/api/live) 实现。模型可配置不代表任意型号兼容同一请求协议；真实账号的模型权限尚需验证。

## 音频和交互

- 一个持久 AudioContext 管理播放、排队、打断和音量分析。虚拟人物嘴形跟随实际输出能量，两个角色分别显示；不是生成视频。
- AudioWorklet 将麦克风变成单声道 16 kHz、16 位 PCM。Live 上行每 100 ms 一帧，本地带迟滞的音量检测保留约 400 ms 前滚；启用浏览器回声消除、降噪和增益控制。
- 服务端手动活动标记与客户端轮次一致。模型生成结束仅代表收到全部数据，实际播放完成由浏览器音频队列回执确认；被打断不会被迟到的完成回执覆盖。
- 固定题使用原文 TTS，播放完成才开始回答；图片 hash 和 decode 成功后才进入口头介绍。字幕、图片介绍、实时日志默认不渲染在模拟页面。
- WebM/OGG 保留真实容器类型；MP4 录音在本机用 FFmpeg 解码为 WAV，再提交 Gemini。不是通过改 MIME 伪装格式。内联音频限制为 14 MB，给 Base64/JSON 留出空间。

## 记录与恢复

- `conversation_messages` 保存考官原文、考生转写和搭档输出转写，以及角色、部分、题号、来源、录音引用和播放状态。文字确认单独记作 `text-acknowledged`。
- `speech_assets` 保存可复用的固定题声音及本场 Live 搭档 WAV；`speech_attempts` 限制同一声音缓存键最多三次生成。缓存键包含内容版本、模型、音色与精确文本。
- 普通录音保留原分片/清单/IndexedDB 重传流程。Live PCM 先落 SQLite，每轮结束时原子封装成 WAV 并提交；断连与暂停也保存已收到的片段，未完整轮次排除反馈。
- Live 即时转写仅为临时文本。每轮另建持久核对任务，由所选文件 ASR 读取该轮独立 WAV；完成后替换该轮日志。任务不推进考试状态，删除后的迟到结果不能重建记录。
- 核对失败保留原录音和带提示的实时转写，不用于反馈；本版核对任务一次尝试，不自动无限重试。普通录音转写保留两次上限。
- Live 协议的转写未假定存在 `finished` 字段；使用轮次边界推进临时归属，独立录音核对作为最终文字依据。反馈等待核对结束并排除未核对的 Live 文本。
- Live 暂停、结束与结束讨论通过同一 WebSocket 顺序处理：先保存正在说的内容，再改变阶段，避免 HTTP 与 WebSocket 并发推进。后台转写引起的 revision 变化，仅在 epoch、设备、阶段和题目绑定都不变时重试一次页面操作。
- 服务重启后把未结束的 Live PCM 恢复为中断录音并暂停。恢复使用最近 20 条有文字的讨论记录重建上下文；这是显式重连，不是无缝续接。GoAway、断网或超时会暂停并显示恢复入口。
- Gemini key 仅在本地服务使用；上行 WebSocket 用认证头，浏览器只获得本机会话凭证。原图保持本地，不上传给模型。

## 代码入口

| 文件                                                         | 用途                                    |
| ------------------------------------------------------------ | --------------------------------------- |
| `packages/ai-adapters/gemini-audio.ts`、`audio-container.ts` | ASR、TTS、PCM/WAV 和 MP4 转换           |
| `apps/local-server/conversation.ts`                          | 日志、音频缓存及回听                    |
| `apps/local-server/live.ts`                                  | Gemini 实时网关、上下文、轮次与打断     |
| `apps/local-server/service.ts`                               | 录音、转写核对、恢复与反馈证据          |
| `apps/local-server/http.ts`                                  | HTTP 应用，支持注入内存服务进行集成测试 |
| `apps/web/src/audio/*`                                       | 音频引擎、工作线程、VAD、Live 客户端    |
| `apps/web/src/components/ExamAvatar.tsx`                     | 两个音频驱动的虚拟角色                  |
| `apps/web/src/main.tsx`                                      | 自动主持、图片页、字幕开关和日志        |

新增接口：`GET /api/sessions/:id/speech/manifest`、`POST /speech/prepare`、`POST /speech`、`GET /messages`、`GET /messages/:messageId/audio`（后三类也位于会话路径下），以及 `/api/live` WebSocket。语音只从服务端当前题目的精确文本生成，不接受客户端任意台词。

## 验证

```powershell
npm run check
npm test
npm run build
npm run test:voice-browser
npm run test:voice-browser:production
```

- 33 组 Node 测试：包括原 12 条固定题路径与 1000 条生成事件序列；新增 Gemini-only 配置、REST 请求契约、非法响应拒绝、真实 MP4/WAV 转换、声音缓存、日志、Live PCM 保存、转写校正、密钥撤销、删除迟到结果、重启恢复、VAD、WebSocket 分片/轮次/插话/暂停。
- 浏览器集成使用真实 Edge、真实 Web Audio/AudioWorklet/MediaRecorder、合成麦克风及模拟 Gemini HTTP/WS，跑过 Part 1 → 2 → 3 → 4 → 日志 → 反馈。测试夹具只缩短 Part 1/4 的问题数量，生产题包不修改。
- TypeScript 与生产构建通过；开发页面和生产构建页面均通过浏览器全流程。生产测试保留浏览器默认自动播放策略，通过实际点击开始/恢复解锁音频，未使用自动播放豁免参数。
- 验证自动播放/收音、短停顿提交、Part 2 不因停顿截断、图片无旁白文字、Live 自动回应与打断、暂停恢复、结束讨论、桌面/390 px 布局。截图输出至忽略目录 `output/gemini-browser/`。
- 测试服务使用内存数据库和合成 key，不读取或修改 `.local` 的实际设置和会话。真实账号调用次数为 0。

## 实测边界

尚未用实际 Gemini 账号验收模型权限、延迟、收费和自然度；没有真人听审固定题音频。自动化音频是合成测试信号，不能代替英语语音识别准确率、实际扬声器回声/蓝牙/手机锁屏验证。当前 VAD 基于音量与静音时长，较长思考停顿仍可能在 Part 1/4 被视为结束；可使用辅助练习模式。

Live 原生语音受角色提示约束，但没有把其输出强行改成文本 JSON，不保证每次回应都符合题意；需要真人抽检。当前保留每场完整日志、生成音频和录音，尚未实现自动到期清理、货币预算和供应商 usage 对账。本次没有公开部署，也没有接入 ChatGPT 登录额度。
