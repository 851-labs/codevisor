# Sourced inside build_app, after choosing the target. Cargo and bindgen
# only run when building the library, never on the installed computer.
shaders=packages/blood/ui/windows/shaders
renderer=packages/blood/ui/renderer
case "${PROCESSOR_ARCHITEW6432:-${PROCESSOR_ARCHITECTURE:-}}" in
    ARM64) cpu=aarch64 ;;
    *) cpu=x86_64 ;;
esac
key=$(cat "$shaders"/build.ps1 "$shaders"/bake.c "$shaders"/*.rs.inc "$renderer"/renderer.c "$renderer"/*.inc \
    "$renderer"/shaders_wgsl.h packages/blood/ui/package.blood | git hash-object --stdin)
folder="build/windows-shaders/$cpu-$key"
if [ ! -f "$folder/client-wgpu.lib" ]; then
    if ! command -v cargo >/dev/null || ! rustc -vV | grep -q "^host: $cpu-pc-windows-msvc"; then
        echo "Windows client: install Rust for $cpu-pc-windows-msvc to build with precompiled shaders. Using stock wgpu." >&2
        return 0
    fi
    queue powershell.exe -NoProfile -File "$shaders/build.ps1" -OutputFolder "$folder" >&2
fi
export LINK="\"$(cygpath -am "$folder/client-wgpu.lib")\" ${LINK:-}"
