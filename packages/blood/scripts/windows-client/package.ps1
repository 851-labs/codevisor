# Build the per-user desktop setup. Signing is opt-in.
param(
    [Parameter(Mandatory)][string]$App,
    [string]$Client = 'build/packages/Codevisor',
    [Parameter(Mandatory)][string]$Out,
    [Parameter(Mandatory)][ValidateRange(1,2147483647)][int]$Build,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?\z')][string]$Version,
    [ValidateSet('x64','arm64')][string]$Arch = 'x64',
    [ValidatePattern('\A[0-9A-Fa-f]{40}\z')][string]$CertificateThumbprint,
    [string]$TimestampUrl,
    [switch]$Trial
)
$ErrorActionPreference = 'Stop'
if ([bool]$CertificateThumbprint -ne [bool]$TimestampUrl) {
    throw 'Signing requires both -CertificateThumbprint and -TimestampUrl'
}
$source = (Resolve-Path -LiteralPath $App).Path
if (Test-Path -LiteralPath $Out) { throw 'Choose a fresh output folder' }
$out = (New-Item -ItemType Directory -Path $Out).FullName
$payload = (New-Item -ItemType Directory -Path "$out\payload").FullName
$target = @{x64='x86_64'; arm64='aarch64'}[$Arch]
Get-ChildItem -LiteralPath $source | Copy-Item -Destination $payload -Recurse
foreach ($file in 'Codevisor.exe','Codevisor.names','report-build.json','screen_channel.dll','LICENSE','THIRD_PARTY_NOTICES.md') {
    Copy-Item -LiteralPath "$Client\$file" -Destination "$payload\bin\$file" -Force
}
Copy-Item -LiteralPath "$Client\browser" -Destination "$payload\bin\browser" -Recurse
foreach ($name in 'bin\Codevisor.exe','bin\browser\codevisor-browser.exe','bin\browser\codevisor-browser.dll','bin\browser\libcef.dll',
                   'bin\screen_channel.dll','bin\codevisor-server.exe','libexec\codevisor-update.exe',
                   'libexec\codevisor-runner.exe','bin\codevisor-sandbox.exe','bin\codevisor-browser-host.exe',
                   'bin\codevisor-desktop.exe','bin\codevisor-processes.exe','bin\vcruntime140.dll','libexec\vcruntime140.dll',
                   'bin\ffmpeg.exe','runtime\node\node.exe','runtime\draw-page\draw-page.mjs','plugins\popular.json',
                   'terminal\ghostty-vt.wasm','THIRD-PARTY-NOTICES.txt') {
    if (!(Test-Path -LiteralPath "$payload\$name" -PathType Leaf)) { throw "Missing $name" }
}
foreach ($file in Get-ChildItem -LiteralPath $payload -File -Recurse) {
    if ($file.Extension -notin '.exe','.dll') { continue }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($file.FullName))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw "Invalid executable $file" }
        $reader.BaseStream.Position = 60
        $reader.BaseStream.Position = $reader.ReadUInt32()
        if ($reader.ReadUInt32() -ne 0x4550) { throw "Invalid PE header in $file" }
        if ($reader.ReadUInt16() -ne @{x64=0x8664;arm64=0xaa64}[$Arch]) { throw "Wrong architecture for $file" }
    } finally { $reader.Dispose() }
}
[IO.File]::WriteAllText("$out\windows-build","$Build")
$keyModule = ([Uri](Resolve-Path -LiteralPath "$PSScriptRoot/../../../../scripts/release/blood-app/update-key.mjs").Path).AbsoluteUri
$updateKey = node --input-type=module -e "import { updateKey } from '$keyModule'; process.stdout.write(updateKey(process.env))"
if ($LASTEXITCODE -or !$updateKey) { throw 'The app needs the key of the update feed' }
$manifest = [ordered]@{ version = $Version; buildNumber = $Build; updateKey = $updateKey } | ConvertTo-Json -Compress
[IO.File]::WriteAllText("$payload\BUILD.json",$manifest)
[IO.File]::WriteAllText("$payload\VERSION","$Version`n")
$numbers = ($Version -split '[-+]')[0] -split '\.'
[IO.File]::WriteAllText("$out\version.h","#define VERSION_NUMBERS $($numbers -join ','),0`n#define VERSION_NAME `"$Version`"`n")
rc.exe /nologo "/i$out" "/fo$out/app.res" "$PSScriptRoot/../../../../apps/client/installed/windows/starter.rc"
if ($LASTEXITCODE) { throw 'The icon failed to compile' }
$starter = "$PSScriptRoot/../../../../apps/client/installed/windows/starter.c"
clang --driver-mode=cl "--target=$target-pc-windows-msvc" /nologo /clang:-std=c23 /MT /O2 /W4 /WX /c $starter "/Fo$out/starter.obj"
if ($LASTEXITCODE) { throw 'The starter failed to compile' }
lld-link "$out/starter.obj" "$out/app.res" "/out:$out/Codevisor.exe" /Brepro /subsystem:windows /manifest:embed shell32.lib user32.lib ole32.lib uuid.lib propsys.lib advapi32.lib
if ($LASTEXITCODE) { throw 'The starter failed to link' }
$options = @("/DOUT=$out","/DBUILD=$Build","/DVERSION=$Version","/DNUMBERS=$($numbers -join '.').0","/DARCH=$Arch")
if ($CertificateThumbprint) {
    $sign = @{ CertificateThumbprint = $CertificateThumbprint; TimestampUrl = $TimestampUrl }
    # The bootstrap of Chromium only loads libraries of its own publisher once it is signed.
    Get-ChildItem -LiteralPath "$payload\bin\browser" -File | Where-Object Extension -in '.exe','.dll' | ForEach-Object {
        & "$PSScriptRoot/sign.ps1" -File $_.FullName @sign
    }
    foreach ($name in 'bin\Codevisor.exe','bin\screen_channel.dll','bin\codevisor-server.exe',
                      'bin\codevisor-sandbox.exe','bin\codevisor-browser-host.exe','bin\codevisor-desktop.exe',
                      'bin\codevisor-processes.exe','bin\ffmpeg.exe','libexec\codevisor-runner.exe','libexec\codevisor-update.exe') {
        & "$PSScriptRoot/sign.ps1" -File "$payload\$name" @sign
    }
    & "$PSScriptRoot/sign.ps1" -File "$out\Codevisor.exe" @sign
    $options += @("/DCERT=$CertificateThumbprint","/DTIMESTAMP=$TimestampUrl")
}
$archive = "$out\Codevisor-Windows-$Arch.tar.gz"
& "$env:SystemRoot\System32\tar.exe" -czf $archive -C $out payload
if ($LASTEXITCODE) { throw 'The archive for updates failed' }
if ($Trial) {
    $nonce = [guid]::NewGuid().ToString('N')
    $options += "/DTRIAL=$nonce"
    [IO.File]::WriteAllText("$out\trial", $nonce)
}
makensis /V2 @options "$PSScriptRoot/desktop.nsi"
if ($LASTEXITCODE) { throw 'Packaging failed' }
if ($CertificateThumbprint) {
    & "$PSScriptRoot/sign.ps1" -File "$out\CodevisorSetup.exe" @sign
}
