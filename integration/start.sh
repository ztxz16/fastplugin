#!/usr/bin/env bash
# Run in the foreground. The launcher and all arguments are operator-controlled.
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "$0")" && pwd)
node=$(command -v node || true)
if [[ ! -x "$node" || $# -lt 1 ]]; then
    echo "Usage: CUDA_VISIBLE_DEVICES=2,3 ./start.sh MODEL [--devices 0,1] [--port 8009] [-- COMMAND ...]" >&2
    echo "Requires Node.js 22.16 or later in PATH" >&2
    exit 2
fi
node=$(realpath -- "$node")
model=$(realpath -- "$1")
shift
options=()
while [[ $# -gt 0 && $1 != -- ]]; do
    options+=("$1")
    shift
done
if [[ $# -gt 0 ]]; then shift; fi
if [[ $# -eq 0 ]]; then set -- "$kit/studio/bin/studio"; fi
cd "$kit/studio"
exec "$node" "$kit/fastplugin/examples/with-h3.mjs" \
    --binary "$kit/bin/fasth3image" --model "$model" --data "$kit/images" "${options[@]}" -- "$@"
