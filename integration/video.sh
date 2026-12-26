#!/usr/bin/env bash
# Private local demo. The operator, never the agent, chooses both installations.
set -euo pipefail
umask 077
kit=$(cd -- "$(dirname -- "$0")" && pwd)
node=$(command -v node || true)
if [[ ! -x $node || $# -lt 1 ]]; then
    echo "Usage: ./video.sh VIDEO_MODEL [--video-devices 0] [--image-model DIR --devices 1,2] [-- COMMAND ...]" >&2
    exit 2
fi
node=$(realpath -- "$node")
opts=(--video-binary "$kit/bin/fasth3" --video-model "$(realpath -- "$1")" --video-data "$kit/videos")
shift
while [[ $# -gt 0 && $1 != -- ]]; do
    [[ $# -ge 2 ]] || { echo "Missing argument for $1" >&2; exit 2; }
    case $1 in
        --image-model) opts+=(--binary "$kit/bin/fasth3image" --model "$(realpath -- "$2")" --data "$kit/images");;
        --video-base-model) opts+=("$1" "$(realpath -- "$2")");;
        --video-devices|--video-port|--video-parallel|--port|--devices|--parallel) opts+=("$1" "$2");;
        *) echo "Unknown option $1" >&2; exit 2;;
    esac
    shift 2
done
if [[ $# -gt 0 ]]; then shift; fi
if [[ $# -eq 0 ]]; then set -- "$kit/studio/bin/studio"; fi
cd "$kit/studio"
exec "$node" "$kit/fastplugin/examples/with-h3.mjs" "${opts[@]}" -- "$@"
