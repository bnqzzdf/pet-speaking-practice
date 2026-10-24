# PET 小小口语练习室

当前交付是**支持 API 的本地技术样机**，不是已验收家庭 MVP。固定题与图片来自私有练习包。默认本机模式不调用外部模型；API 模式目前供成人录音或虚构文字测试。

## 启动

要求 Node.js 24+，在本目录运行：

```powershell
npm install
npm run import:content
npm run dev
```

打开 http://127.0.0.1:5173 。默认导入器从本机原插件只读目录复制内容；其他机器设置 `PET_SOURCE_DIR` 指向同一结构的获准私有材料。原文与原图导入 `content/private/`，不进入 Git。

首页选择题组后，点击“完整练习”或其中一张单项卡片。“文字演示”不使用麦克风；图片 A/B 和麦克风检查在“更多设置”内。录音保存在本机 SQLite，可在“回答与回听”中逐段回听。Part 3 的“本轮说完了”交给搭档，“结束讨论”另行确认。“改用文字”可确认已读完台词，该确认不作为音频播放通过的证据。

## API 接入

点击右上角 **API 设置**，填写密钥和模型，保存后可显式测试连接。保存本身不调用模型。Windows 使用当前用户的 DPAPI 加密保存密钥，浏览器不持久保存密钥。

- **OpenAI Responses**：Part 3 搭档、练后文字反馈；默认 `gpt-6-luna`。
- **DeepSeek**：Part 3 搭档、练后文字反馈；默认 `deepseek-flash`。
- **Gemini**：支持密钥保存和合成内容连接测试，默认 `gemini-3.8-flash`。其当前条款限制面向未成年人的应用，因此本练习室暂不开放 Gemini 练习。[官方条款](https://ai.google.dev/gemini-api/terms)
- **录音转写**：单独启用 OpenAI 转写，复用 OpenAI 密钥，默认 `gpt-transcribe`；选择 DeepSeek 对话时仍需要此项。朗读继续使用设备语音。

设置完成后，首页选择 **AI 搭档**。虚构文字可以验证 Part 3 接入；真实录音需要成人测试确认，提交时先转写再继续。练习结束后可手动生成有引文的反馈；合成或已排除的回答不参与。详见 [API 接入与验证](docs/implementation/API接入与验证.md)。

```powershell
npm run check
npm test
npm run build
```

服务仅绑定本机回环地址，数据库为 `.local/pet.sqlite`。当前会话凭证保存在此浏览器本机存储，不能把本样机开放到局域网或公网。构建仅生成前端文件，不包含正式部署配置。

当前缺少：真实账号 API 连通和延迟验收、审核预录音/供应商语音合成、家庭身份与儿童数据配置、Cloudflare DO/R2/Queues/Access、完整保留策略、真实手机及扬声器验收。不会输出数字分或通过率。开发测试使用模拟 HTTP 返回；尚未用真实密钥验收三家服务。详细状态见 [进度与验收](docs/implementation/进度与验收.md)。
