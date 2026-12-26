# FastQwenImage 工具包

在 Linux 解压目录里执行 `sha256sum --check --quiet SHA256SUMS`。此包提供原生引擎、FastPlugin、Fast Agent Studio。模型、调用密钥、Node 和对话模型服务请另行提供。Node 22.16+ 只用于插件。运行原生引擎需要兼容的 NVIDIA GPU、CUDA、cuBLAS、NCCL 和 zlib。

## 在浏览器中生成和编辑图片

```bash
nvidia-smi
export MODEL=/data/models/Qwen-Image-2.1
export CUDA_VISIBLE_DEVICES=4
bin/fastqwenimage --model "$MODEL" --port 8008 --output ./results
```

请把上面的卡号换成空闲 GPU 的编号。访问 [本机工作台](http://127.0.0.1:8008/demo)，远程开发机可用 SSH 本地端口转发。共享环境给启动命令加上 `--api-key-file /absolute/path/to/key`，在页面“更多设置”输入同一密钥。

## 命令行和 Fast Agent

下面两种启动方法会自行启动引擎并创建临时令牌。先关掉前台单机服务，同一时间选择一种。

```bash
node fastplugin/examples/with-engines.mjs --image-engine fastqwenimage \
  --binary bin/fastqwenimage --model "$MODEL" -- \
  node fastplugin/cli.mjs call image_generate '{"prompt":"A mint green instant camera on a peach studio background.","seed":218}'
```

```bash
node fastplugin/examples/with-engines.mjs --image-engine fastqwenimage \
  --binary bin/fastqwenimage --model "$MODEL" -- \
  bash -c 'cd studio && exec bin/studio'
```

Studio 需要支持工具的 Messages 模型端点。可先发“画一张薄荷绿色拍立得的产品图”，下一轮发“把相机机身改为珊瑚红，其他不变”。工具会用授权的上一张图片作为编辑输入。原生 API 允许多张 PNG，当前 Agent 的编辑工具一次接受一张已授权图片。

如果已有服务，使用 `fastplugin/examples/qwen-image.local.json`，按需加 `tokenFile`。通过受信任的绝对路径设置 FASTPLUGIN_NODE、FASTPLUGIN_CLI、FASTPLUGIN_CONFIG 即可复用现有进程。
