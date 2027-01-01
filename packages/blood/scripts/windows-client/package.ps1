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
foreach ($name in 'bin','libexec','terminal') {
    Copy-Item -LiteralPath "$source\$name" -Destination $payload -Recurse
}
foreach ($file in 'Codevisor.exe','Codevisor.names','report-build.json','screen_channel.dll','LICENSE','THIRD_PARTY_NOTICES.md') {
    Copy-Item -LiteralPath "$Client\$file" -Destination "$payload\bin\$file" -Force
}
if (Test-Path -LiteralPath "$payload\bin\codevisor-update.exe") {
    throw 'Stage the app guard in libexec\codevisor-update.exe, not bin'
}
foreach ($name in 'bin\Codevisor.exe','bin\screen_channel.dll','bin\codevisor-server.exe','libexec\codevisor-update.exe',
                   'libexec\codevisor-runner.exe','bin\codevisor-sandbox.exe','bin\codevisor-browser-host.exe',
                   'bin\codevisor-desktop.exe','bin\codevisor-processes.exe','bin\vcruntime140.dll','libexec\vcruntime140.dll') {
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
$manifest = [ordered]@{ version = $Version; buildNumber = $Build } | ConvertTo-Json -Compress
[IO.File]::WriteAllText("$payload\BUILD.json",$manifest)
rc.exe /nologo "/fo$out/app.res" "$PSScriptRoot/../../../../apps/client/installed/windows/app.rc"
if ($LASTEXITCODE) { throw 'The icon failed to compile' }
function Build-Launcher([string]$Name, [string]$Folder, [string[]]$Defines) {
    $object = "$out/$Name.obj"
    clang --driver-mode=cl "--target=$target-pc-windows-msvc" /nologo /std:c++20 /EHsc /MT /O2 @Defines /c "$PSScriptRoot/desktop.cpp" "/Fo$object"
    if ($LASTEXITCODE) { throw "$Name compilation failed" }
    lld-link $object "$out/app.res" "/out:$Folder/Codevisor.exe" /Brepro /subsystem:windows /manifest:embed shell32.lib user32.lib ole32.lib uuid.lib propsys.lib windowsapp.lib advapi32.lib
    if ($LASTEXITCODE) { throw "$Name link failed" }
}
Build-Launcher 'selector' $out @("/DINSTALLED_BUILD=$Build")
Build-Launcher 'desktop' $payload @()
Copy-Item -LiteralPath "$payload\bin\vcruntime140.dll" -Destination $payload
$options = @("/DOUT=$out","/DBUILD=$Build","/DVERSION=$Version","/DARCH=$Arch")
if ($CertificateThumbprint) {
    $sign = @{ CertificateThumbprint = $CertificateThumbprint; TimestampUrl = $TimestampUrl }
    foreach ($name in 'bin\Codevisor.exe','bin\screen_channel.dll','bin\codevisor-server.exe',
                      'bin\codevisor-sandbox.exe','bin\codevisor-browser-host.exe','bin\codevisor-desktop.exe',
                      'bin\codevisor-processes.exe','libexec\codevisor-runner.exe','libexec\codevisor-update.exe','Codevisor.exe') {
        & "$PSScriptRoot/sign.ps1" -File "$payload\$name" @sign
    }
    & "$PSScriptRoot/sign.ps1" -File "$out\Codevisor.exe" @sign
    $options += @("/DCERT=$CertificateThumbprint","/DTIMESTAMP=$TimestampUrl")
}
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
