# FastH3 视频试用

本包适用于 Linux x86_64，架构见 share/fasth3/BUILD.txt。图片版的安装、CPU、CUDA、NCCL、Node.js 22.16+ 等要求见 README.md。视频还需要带 libx264 和 AAC 的 FFmpeg、ffprobe。包中不含模型、文字服务、授权信息。模型可传 MiniMax-H3 基座或 Pika-H3-Flex 六步适配器目录，后者还需要本地的完整 MiniMax-H3 基座。

## 一张卡运行文生视频

```bash
export CUDA_VISIBLE_DEVICES=4
V=/data/models/Pika-H3-Flex
./video.sh "$V" --video-devices 0 -- \
  node ../fastplugin/cli.mjs call video_generate '{"prompt":"A tiny yellow paper sailboat drifting on a forest pond, gentle water sounds.","size":"832x480","frames":124,"seed":47}'
```

子命令在包内 studio 目录执行。附件位于 studio/fastplugin-results，服务原始历史在 videos。用一张 PNG 作首帧时使用下面的命令，路径由用户指定。加上 --last /absolute/end.png 和 JSON 中的 "last_image_id":"last" 可以约束尾帧。

```bash
./video.sh "$V" --video-devices 0 -- \
  node ../fastplugin/cli.mjs call video_animate '{"image_id":"input","prompt":"The camera slowly moves forward. Gentle ambient sound.","seed":48}' --input /absolute/start.png
```

## 让 Agent 先画图再制作视频

下面的配置要求三张空闲卡。前两张运行双卡图片版，第三张跑单卡视频。文本端点需另外准备，在 Studio 使用 /model 配置，或填写 studio/settings/defaults.json。视频默认端口 8010，图片默认端口 8009。两者使用各自的临时令牌，不对外开放。

```bash
export CUDA_VISIBLE_DEVICES=2,3,6
I=/data/models/MiniMax-H3-Image
./video.sh "$V" --video-devices 2 --image-model "$I" --devices 0,1
```

在审阅或自动模式先说“画一只竹柄青色茶壶，1024x1024”，再说“把这张图当首帧，镜头慢慢推近，壶嘴冒出白汽，做成 5 秒钟的视频”。加 `-- ./bin/studio --web 18765` 可启动网页端，SSH 转发方式见 README.md。每个会话只授权最近四张 PNG 用于跨轮编辑和视频关键帧。退出会关闭自己启动的引擎。

## 自动联调

在新解压的目录、配置好文字服务后运行如下命令。用一个未使用过的 WebUI 端口。脚本只访问本机私有套接字。

```bash
./video.sh "$V" --video-devices 2 --image-model "$I" --devices 0,1 -- \
  python3 ../fastplugin/integration/web.py --video --port 18746
```

也可单独验证 Studio 的 Hub 接口和竖屏文生视频。另取一份全新解压的包，指定已就绪的本机文字服务，单独分配视频 GPU。

```bash
export FASTAGENT_HUB_ENDPOINT=http://127.0.0.1:18752
export FASTAGENT_HUB_MODEL=qwen4 FASTAGENT_HUB_INSTANCE=fasth3-test
CUDA_VISIBLE_DEVICES=4 ./video.sh "$V" --video-devices 0 -- \
  python3 ../fastplugin/integration/web.py --hub --video-only
```

FastH3 独立启动也支持参考图、参考视频与音频条件。FastPlugin 接口当前只开放文本、首帧和可选尾帧，避免将项目文件和网络地址暴露给推理服务。插件单附件上限为 32 MiB。
