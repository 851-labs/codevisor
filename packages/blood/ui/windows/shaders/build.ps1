# Build the same pinned wgpu-native as ui/package.blood, with smaller D3D12
# heaps and the app's compiled shader stages. Only the build tool writes files.
param([Parameter(Mandatory)][string]$OutputFolder)
$ErrorActionPreference = 'Stop'
$nativeCommit = '6aed50955d934ac36049ba8d002034841633ae02'
$utf8 = [Text.UTF8Encoding]::new($false)
# Git's sh puts its Unix link utility ahead of the Visual Studio linker.
$tools = Get-Command link.exe -All | Where-Object { Test-Path "$($_.Path | Split-Path)/cl.exe" } | Select-Object -First 1
if (!$tools) { throw 'Run in a Visual Studio developer shell' }
$env:Path = (Split-Path $tools.Path) + ';' + $env:Path

function Run-Checked([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE) { throw "$Program failed ($LASTEXITCODE)" }
}

function Replace-Once([string]$Text, [string]$From, [string]$To) {
    if ($Text.IndexOf($From) -lt 0 -or $Text.IndexOf($From) -ne $Text.LastIndexOf($From)) {
        throw "Review the Windows wgpu build against the new source ($From)"
    }
    $Text.Replace($From, $To)
}

$target = ((Run-Checked rustc @('-vV')) -match '^host: ') -replace '^host: ', ''
$target = [string]$target
if ($target -notmatch '^(x86_64|aarch64)-pc-windows-msvc$') { throw "Expected a native MSVC Rust toolchain, got $target" }
$dir = (New-Item -ItemType Directory -Force $OutputFolder).FullName
# Keep Cargo's nested object paths short, including in deep worktrees.
$parent = (Resolve-Path build).Path
$work = (New-Item -ItemType Directory "$parent/wgpu-$PID-$([guid]::NewGuid().ToString('N').Substring(0,8))").FullName
$env:CARGO_TARGET_DIR = "$work/native/target"
Push-Location $work
Run-Checked git @('-c','advice.detachedHead=false','clone','--quiet','--depth','1','--branch','v29.0.1.1','https://github.com/gfx-rs/wgpu-native.git','native')
if ((Run-Checked git @('-C','native','rev-parse','HEAD')) -ne $nativeCommit) { throw 'Unexpected wgpu-native revision' }
Run-Checked git @('-C','native','submodule','update','--init','--depth','1','ffi/webgpu-headers')
if (!$env:LIBCLANG_PATH -and !(Test-Path "$(Split-Path (Get-Command clang).Source)/libclang.dll")) {
    if ($target -notlike 'x86_64-*') { throw 'Set LIBCLANG_PATH to the directory of libclang.dll for bindgen' }
    # The VS Clang component can omit the DLL. This wheel contains the
    # native library. No Python installation is needed.
    $url = 'https://files.pythonhosted.org/packages/0b/2d/3f480b1e1d31eb3d6de5e3ef641954e5c67430d5ac93b7fa7e07589576c7/libclang-18.1.1-py2.py3-none-win_amd64.whl'
    Run-Checked curl.exe @('-fsSL',$url,'-o','clang.zip')
    if ((Get-FileHash clang.zip).Hash -ne '4DD2D3B82FAB35E2BF9CA717D7B63AC990A3519C7E312F19FA8E86DCC712F7FB') {
        throw 'Unexpected libclang archive'
    }
    Expand-Archive clang.zip libclang
    $env:LIBCLANG_PATH = "$work/libclang/libclang-18.1.1.data/platlib/clang/native"
}
$env:BINDGEN_EXTRA_CLANG_ARGS = ($env:INCLUDE.Split(';') | Where-Object { $_ } | ForEach-Object { '-I"' + $_ + '"' }) -join ' '
$env:CARGO_PROFILE_RELEASE_LTO = 'false'
$env:CARGO_PROFILE_RELEASE_CODEGEN_UNITS = '16'
$features = @('--manifest-path','native/Cargo.toml','--no-default-features','--features','dx12,vulkan,wgsl')
$meta = (Run-Checked cargo (@('metadata','--format-version','1','--locked','--filter-platform',$target) + $features)) | ConvertFrom-Json
$hal = ($meta.packages | Where-Object name -eq 'wgpu-hal').manifest_path
Copy-Item -LiteralPath (Split-Path $hal) -Destination hal -Recurse
Add-Content native/Cargo.toml "`n[patch.crates-io]`nwgpu-hal = {path='../hal'}"
$conv = "$work/native/src/conv.rs"
$small = 'memory_hints: wgt::MemoryHints::Manual { suballocated_device_memory_block_size: 4*1024*1024..4*1024*1024 },'
[IO.File]::WriteAllText($conv, (Replace-Once ([IO.File]::ReadAllText($conv)) 'memory_hints: Default::default(),' $small), $utf8)

$shader = "$work/hal/src/dx12/shader_compilation.rs"
$source = [IO.File]::ReadAllText($shader)
$save = [IO.File]::ReadAllText("$PSScriptRoot/record.rs.inc")
$marker = 'let shader_data = shader_data.unwrap();'
[IO.File]::WriteAllText($shader, (Replace-Once $source $marker "$marker`n$save"), $utf8)
$build = @('build','--offline','--release','-j','4') + $features
Run-Checked cargo $build
$lib = "$env:CARGO_TARGET_DIR/release/wgpu_native.lib"
$stages = (New-Item -ItemType Directory hal/src/dx12/shaders).FullName
New-Item -ItemType Directory include/webgpu | Out-Null
Copy-Item native/ffi/wgpu.h,native/ffi/webgpu-headers/webgpu.h include/webgpu
Run-Checked clang @('-std=c23','-O1',"-I$work/include", "$PSScriptRoot/bake.c",'-o',"$work/bake.exe",$lib,'-luserenv','-lws2_32','-lntdll')
Push-Location $stages
$env:UI_GPU = 'software'
$entries = @(Run-Checked "$work/bake.exe" @())
if ($entries.Count -eq 0) { throw 'Direct3D 12 pipelines succeeded but the FXC recorder emitted no stages. Check the pinned wgpu-hal FXC hook.' }
[IO.File]::WriteAllLines("$stages/list.rs", [string[]](@('&[') + $entries + @(']')), $utf8)
Pop-Location

# Rebuild from the original file. The delivered library can only look up
# bytes embedded in the executable, never files in a user's working folder.
$lookup = [IO.File]::ReadAllText("$PSScriptRoot/lookup.rs.inc")
$marker = 'let mut shader_data = None;'
[IO.File]::WriteAllText($shader, (Replace-Once $source $marker "$lookup`n    $marker"), $utf8)
Run-Checked cargo ($build + @('--locked'))
Move-Item -LiteralPath $lib -Destination "$dir/client-wgpu.lib" -Force
Pop-Location
if ((Split-Path (Resolve-Path -LiteralPath $work).Path) -eq $parent) {
    Remove-Item -LiteralPath $work -Recurse -Force
}
