import { Context, Schema, Logger, h } from 'koishi'

export const name = 'gouqi-sora'

// 声明插件依赖的服务
export const using = ['http'] as const

// 创建一个日志记录器，方便调试
const logger = new Logger(name)

// 定义插件配置项的接口 (已更新)
export interface Config {
  apiUrl: string
  apiKey: string
  timeout: number
  sendAsLink: boolean
  models: {
    name: string
    alias: string
    description: string
    register: boolean // 新增：指令注册开关
  }[]
}

// 使用 Schema 定义配置项，以便在 Koishi 控制台中生成配置界面 (已更新)
export const Config: Schema<Config> = Schema.object({
  apiUrl: Schema.string().description('API 的 URL 地址。一般以/v1结尾').required(),
  apiKey: Schema.string().role('secret').description('您的 API Key。').required(),
  timeout: Schema.number().default(300000).description('API 请求超时时间（毫秒），视频生成可能需要较长时间。'),
  sendAsLink: Schema.boolean().default(true).description('以链接形式发送视频（推荐，可避免因平台限制发送失败）。'),

  // 模型配置表格 (已更新)
  models: Schema.array(Schema.object({
    name: Schema.string().description('模型名称 (用于 API 调用)').required(),
    alias: Schema.string().description('指令别名 (用于机器人指令)').required(),
    description: Schema.string().description('模型描述 (用于指令帮助信息)').default('生成一段视频。'),
    // 新增：注册指令的布尔开关
    register: Schema.boolean().description('注册为指令').default(true),
  })).role('table').description('视频生成模型列表。').default([
    { name: 'sora-1.0', alias: 'sora', description: '使用 Sora 模型生成视频。', register: true },
  ]),
})

async function downloadImageAsBase64(ctx, url, headers = {}) {
  const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
  //10M
  const MAX_CONTENT_SIZE = 10485760;

  // 将返回值命名为 response，使其更清晰
  const response = await ctx.http(url, { responseType: "arraybuffer", headers });

  if (+response.headers.get("content-length") > MAX_CONTENT_SIZE) {
    throw new Error(".file-too-large");
  }
  const mimetype = response.headers.get("content-type");
  if (!ALLOWED_TYPES.includes(mimetype)) {
    throw new Error(".unsupported-file-type");
  }
  const buffer = Buffer.from(response.data); // 确保是 Buffer 类型
  const base64 = buffer.toString('base64');
  return { buffer, base64, dataUrl: `data:${mimetype};base64,${base64}` };
}


