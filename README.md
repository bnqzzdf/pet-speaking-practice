# PET 小小口语练习室

当前版本已接入 **Gemini 全语音流程**：虚拟考官自动播题、录音转写、实时搭档和练后反馈，只需 Gemini API key。固定题与图片来自私有练习包。全新配置仍需显式启用 API；本机演示不调用外部模型。原有成人/虚构数据测试开关保留。

## 启动

要求 Node.js 24+，在本目录运行：

```powershell
npm install
npm run import:content
npm run dev
```

打开 http://127.0.0.1:5173 。默认导入器从本机原插件只读目录复制内容；其他机器设置 `PET_SOURCE_DIR` 指向同一结构的获准私有材料。原文与原图导入 `content/private/`，不进入 Git。

首页选择题组，点击“开始模拟”并允许麦克风。首次会准备并缓存该题组的考官声音，之后自动播放、自动开始收音；Part 1/4 检测到回答后的停顿会自动提交。Part 2 单项练习默认 3 分钟，完整练习默认 1 分钟，开始前可选 1／2／3 分钟；从首次发言起显示本段用时，到时自动提交，思考停顿不会提前截断，也可点「我说完了」提前提交。辅助模式从开始录音起计时，暂停后续录另起一段计时。Part 3 直接说话，搭档会接话，也可插话打断。讨论结束时点击“结束讨论”确认进入下一部分。

剑桥 B1 Preliminary 官方要求每位考生描述照片约 1 分钟，Part 2 整个环节约 3 分钟；较长时长用于练习，可逐步缩短到 1 分钟。来源：[官方考试结构](https://www.cambridgeenglish.org/exams-and-tests/qualifications/preliminary/format/)。当前每题录音总时长仍有 5 分钟的技术上限，因此未提供不限时选项。

模拟中默认隐藏题目、图片介绍和对话文字，考后查看、回听与导出完整日志。“更多设置 → 辅助练习”提供字幕和手动轮次。“文字演示”不使用麦克风。

## 练习记录与录音导出

点击右上角 **练习记录** 查看这台电脑保存的历史场次，可搜索题组/日期并筛选完成状态。考后也可点 **查看记录与导出录音** 直接打开本场详情。练习进行中从此入口进入记录页会先暂停。

详情按 Part 展示题目、考官、考生和搭档，每段音频都在对应发言下回听或 **下载录音**。可保留原格式，或选择 **转换为 WAV**；不会修改数据库中的原录音。

**导出评分材料** 下载 ZIP，包含录音、原题图片、`conversation.md`、文件对应清单 `manifest.json` 和 `assessment-guide.md`。可以交给模型/agent；目标服务不能读取 ZIP 时，先解压再上传相关文件。**仅导出文本** 不包含音频。详见 [记录与导出说明](docs/implementation/练习记录与导出.md)。

## API 接入

点击右上角 **API 设置**，填写密钥和模型，保存后可显式测试连接。保存本身不调用模型。Windows 使用当前用户的 DPAPI 加密保存密钥，浏览器不持久保存密钥。

- **OpenAI Responses**：Part 3 搭档、练后文字反馈；默认 `gpt-6-luna`。
- **DeepSeek**：Part 3 搭档、练后文字反馈；默认 `deepseek-flash`。
- **Gemini**：默认文本模型 `gemini-3.8-flash`，转写 `gemini-3.5-transcribe`，朗读 `gemini-3.8-flash-tts`，实时讨论 `gemini-3.8-live`。声音默认为考官 Kore、搭档 Puck，均可配置。
- **录音转写**：可独立选择 Gemini 或 OpenAI，复用所选服务密钥。Gemini 全流程不需要 OpenAI key，也不使用 ChatGPT 订阅额度。

在 **API 设置** 选择 Gemini，填写密钥，点击 **使用 Gemini 全流程** 并保存；旧配置不会强行改写已有的转写供应商，需用此按钮切换。首页选择 **AI 搭档** 开始。练习结束后可手动生成有引文的反馈。详见 [Gemini 全流程实现与验证](docs/implementation/Gemini全流程实现与验证.md)。

```powershell
npm run check
npm test
npm run test:voice-browser
npm run build
```

服务仅绑定本机回环地址，数据库为 `.local/pet.sqlite`。当前会话凭证保存在此浏览器本机存储，不能把本样机开放到局域网或公网。构建仅生成前端文件，不包含正式部署配置。

自动化测试使用模拟 Gemini 响应和合成音频，不消耗账号额度。浏览器测试默认使用已安装的 Edge，需空闲的 5173/8787 端口；其他浏览器可设置 `PET_BROWSER_CHANNEL`。真实账号连通、自然度、延迟、固定台词听审和实际手机/扬声器仍须实测；不会输出考试分数。详细状态见 [进度与验收](docs/implementation/进度与验收.md)。
