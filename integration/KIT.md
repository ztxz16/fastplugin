# FastH3Image + FastPlugin + Fast Agent Studio

适用于 Linux x86_64。各引擎的实际 CUDA 编译版本与 GPU 架构见 share/引擎名/BUILD.txt。请安装匹配的 CUDA、cuBLAS、NCCL 和 zlib。机器需要 Node.js 22.16+、git、unshare 和可用的用户命名空间。没有附带模型、Node、LLM 服务和凭据。其他 CPU 或 GPU 建议从源码构建。

```bash
sha256sum --check --quiet SHA256SUMS
export CUDA_VISIBLE_DEVICES=2,3
MODEL=/data/models/MiniMax-H3-Image
./start.sh "$MODEL" --devices 0,1 --port 8009
```

在 Studio 里用 /model 配置兼容 Messages 的文本服务，或在首次启动前把实际地址和名称写入 `studio/settings/defaults.json`。例如已有本地 FastQ4 服务时可填写 `{"base":"http://127.0.0.1:18732","name":"qwen4"}`。文字模型需要单独部署和分配资源。选择审阅或自动模式，直接说“画一把青色茶壶”，再说“保留构图，把壶身改成橙色”。图片会出现在 `studio/runs/turn-*/file-image_*.png`。退出会释放该启动器管理的图片服务。

也可以不启动文本模型，直接通过插件运行一次生图。

```bash
./start.sh "$MODEL" --devices 0,1 --port 8009 -- \
  node ../fastplugin/cli.mjs call image_generate '{"prompt":"A teal ceramic teapot","size":"1024x1024","seed":7823}'
```

子命令的工作目录为包内的 studio。默认结果在 `studio/fastplugin-results/`，原生服务保留一份历史在 `images/`。服务和调用 Key 为本次运行单独创建，绑定回环接口。输出目录和 Studio 设置可能含私有数据，请勿将使用后的整个目录再分发。

要在网页上看图，先用以下命令启动，再从电脑建立 SSH 转发，打开 http://127.0.0.1:18765 。SSH 账户应和启动服务的用户一致，客户端需支持转发到远端 Unix socket。

```bash
# 服务端
./start.sh "$MODEL" --devices 0,1 --port 8009 -- ./bin/studio --web 18765
# 本地电脑，将 HOST 替换为实际的 SSH 主机别名
ssh -N -L 127.0.0.1:18765:/dev/shm/naiveagent-web-18765/http.sock HOST
```

如需重复双轮自动验收，确保有 python3 和兼容的 Messages 服务，使用空的新目录作为 --out。省略 --messages 可以只让测试桩决定工具选择，生图和编辑仍使用真实 H3。

```bash
./start.sh "$MODEL" --devices 0,1 --port 8009 -- bash -c '
  python3 ../fastplugin/integration/studio.py --studio ./bin/studio --box ./bin/studio-box.sh \
    --node "$FASTPLUGIN_NODE" --config "$FASTPLUGIN_CONFIG" --out ./smoke-test \
    --messages http://127.0.0.1:18732 --model qwen4'
```
