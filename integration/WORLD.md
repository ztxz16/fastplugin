# FastNomas 漫游工具包

在解压目录执行 `sha256sum --check --quiet SHA256SUMS`。需要 Linux、与二进制对应的 NVIDIA GPU 和 CUDA 动态库、带 libx264 的 FFmpeg，以及 HY-NOMAS 权重。独立引擎无需 Python 和 Node。FastPlugin 和 Studio 联动需要 Node.js 22.16+。请先用 `nvidia-smi` 确认空闲卡。

## 单机体验

```bash
export MODEL=/data/models/Hy-Nomas
export CUDA_VISIBLE_DEVICES=0
bin/fastnomas --model "$MODEL" --port 8007
```

浏览器打开 `http://127.0.0.1:8007/demo`。远程机器使用 SSH 端口转发。共享环境建议用 `--api-key-file` 指定启动用户独享的令牌文件，在页面“访问密钥”中填入同一令牌。创建后用 WASD 移动，用方向键转头。按“结束”释放场景。

## FastPlugin

先退出上面的单机服务。以下命令会创建临时令牌、启动服务、走完指定路线，然后自动退出。已有首帧可以在动作前加 `--input /absolute/start.png`。

```bash
node fastplugin/examples/with-engines.mjs \
  --world-binary bin/fastnomas --world-model "$MODEL" -- \
  node fastplugin/examples/walk.mjs --prompt 'First person view on a forest trail at sunrise.' forward look_right
```

## Fast Agent

Studio 需配置可调用工具的对话模型。当前目录包含 Studio 程序和插件，模型 API、凭据和模型权重需单独准备。请从可信的专用目录运行，将 Studio 的模型地址和模型名设为自己的 Messages 端点与名称。

```bash
node fastplugin/examples/with-engines.mjs \
  --world-binary bin/fastnomas --world-model "$MODEL" -- \
  bash -c 'cd studio && exec bin/studio'
```

可发送“用世界模型创建一条松林小径，前进一步再转头向右，把三段视频都发给我”。在同一轮内串联动作，一轮共可使用四次媒体工具。世界只在本轮有效，视频附件会保留。若需长时间操作，使用独立服务的浏览器页面。
