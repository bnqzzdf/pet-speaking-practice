const messages: Record<string, string> = {
  REFERENCE_TURN_UNAVAILABLE: "这条回答还没有可用的核对转写，请刷新记录后重试。",
  REFERENCE_IN_PROGRESS: "正在生成参考回答，请稍后查看。",
  REFERENCE_EVIDENCE_CHANGED: "回答或题目已更新，请重新生成参考回答。",
  INVALID_RETRY_RECORDING: "录音无效或超过两分钟，请重新录制。",
  REVIEW_IN_PROGRESS: "正在准备这场练习的复习建议，请稍后查看。",
  REVIEW_ASSESSMENT_REQUIRED: "请先完成评分，再生成针对性的复习建议。",
  REVIEW_TRANSCRIPT_REQUIRED: "复习改写需要已核对的回答文字，请等待转写核对完成。",
  REVIEW_EVIDENCE_CHANGED: "回答或评分已更新，请根据最新评分重新生成复习建议。",
  LOCAL_ORIGIN_REQUIRED:
    "请从本机练习页面访问（127.0.0.1:5173 或 127.0.0.1:8787）。",
  ASSESSMENT_IN_PROGRESS: "这场练习正在评分，请稍后查看。",
  ASSESSMENT_EVIDENCE_CHANGED: "评分期间回答或转写已更新，请重新评分。",
  ASSESSMENT_SIZE_LIMIT:
    "评分材料超过 14 MB，请导出后交给支持大文件的模型评分。",
  ASSESSMENT_AUDIO_UNSUPPORTED:
    "当前服务无法读取录音，请使用支持音频输入的 Gemini 模型。",
  PART3_GEMINI_KEY_REQUIRED: "请在 API 设置中填写 Gemini 密钥。",
  PART3_IMAGE_UNREADABLE: "未能识别至少两个讨论选项，请换一张清晰的完整图卡。",
  LOCAL_LIBRARY_REQUIRED: "请从本机题库页面访问。",
  LOCAL_API_ROUTE_UNAVAILABLE: "当前本地服务缺少此接口，请重启口语练习服务后重试。",
  LOCAL_API_INVALID_RESPONSE: "本地服务返回异常，请检查口语练习服务是否已启动，再重试。",
  IMAGE_SIZE_LIMIT: "图片超过 10 MB，请缩小后重试。",
  IMAGE_FORMAT_INVALID: "请选择 JPG、PNG 或 WebP 图片。",
  IMAGE_DECODE_FAILED: "图片无法解码或超过 2500 万像素，请更换图片。",
  IMAGE_HASH_MISMATCH: "原题图片与导入清单不一致，请恢复原图后再启动迁移。",
  INVALID_QUESTION: "请检查题名、台词和选项，选项不能为空。",
  QUESTION_INCOMPLETE:
    "请填写台词；Part 2/3 需图片，Part 3 还需情境、讨论目标和至少两个不同的选项。",
  COMPOSITION_OUTDATED: "选项或图片已改变，请重新生成图卡后启用。",
  INVALID_SET: "请检查题组名称与题目，同一部分不能重复选题。",
  SET_INCOMPLETE: "请为题组选择 Part 1、Part 2 A/B、Part 3 和 Part 4 题目。",
  SET_QUESTION_INVALID: "题目与所选部分不符或尚未启用，请检查题组。",
  IMPORT_SIZE_LIMIT:
    "文件过大：ZIP 最大 50 MB，解压后最大 200 MB、500 个文件。",
  IMPORT_UNSAFE_PATH:
    "包内路径不正确，请使用 images/photo.png 这样的相对路径。",
  IMPORT_DUPLICATE_FILE: "压缩包中存在重名文件，请调整后重试。",
  IMPORT_INVALID_ARCHIVE: "无法读取压缩包，请重新压缩为 ZIP。",
  IMPORT_WORKBOOK_UNSUPPORTED:
    "请使用模板，不要在表格中嵌入图片、宏或外部链接。",
  IMPORT_INVALID_WORKBOOK: "无法读取表格，请保存为 XLSX 后重试。",
  IMPORT_WORKBOOK_LAYOUT: "请保留模板的“题目”工作表及列名，最多导入 1000 题。",
  IMPORT_FORMULAS_UNSUPPORTED: "请将公式替换为纯文本后导入。",
  IMPORT_WORKBOOK_CELL: "请使用纯文本单元格，不要添加超链接或错误值。",
  IMPORT_TOO_MANY: "待确认的导入过多，请取消旧预览或一小时后重试。",
  IMPORT_MANIFEST_REQUIRED:
    "ZIP 根目录需包含 manifest.json 或 questions.xlsx，二选一。",
  IMPORT_MANIFEST_INVALID: "题目清单格式不正确，请参考导出的 JSON 文件。",
  IMPORT_EMPTY: "请填写 1–1000 道题目。",
  IMPORT_EXPIRED: "导入预览已过期，请重新上传。",
  IMPORT_CHOICES_INVALID: "请选择有效的导入方式或需要导出的题目。",
  IMPORT_HAS_ERRORS: "请先修正预览中的错误，再重新上传。",
  LIBRARY_EXPORT_TOO_LARGE: "题包超过导入上限，请减少所选题目后分批导出。",
  QUESTION_UNAVAILABLE: "这道题目已不可用，请刷新题库。",
  QUESTION_VERSION_CONFLICT: "题目或声音配置已更新，请重新加载并核对后再试。",
  INVALID_SPEECH_JOB: "请选择需要准备语音的题目。",
  SPEECH_NOT_READY: "本场语音尚未准备好，请先生成缺失语音。",
  JOB_UNAVAILABLE: "语音任务不存在，请刷新后重试。",
  REQUEST_CONFLICT: "请求内容已改变，请重新发起。",
  SPEECH_GENERATION_FAILED: "语音生成失败，可检查设置后重试。",
  LOCAL_RECORDS_REQUIRED: "请从本机练习记录页面访问。",
  INVALID_EXPORT_FORMAT: "请选择原录音格式或 WAV。",
  EXPORT_IN_PROGRESS: "这场练习正在导出，请稍后再试。",
  EXPORT_TOO_LARGE: "本场材料超过打包大小上限，请逐段下载录音。",
  ASSET_UNAVAILABLE: "这份录音或题图暂不可用。",
  TRANSCRIPTION_REQUIRED:
    "请配置所选转写服务的密钥并启用录音转写。Gemini 流程无需 OpenAI 密钥。",
  VOICE_NOT_CONFIGURED:
    "请在 API 设置中启用 Gemini 自然语音并配置 Gemini 密钥。",
  SPEECH_AUDIO_INVALID: "语音服务未返回有效音频，请检查朗读模型。",
  SPEECH_RETRY_LIMIT: "本次任务已尝试三次，请检查配置后重试未完成项。",
  TRANSCRIPTION_FORMAT_UNSUPPORTED:
    "当前录音格式不受转写服务支持，请使用支持 WebM/Opus 的浏览器。",
  LIVE_CONNECTION_LOST:
    "实时语音连接已中断，已保存录音保留在本机，请恢复讨论。",
  LIVE_PROVIDER_ERROR:
    "实时语音服务未接受请求，请检查实时模型、密钥和账号权限。",
  QWEN_KEY_REQUIRED: "请在 API 设置的“Part 3 实时搭档”中填写百炼 API Key。",
  INVALID_QWEN_ENDPOINT:
    "请填写北京或新加坡业务空间的百炼地址，可直接粘贴 compatible-mode/v1 地址。",
  QWEN_CONNECTION_FAILED:
    "千问实时连接失败，请检查业务空间地址、网络和模型开通状态。",
  QWEN_PROVIDER_ERROR:
    "千问未接受语音请求，请检查模型、音色、密钥所属业务空间及账号额度。",
  QWEN_PROTOCOL_ERROR: "千问实时响应格式异常，请重新连接。",
  QWEN_RESPONSE_INCOMPLETE: "千问回复未完整生成，讨论已暂停，录音已保留。",
  LIVE_TIMEOUT: "搭档响应超时，讨论已暂停，请恢复。",
  LIVE_RECONNECT_REQUIRED:
    "实时连接需要更新，讨论已暂停；恢复后将载入已保存的对话。",
  LIVE_ALREADY_CONNECTED: "此讨论已在另一个连接中进行，请稍后恢复。",
  LIVE_TURN_TOO_LONG: "本轮录音已接近五分钟，已保存并暂停。",
  LIVE_OUTPUT_TOO_LONG: "搭档发言过长，已停止播放并保留记录。",
  PROVIDER_DISABLED: "API 练习尚未启用，请检查 API 设置。",
  PROVIDER_KEY_REQUIRED: "尚未配置所选服务的密钥。",
  INVALID_PROVIDER_SETTINGS: "设置格式不正确，请检查模型名称和密钥。",
  INVALID_API_KEY: "密钥格式不正确，请重新粘贴完整密钥。",
  PROVIDER_AUTH_FAILED:
    "密钥或访问权限未通过验证，请检查账号、模型权限和密钥。",
  PROVIDER_RATE_LIMIT: "服务暂时限流或额度不足，请检查账号后再试。",
  PROVIDER_HTTP_ERROR: "服务返回错误，请检查模型名称与账号状态后再试。",
  PROVIDER_UNAVAILABLE: "服务连接中断或超时，请稍后重试。",
  PROVIDER_INCOMPLETE: "服务没有返回完整回应，本次结果未采用。",
  PROVIDER_REFUSED: "服务拒绝了本次请求，练习进度已保留。",
  PROVIDER_REFUSED_OR_INCOMPLETE: "服务未能返回完整的可用回应。",
  PROVIDER_EMPTY_OUTPUT: "服务返回了空内容，本次结果未采用。",
  PROVIDER_INVALID_OUTPUT: "服务回应格式不符合要求，本次结果未采用。",
  PROVIDER_INPUT_TOO_LARGE: "本次内容过长，请缩短回答后再试。",
  PROVIDER_OUTPUT_TOO_LARGE: "服务返回内容过长，本次结果未采用。",
  PROVIDER_CONFIGURATION_CHANGED:
    "API 设置已变更，本次迟到结果未采用，请重试。",
  PARTNER_CONTENT_REJECTED:
    "搭档回应未通过校验，已保留当前练习。可以暂停或结束讨论。",
  PARTNER_RETRY_UNAVAILABLE: "当前回应已无法重试，可以暂停或结束讨论。",
  PARTNER_FAILED: "搭档暂时未能回应，请稍后重试。",
  TRANSCRIPTION_IN_PROGRESS: "当前录音仍在转写，请稍候再重新连接。",
  TRANSCRIPTION_RETRY_LIMIT:
    "这段录音已达到两次转写上限。录音仍在本机，可暂停后重新作答。",
  TRANSCRIPTION_SIZE_LIMIT: "录音超过转写大小限制，请暂停后录制较短的回答。",
  TRANSCRIPT_REQUIRED: "还没有可用的录音转写，请重新提交回答。",
  TRANSCRIPT_EMPTY_OR_TOO_LARGE:
    "没有得到有效转写，请先回听录音，再重试或重新作答。",
  OPENAI_TRANSCRIPTION_REQUIRED:
    "请在 API 设置中启用 OpenAI 录音转写并配置密钥。",
  GEMINI_PET_USE_NOT_VERIFIED: "Gemini 暂仅开放连接测试，请使用其他服务练习。",
  KEYSTORE_UNLOCK_FAILED: "本机密钥存储无法解密，请检查 Windows 用户账户。",
  KEYSTORE_WRITE_FAILED: "密钥加密保存失败，未改用明文存储。请重试。",
  ENV_KEY_CANNOT_BE_CLEARED:
    "该密钥来自环境变量，请在启动服务的环境中移除并重启。",
  NO_REAL_TRANSCRIPT_EVIDENCE:
    "尚无可用于反馈的真实录音转写。文字演示和已排除回答不参与评价。",
  UNSUPPORTED_EVIDENCE: "反馈引用未通过核对，本次结果未采用。",
  FEEDBACK_IN_PROGRESS: "反馈正在生成，请稍后查看。",
  FEEDBACK_RETRY_LIMIT: "当前回答已达到两次反馈生成上限，已有记录已保留。",
  FEEDBACK_EVIDENCE_CHANGED: "回答记录已变更，请根据更新后的记录重新生成反馈。",
  FINISH_PRACTICE_FIRST: "请先结束本次练习，再生成反馈。",
  DEMO_HAS_NO_ASSESSMENT: "本机演示模式不生成 AI 反馈。",
  STALE_EPOCH: "练习进度已更新，本次旧操作未采用。",
  REVISION_CONFLICT: "练习进度已更新，请重新连接后继续。",
  DEVICE_TAKEN_OVER: "练习已在另一页面继续，请先接管后操作。",
  INTERNAL_ERROR: "本地服务暂时出错，请重新连接。",
};

export function errorMessage(code: unknown) {
  if (typeof code !== "string") return "请求未完成，请重新连接后再试。";
  return (
    messages[code] ??
    (/^[A-Z_]+$/.test(code) ? "当前操作未完成，请重新连接后再试。" : code)
  );
}
