#!/usr/bin/env bash
# Assemble only the runtime assets. Installs may also contain unrelated binaries,
# user configuration and local credentials.
set -euo pipefail
umask 077
primary=fasth3image
if [[ ${1:-} == --world-only || ${1:-} == --qwen-only ]]; then
    option=$1
    shift
    [[ $# == 4 ]] || { echo "Usage: bash integration/package.sh $option ENGINE_INSTALL STUDIO_BINARY STUDIO_BOX_SH NEW_OUTPUT_DIR" >&2; exit 2; }
    if [[ $option == --world-only ]]; then primary=fastnomas; else primary=fastqwenimage; fi
fi
if (( $# < 4 || $# > 7 )); then
    echo "Usage: bash integration/package.sh IMAGE_INSTALL STUDIO_BINARY STUDIO_BOX_SH NEW_OUTPUT_DIR [VIDEO_INSTALL [NOMAS_INSTALL [QWEN_INSTALL]]]" >&2
    exit 2
fi

plugin=$(cd -- "$(dirname -- "$0")/.." && pwd)
check_engine() {
    local root=$1 name=$2
    [[ -x "$root/bin/$name" && -x "$root/bin/$name-generate" &&
       -f "$root/share/$name/plugin.json" && -f "$root/share/$name/demo.html" ]] ||
        { echo "Incomplete $name install at $root" >&2; exit 1; }
}
copy_engine() {
    local root=$1 name=$2
    install -m755 "$root/bin/$name" "$root/bin/$name-generate" "$kit/bin/"
    local share=$kit/share/$name
    mkdir "$share"
    cp "$root/share/$name"/{plugin.json,demo.html,LICENSE,LICENSE.flashinfer,NOTICE,THIRD_PARTY.txt} "$share/"
    if [[ -f "$root/share/$name/BUILD.txt" ]]; then cp "$root/share/$name/BUILD.txt" "$share/"; fi
    if [[ $name != fastnomas ]]; then cp "$root/share/$name"/openapi.json "$share/"; fi
    if [[ $name == fasth3image ]]; then
        cp "$root/share/$name"/image-workspace.{css,js} "$share/"
    elif [[ $name == fastqwenimage ]]; then
        cp "$root/share/$name/LICENSE.cutlass" "$share/"
    fi
}
install_script() {
    sed 's/\r$//' "$1" > "$2"
    chmod 755 "$2"
}

check_engine "$1" "$primary"
if [[ $# -ge 5 ]]; then check_engine "$5" fasth3; fi
if [[ $# -ge 6 ]]; then check_engine "$6" fastnomas; fi
if [[ $# == 7 ]]; then check_engine "$7" fastqwenimage; fi
[[ -x "$2" && -f "$3" ]] || { echo "Missing Studio executable or box script" >&2; exit 1; }
mkdir -m700 -- "$4"
kit=$(realpath -- "$4")
mkdir -p "$kit"/{bin,share,studio/bin,studio/settings,fastplugin/{integration,examples/engines,tools,profiles,spec,runtime}}

copy_engine "$1" "$primary"
cp "$plugin"/{cli.mjs,package.json,README.md} "$kit/fastplugin/"
cp "$plugin"/integration/{studio.py,web.py,overhead.mjs} "$kit/fastplugin/integration/"
cp "$plugin"/examples/{with-h3.mjs,with-engines.mjs,walk.mjs,nomas.local.json,qwen-image.local.json,h3.local.json,h3image.local.json,scene.json} "$kit/fastplugin/examples/"
cp "$plugin"/examples/engines/{audio-fixture,h3,nomas,qwen-image}.json "$kit/fastplugin/examples/engines/"
cp "$plugin"/spec/engine.v1.schema.json "$kit/fastplugin/spec/"
cp "$plugin"/profiles/{audio,image,video,world}.json "$kit/fastplugin/profiles/"
cp "$plugin"/runtime/{attachments,images,jobs,mcp,session,videos}.mjs "$kit/fastplugin/runtime/"
cp "$plugin"/tools/{check,registry}.mjs "$kit/fastplugin/tools/"
install -m755 "$2" "$kit/studio/bin/studio"
install_script "$3" "$kit/studio/bin/studio-box.sh"
if [[ $primary == fastnomas ]]; then
    cp "$plugin/integration/WORLD.md" "$kit/README.md"
elif [[ $primary == fastqwenimage ]]; then
    cp "$plugin/integration/QWEN.md" "$kit/README.md"
else
    install_script "$plugin/integration/start.sh" "$kit/start.sh"
    cp "$plugin/integration/KIT.md" "$kit/README.md"
fi

if [[ $# -ge 5 ]]; then
    copy_engine "$5" fasth3
    install_script "$plugin/integration/video.sh" "$kit/video.sh"
    cp "$plugin/integration/VIDEO.md" "$kit/VIDEO.md"
    printf '\n视频和图片联动用法见 VIDEO.md。\n' >> "$kit/README.md"
fi
if [[ $# -ge 6 ]]; then
    copy_engine "$6" fastnomas
    cp "$plugin/integration/WORLD.md" "$kit/WORLD.md"
    printf '\nFastNomas 用法见 WORLD.md。\n' >> "$kit/README.md"
fi
if [[ $# == 7 ]]; then
    copy_engine "$7" fastqwenimage
    cp "$plugin/integration/QWEN.md" "$kit/QWEN.md"
    printf '\nFastQwenImage 用法见 QWEN.md。同一会话请选择一个图片引擎，或显式设置 bindings。\n' >> "$kit/README.md"
fi
cd "$kit"
find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum > SHA256SUMS
sha256sum --check --quiet SHA256SUMS
