# FastPlugin

FastPlugin 管理插件的接入协议和 Agent 工具。引擎独立开发，按能力接入。比如写网站的 Agent 只需调用一次 `image_generate`，不需要知道用户安装了哪种图片引擎，也不接触 GPU 编号、进程端口或模型目录。

已接入 **FastQwenImage**、**FastH3Image**、**FastH3**、**FastMAGI2** 和 **FastNomas**，支持文生图、图片编辑、文生视频、首尾帧动画和交互世界，包含进度、取消、PNG 和 MP4 附件交付。独立声音仍是离线协议示例。需要 Linux 和 Node.js 22.16+，无需 npm install。引擎可以独立启动和升级。

## MAGI-2 NVFP4

在 FastLLM Hub 中启动 MAGI-2，或按 [FastMAGI2](https://github.com/ztxz16/fastmagi2) 的说明启动本地服务并将 `fastmagi2` 注册为视频提供者。工具支持文字和单张授权首帧，采用 12.5 FPS、5 秒预设，按模型对齐到 65 帧。与 FastH3 同时在线时，在 `bindings` 中为 `video.generate` 和 `video.animate` 选择提供者。

## Qwen-Image-2.1

在本仓库中使用以下命令启动独立引擎，生成图片，下载后自动退出。

```bash
node examples/with-engines.mjs --image-engine fastqwenimage \
  --binary ../fastqwenimage/install/bin/fastqwenimage --model /data/models/Qwen-Image-2.1 -- \
  node cli.mjs call image_generate '{"prompt":"A mint green instant camera on a peach background.","seed":218}'
```

已有服务可用 `--config examples/qwen-image.local.json`。同样的 `image_generate` 和 `image_edit` 工具适用于两种图片引擎。Qwen 默认 1024×1024，H3 默认 2048×2048。Qwen 的原生服务可编辑多张参考图，通用插件的编辑工具每次接受一张授权图片。两个图片引擎同时在线时，在配置里加 `"bindings":{"image.generate":"fastqwenimage","image.edit":"fastqwenimage"}` 指定路由。

与 Pika-H3-Flex 一起使用时，在启动器的 `--` 之前追加 `--video-binary ../fasth3/dist/bin/fasth3 --video-model /data/models/Pika-H3-Flex --video-devices 1`，为视频使用独立的空闲 GPU。Agent 可以将生成的 image_id 交给 video_animate。单独打包请用 `bash integration/package.sh --qwen-only QWEN_INSTALL STUDIO_BINARY STUDIO_BOX_SH NEW_OUTPUT_DIR`。见 [QWEN.md](integration/QWEN.md)。

## 交互世界

从本仓库启动 FastNomas 并连续移动。命令结束后自动释放世界和服务。

```bash
node examples/with-engines.mjs --world-binary ../fastnomas/build/fastnomas \
  --world-model /data/models/Hy-Nomas --world-devices 0 -- \
  node examples/walk.mjs --prompt 'First person view on a misty forest trail.' forward look_right
```

已有服务可直接用 `node examples/walk.mjs --config examples/nomas.local.json forward look_left`。在动作前加 `--input /absolute/start.png` 即可用 PNG 建场。单次 `cli.mjs call` 退出时释放世界，连续动作请使用 walk、同一个 MCP 连接或同一个 JS session。自建 session 应在 finally 中调用 `await api.close()`。

模型先调用 `world_create`，再逐次调用 `world_move`，每次沿用首次返回的 `world_id`。可以附加新 prompt。宿主会检查所属引擎、场景、动作、帧偏移、分辨率和种子，每段交付一个 MP4。FastNomas 的无声 H.264 只接受 12 或 20 帧，FastH3 的 H.264 和双声道 AAC 校验保持独立。世界句柄在会话结束、超时、取消或交付失败后失效。已有 MP4 附件继续保留。

打包全部四个引擎时运行 `bash integration/package.sh H3_IMAGE_INSTALL STUDIO_BINARY STUDIO_BOX_SH NEW_OUTPUT_DIR VIDEO_INSTALL NOMAS_INSTALL QWEN_INSTALL`。安装目录是各自运行 cmake --install 后的前缀。此操作只收集二进制和必要文件，按需开启服务。

单独打包使用 `bash integration/package.sh --world-only NOMAS_INSTALL STUDIO_BINARY STUDIO_BOX_SH NEW_OUTPUT_DIR`。同时打包图片、视频和世界时，在原视频包命令末尾追加 FastNomas 安装目录。用法见 [WORLD.md](integration/WORLD.md)。

## 先生成一段视频

使用独立 FastH3 仓库编译好的原生服务。需要 FFmpeg 和 ffprobe。模型目录可以是完整的 MiniMax-H3，或含 base_model/ 的 Pika-H3-Flex 六步版。基座和适配器分别存放时可补充 `--video-base-model DIR`。

```bash
export CUDA_VISIBLE_DEVICES=4
V=../fasth3/dist/bin/fasth3
MODEL=/data/models/Pika-H3-Flex
node examples/with-h3.mjs --video-binary "$V" --video-model "$MODEL" --video-devices 0 -- \
  node cli.mjs call video_generate '{"prompt":"A small paper boat drifting on a forest pond. Quiet lake sounds.","size":"832x480","frames":124,"seed":47}'
```

用一张 PNG 作首帧时，把后面的子命令换成 `node cli.mjs call video_animate '{"image_id":"input","prompt":"Soft steam rises from the teapot."}' --input /absolute/start.png`。如需尾帧，另加 `--last /absolute/end.png` 和 JSON 字段 `"last_image_id":"last"`。文件由宿主授权，模型只能引用 ID。

视频默认 124 帧、24 fps，约 5.17 秒。可选帧数为 124、141、158 直至 345，尺寸以工具 schema 为准。单个视频附件上限 32 MiB，先验证 MP4、H.264、AAC、帧数与尺寸再交付。只在显式下载或 MCP resources/read 时传回媒体字节。引擎本身还支持有序参考素材，插件只开放文本、首帧和尾帧。

## 联动图片和视频

已有服务可用 [两种引擎配置示例](examples/h3.local.json)。共享机器请为每个引擎单独设置 tokenFile。用启动器管理三个空闲 GPU 时，在 FastPlugin 仓库运行以下命令。前两个 GPU 运行图片，第三个运行视频。无需接入图片时省略图片的参数。

```bash
CUDA_VISIBLE_DEVICES=2,3,6 node examples/with-h3.mjs \
  --binary ../fasth3image/dist/bin/fasth3image --model /data/models/MiniMax-H3-Image --devices 0,1 \
  --video-binary "$V" --video-model "$MODEL" --video-devices 2
```

将启动器打印的三条 export 复制到另一个终端，启动新版 Studio。先要求画一把茶壶，再要求“用上张图片作首帧，镜头缓慢推进，壶嘴冒出蒸气”。Fast Agent 会得到本次会话中已交付的 PNG ID，MP4 可在网页端播放或保存，终端打印 `runs/turn-*/file-video_*.mp4` 文件路径。预打包启动方式见 [VIDEO.md](integration/VIDEO.md)。

## 生成一张图

在本仓库根目录执行以下命令。把 H3 路径替换成独立仓库的构建产物和图片版目录。示例使用两张空闲卡，启动程序会绑定回环地址，生成临时 Key，等服务就绪后再运行命令。子命令结束会释放 GPU。

```bash
export CUDA_VISIBLE_DEVICES=2,3
H3=../fasth3image/dist/bin/fasth3image
MODEL=/data/models/MiniMax-H3-Image
node examples/with-h3.mjs --binary "$H3" --model "$MODEL" --devices 0,1 -- \
  node cli.mjs call image_generate '{"prompt":"A small teal ceramic teapot on a walnut desk","size":"1024x1024","seed":7823}'
```

默认将图片交付到 `./fastplugin-results/`，原生服务历史保存在 `./h3-output/`。用 `--output DIR` 和启动器的 `--data DIR` 分别指定。路径都由操作者指定。JSON 输出包含图片文件名、尺寸、种子和 SHA-256。引擎保留自己的原始历史，清理聊天不会删除引擎历史。

## 常驻和接入 Agent

省略上面的 `--` 及后续命令，启动器会保持运行并打印三个 export 命令。在第二个终端执行它们后使用下列命令。需要继续编辑时选择一个已授权的 PNG，`--input` 把它注册为本次调用的 `input`。

```bash
node "$FASTPLUGIN_CLI" tools
node "$FASTPLUGIN_CLI" call image_edit '{"image_id":"input","prompt":"Change the teapot to orange ceramic","size":"1024x1024","seed":7824}' --input /path/to/teapot.png
node "$FASTPLUGIN_CLI" mcp
```

- **Fast Agent Studio** 使用支持媒体工具的版本。在同一个环境中启动前台 `./fastagent` 或 `./fastagent --web 18765`。已运行的旧进程需重启才能继承配置。选择“审阅后写入”或“自动写入”，直接说“帮我画一把青色的茶壶”，接着说“把壶身改成橙色”。只读模式、独立浏览器任务不开放媒体工具。每轮合计最多四次媒体调用，跨轮仅授权本会话最近四张已交付图片。附件独立于项目和补丁。WebUI 支持预览、保存和复制 ID。CLI 可从工作目录的 `runs/turn-*/file-image_*.png` 取回。
- **其他 MCP 客户端** 将命令设为 Node 绝对路径，参数为 `["/absolute/fastplugin/cli.mjs","mcp","--config","/absolute/config.json","--output","/absolute/per-session-results"]`。使用独立 stdio 会话隔离资源。支持 `tools/list`、`tools/call`、进度通知、`notifications/cancelled`、`resources/list` 和 `resources/read`。工具结果返回简短文本、structuredContent 和资源链接。仅显式读取资源才返回媒体字节。没有 MCP 客户端时也能通过 `tools --format messages|codex|chat` 查看投给模型的工具定义。
- **FastLLM Hub** 启动 Fast Agent 时可转发由管理员设置的 `FASTPLUGIN_CLI`、`FASTPLUGIN_CONFIG` 和 `FASTPLUGIN_NODE`。三者使用绝对路径，仅给 Hub 运行账户开放必要的读取、目录遍历及 Node 执行权限。Hub 需安装包含此适配的 Fast Agent，不能直接用旧发布版。Hub 的安装商店、插件包签名发布和 GPU 调度尚未接入。启动器的临时目录只允许当前用户访问，跨账户请自行配置专用服务。

### 已有服务

用 `--config` 指向宿主维护的文件，或设置 `FASTPLUGIN_CONFIG`。本地无 Key 的配置见 [h3image.local.json](examples/h3image.local.json)。共享机器应开启原生服务的 `--api-key-file` 并设置 `tokenFile`。默认只支持 `http://127.0.0.1:端口`，远端可走 SSH 本地转发。不要把配置或令牌放入 Agent 可以修改的项目。

```json
{
  "engines": [{"engine":"fasth3image","endpoint":"http://127.0.0.1:8009","tokenFile":"/path/to/private-token"}],
  "allow": ["image.generate","image.edit"],
  "timeoutMs": 1800000
}
```

运行时以 `GET /v1/plugin`、健康状态、宿主指定的引擎 ID 和 allow 的交集决定展示哪些工具。多个提供者须用 `bindings` 显式选择。原生图片协议为 `POST /v1/images/jobs`、按 ID 查询、取消和取回 content。不会执行清单中的命令、跟随重定向、把路径传给模型或自动重试提交。断连且未收到提交 ID 时，上游任务有可能继续运行。图片参数支持 prompt、可选 seed 及 size，边长 512–2048，32 的倍数，默认 2048²。明确指定尺寸时使用同尺寸生成画布，六步不变。

## 开发与测试

在仓库根目录执行以下命令即可检查注册表、任务和附件。无需 GPU、模型或第三方 npm 包。

```bash
node cli.mjs --help
node --test
node tools/check.mjs check
node tools/check.mjs plan
```

[示例流程](examples/scene.json) 先生成一张庭院图，H3 将其用作视频首帧，Nomas 用同一张图创建世界。声音示例单独生成一句旁白。`plan` 只检查输入依赖，不执行模型。将命令换成 `messages`、`codex`、`chat` 或 `mcp` 可以查看相应的工具定义。

运行时由 `session.mjs` 负责工具选择和取消信号，`jobs.mjs` 发起并轮询原生任务，`attachments.mjs` 校验授权、内容和文件摘要，`mcp.mjs` 处理协议。关闭会话会取消已获得 ID 的在途任务。新工具需要更新对应的 profile 和测试。打包器只收集明确列出的文件，增加运行时模块后应同步修改 `integration/package.sh`。

在两个引擎仓库分别执行 `cmake --install build --prefix "$PWD/dist"`，再从 FastPlugin 目录组装。输出必须是新目录。省略最后的参数可只打包图片版。

```bash
bash integration/package.sh ../fasth3image/dist /path/to/fastagent-studio \
  /path/to/fastagent/studio/box.sh ./dist-kit ../fasth3/dist
(cd dist-kit && sha256sum --check --quiet SHA256SUMS)
```

安装包用法见 [图片版](integration/KIT.md) 和 [视频版](integration/VIDEO.md)。

`integration/studio.py` 通过 Studio RPC 实际发两轮消息，校验下载附件的 SHA-256、项目隔离和新会话不可见。用 `--messages` 指定兼容 Messages 的真实模型服务。省略时由测试桩指定工具，图片始终交给配置的引擎处理。

```bash
python3 integration/studio.py --studio /path/to/bin/studio --box /path/to/bin/studio-box.sh \
  --node "$(command -v node)" --config "$FASTPLUGIN_CONFIG" --out ./new-smoke-run \
  --messages http://127.0.0.1:18732 --model qwen4
```

## 仓库边界

| 维护方 | 开发内容 | 升级影响 |
| --- | --- | --- |
| fastplugin | 图片、视频、音频、世界等能力定义，参数、结果、工具格式、路由、跨插件兼容测试。图片与视频任务、附件与 MCP stdio 服务 | 新增能力时更新协议包。增加现有能力的另一个提供者时无需修改代码 |
| fasth3image 等独立引擎 | 各自的模型、加载器、算子、显存估算、启动程序、服务、适配器、测试、二进制包 | 引擎独立构建、锁定 Runtime、发行及回滚。无需交叉编译其他引擎 |
| fastllm-hub | 安装验签、权重管理、设备预留、进程监管、权限确认、工作台和文件交付 | 消费一次通用插件接口。现有文本引擎继续沿用原接口 |
| fastllm-runtime | 至少两个引擎验证过的通用 C++/CUDA 组件，可选协议辅助代码 | 每个引擎自行选择并锁定版本 |
| FastAgent、Codex、OpenCode、Claude Code 等宿主 | 把可用工具加入各自的调用循环，显示审批、进度和结果 | 不包含模型分支。按目标 Agent 的工具白名单、沙箱和接口分别验收 |

一个引擎可提供多种能力，同一种能力也可由多个引擎提供。例如 H3 视频引擎可同时声明文生视频和图生视频。FastH3Image 与 FastQwenImage 声明相同的图片能力。**插件按用途分类，仓库按独立构建和发布的边界划分。**

## 给独立引擎开发者

把以下文件作为 `plugin.json` 保存在自己的引擎仓库。每个文件只描述一个引擎，其版本、平台、可执行文件、运行库依赖和签名由发布包管理。清单本身不能指定任意命令、网络地址或权限。完整字段见 [Schema](spec/engine.v1.schema.json)。

```json
{
  "schema": 1,
  "engine": "myimage",
  "capabilities": ["image.generate", "image.edit"]
}
```

开发时对只含清单的目录做检查。可在 CI 使用固定版本的检查工具，推理程序不依赖检查工具。实际部署计划由经过验证的安装记录提供清单，禁止自动加载项目目录中的文件。

```sh
node tools/check.mjs check /path/to/manifests
node tools/check.mjs plan /path/to/manifests /path/to/scenario.json
```

在 [profiles](profiles) 里定义每种操作的公共输入、输出和简介。在 [示例清单](examples/engines) 中只引用能力名。扩展已有能力时只需要新引擎自己的清单和适配实现。新增一种操作时才需要增加相应 profile 和测试。当前工具名称将能力名中的点换成下划线。

| 类别 | 当前定义 | 输出 |
| --- | --- | --- |
| 图片 | `image.generate`、`image.edit` | 图片 |
| 视频 | `video.generate`、`video.animate` | 视频 |
| 声音 | `audio.speech`、`audio.transcribe` | 音频或转写结果 |
| 世界 | `world.create`、`world.move` | 会话或画面片段 |

`allow` 和 `bindings` 在示例中模拟宿主的权限和默认引擎选择。实际使用时只能由可信宿主传入。缺少授权或引擎时不向模型展示该工具。有多个提供者时请显式绑定，例如 `{"image.generate":"myimage"}`。指定引擎消失时报告错误，避免静默改用另一模型或外部服务。示例中的结果 ID 仅用于检查依赖，不能作为实际文件访问凭据。