export function apply(ctx: Context, config: Config) {
  ctx.command('sora', 'Sora 视频生成指令集')
  for (const model of config.models) {
    if (!model.register) {
      continue
    }

    ctx.command(`sora.${model.alias} <prompt:text>`, model.description)
      .action(async ({ session }, prompt) => {
        // 1. --- 图片和文本预处理 ---

        let cleanPrompt = prompt || ''
        const imgList = h.select(prompt, 'img').map((item) => h.image(item.attrs.src));

        // 从 prompt 文本中移除图片元素
        cleanPrompt = cleanPrompt.replace(/<img[^>]*>/g, '').trim()

        if (!cleanPrompt && imgList.length === 0) {
          return '请输入您的视频创意或描述，也可以发送图片。'
        }

        await session.send(`🎬 正在使用模型 [${model.alias}] 生成视频，请耐心等待...`)

        // 2. --- 构建标准化的 Request Body ---
        let requestBody: any

        if (imgList.length > 0) {
          // 图文混合模式
          const content: any[] = [{ type: 'text', text: cleanPrompt }]
          try {
            for (let i = 0; i < imgList.length; ++i) {
              const base64Image = (await downloadImageAsBase64(ctx, imgList[i].attrs.src))['dataUrl']
              content.push({
                type: 'image_url', image_url: { "url": `${base64Image}` }
              })
            }
          } catch (error) {
            logger.error('图片下载或处理失败:', error);
            return '❌ 图片处理失败，请检查图片链接是否有效、大小是否超限。';
          }

          requestBody = {
            model: model.name,
            messages: [{ role: 'user', content }],
            stream: true,
          }
        } else {
          // 纯文本模式
          requestBody = {
            model: model.name,
            messages: [{ role: 'user', content: cleanPrompt }],
            stream: true,
          }
        }
        // const requestBodySampel = {
        //   "model": "sora-video-landscape-15s",
        //   "messages": [
        //     {
        //       "role": "user",
        //       "content": [
        //         {
        //           "type": "text",
        //           "text": "女孩吃薯片"
        //         },
        //         {
        //           "type": "image_url",
        //           "image_url": {
        //             "url": "data:image/jpeg;base64,..."
        //           }
        //         }
        //       ]
        //     }
        //   ],
        //   "stream": true
        // }
        // 打印请求体到日志，方便调试
        logger.info('向 API 发送请求:', JSON.stringify(requestBody).slice(200))


        try {
          // const response = await ctx.http.post(`${config.apiUrl}/chat/completions`, requestBody, {
          //   headers: {
          //     'Authorization': `Bearer ${config.apiKey}`,
          //     'Content-Type': 'application/json',
          //   },
          //   timeout: config.timeout,
          // })
          // 实际返回如下, 返回的是`，这里转移写了\`
          // const responseSample = `
          //         data: {"id": "chatcmpl-1764498968114", "object": "chat.completion.chunk", "created": 1764498968, "model": "sora", "choices": [{"index": 0, "delta": {"role": "assistant", "content": null, "reasoning_content": "**Generation Process Begins**\n\nInitializing generation request...\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499002520", "object": "chat.completion.chunk", "created": 1764499002, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 9% (running)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499034511", "object": "chat.completion.chunk", "created": 1764499034, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 41% (running)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499066460", "object": "chat.completion.chunk", "created": 1764499066, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 56% (running)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499098324", "object": "chat.completion.chunk", "created": 1764499098, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 69% (running)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499130175", "object": "chat.completion.chunk", "created": 1764499130, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 80% (running)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499162975", "object": "chat.completion.chunk", "created": 1764499162, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 95% (processing)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499184576", "object": "chat.completion.chunk", "created": 1764499184, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Completed**\n\nCache is disabled. Using original URL directly...\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}

          // data: {"id": "chatcmpl-1764499184582", "object": "chat.completion.chunk", "created": 1764499184, "model": "sora", "choices": [{"index": 0, "delta": {"content": "\`\`\`html\n<video src='https://videos.openai.com/az/files/00000000-afd0-7280-8664-6af7f11e7304%2Fraw?se=2025-12-02T00%3A00%3A00Z&sp=r&sv=2024-08-04&sr=b&skoid=8ffff87a-01f1-47c9-9090-32999d4d6380&sktid=a48cca56-e6da-484e-a814-9c849652bcb3&skt=2025-11-30T01%3A07%3A50Z&ske=2025-12-07T01%3A12%3A50Z&sks=b&skv=2024-08-04&sig=dbYjxGZ4NlRhvVl0jsZiLdMTEmlpEw1nUKIJm%2BMovvM%3D&ac=oaisdsorprsouthcentralus' controls></video>\n\`\`\`", "reasoning_content": null, "tool_calls": null}, "finish_reason": "STOP", "native_finish_reason": "STOP"}], "usage": {"prompt_tokens": 0, "completion_tokens": 1, "total_tokens": 1}}

          // data: [DONE]
          // `;
          // const response = responseSample;


          // 3. --- API 调用 (以流的形式) ---
          const responseStream = await ctx.http.post<NodeJS.ReadableStream>(`${config.apiUrl}/chat/completions`, requestBody, {
            headers: {
              'Authorization': `Bearer ${config.apiKey}`,
              'Content-Type': 'application/json',
              'Accept': 'text/event-stream',
            },
            timeout: config.timeout,
            responseType: 'stream',
          });

          // 4. --- 响应处理 (最终修正的流解析) ---
          let videoUrl = '';
          let streamBuffer = ''; // 用于拼接字符串
          const decoder = new TextDecoder('utf-8');

          for await (const chunk of responseStream) {
            //console.log(chunk);
            //Uint8Array(345) [
            //   100,  97, 116,  97,  58,  32, 123,  34, 105, 100,  34,  58,
            //    32,  34,  99, 104,  97, 116,  99, 109, 112, 108,  45,  49,
            //    55,  54,  52,  53,  48,  52,  52,  54,  56,  52,  50,  53,
            //    34,  44,  32,  34, 111,  98, 106, 101,  99, 116,  34,  58,
            //    32,  34,  99, 104,  97, 116,  46,  99, 111, 109, 112, 108,
            //   101, 116, 105, 111, 110,  46,  99, 104, 117, 110, 107,  34,
            //    44,  32,  34,  99, 114, 101,  97, 116, 101, 100,  34,  58,
            //    32,  49,  55,  54,  52,  53,  48,  52,  52,  54,  56,  44,
            //    32,  34, 109, 111,
            //   ... 245 more items
            // ]

            //console.log(chunk.toString());
            //100,97,116,97,58,32,123,34,105,100,34,58,32...

            //console.log(String.fromCharCode.apply(null, chunk));
            //data: {"id": "chatcmpl-1764504468425", "object": "chat.completion.chunk", "created": 1764504468, "model": "sora", "choices": [{"index": 0, "delta": {"content": null, "reasoning_content": "**Video Generation Progress**: 62% (running)\n", "tool_calls": null}, "finish_reason": null, "native_finish_reason": null}], "usage": {"prompt_tokens": 0}}
            //经测试，此处chunk.toString('utf-8')是十六进制字符串如：
            //100,97,116,97,58,32,123,34,105,100,34,58,32,34,99...
            //streamBuffer += String.fromCharCode.apply(null, chunk);能得到正确的String
            //此处容易被ai误导
            //streamBuffer += String.fromCharCode.apply(null, chunk);


            if (typeof chunk === 'string') {
              // 如果块已经是字符串，直接拼接
              streamBuffer += chunk;
            } else if (chunk instanceof Uint8Array || Buffer.isBuffer(chunk)) {
              // 如果块是二进制数据，则使用 TextDecoder 解码
              // { stream: true } 选项是关键，它能正确处理跨块的多字节字符
              streamBuffer += decoder.decode(chunk, { stream: true });
            }
            logger.info(streamBuffer);
            // 处理所有完整的消息 (以 \n\n 分隔)
            let boundary;
            while ((boundary = streamBuffer.indexOf('\n\n')) !== -1) {
              // 提取一条完整的消息
              const message = streamBuffer.substring(0, boundary);
              // 从缓冲区移除已处理的消息
              streamBuffer = streamBuffer.substring(boundary + 2);

              const lines = message.split('\n').filter(line => line.startsWith('data: '));
              for (const line of lines) {
                const dataJson = line.substring(5).trim();
                if (dataJson === '[DONE]') break;

                try {
                  const data = JSON.parse(dataJson);
                  const content = data.choices?.[0]?.delta?.content;

                  if (content) {
                    //const urlMatch = content.match(/<video src='([^']+)'/);
                    const urlMatch = content.match(/<video\s+src=['"]([^'"]+)['"]/);
                    if (urlMatch && urlMatch[1]) {
                      videoUrl = urlMatch[1];
                      break; // 找到 URL，跳出内层循环
                    }
                  }
                } catch (e) {
                  logger.warn('解析 SSE JSON 数据块时出错:', dataJson);
                }
              }
              if (videoUrl) break; // 找到 URL，跳出外层 while 循环
            }
            if (videoUrl) break; // 找到 URL，跳出最外层的 for...await 循环
          }
          const remainingContent = decoder.decode();
          if (remainingContent) {
            streamBuffer += remainingContent;
          }

          // 为防止 URL 在流的末尾且没有 \n\n，再检查一次缓冲区剩余内容
          if (!videoUrl) {
            //const urlMatch = streamBuffer.match(/<video src='([^']+)'/);
            const urlMatch = streamBuffer.match(/<video\s+src=['"]([^'"]+)['"]/);
            if (urlMatch && urlMatch[1]) {
              videoUrl = urlMatch[1];
            }
          }

          if (!videoUrl) {
            logger.warn('流处理完毕，但未能提取到视频URL。');
            return '❌ 视频生成失败：API 返回的数据中未包含视频地址。';
          }

          logger.info(`视频生成成功, URL: ${videoUrl}`);
          const successMessage = `✅ 视频已生成！`;

          // 5. --- 发送结果 ---
          if (config.sendAsLink) {
            await session.send(`${successMessage}\n🎬 视频链接：${videoUrl}`);
          }
          try {
            await session.send(h.video(videoUrl));
            return successMessage;
          } catch (error) {
            logger.warn(`直接发送视频失败，将回退到链接发送: ${error.message}`);
            return `${successMessage}\n⚠️ 视频文件发送失败，请点击链接查看：\n${videoUrl}`;
          }

        } catch (error) {
          // ... 错误处理逻辑保持不变 ...
          logger.error('调用视频生成 API 时出错:', error);
          if (error.code === 'ETIMEDOUT' || (error.isAxiosError && error.message.includes('timeout'))) {
            return `❌ 视频生成超时（超过 ${config.timeout / 1000} 秒），请稍后再试或调整超时设置。`;
          } else if (error.response) {
            logger.error('API 返回错误详情:', error.response.data);
            return `❌ 视频生成失败：API 返回错误 ${error.response.status}。请检查后台日志。`;
          } else {
            return '❌ 视频生成失败，发生未知错误，请检查后台日志。';
          }
        }
      })
  }
}