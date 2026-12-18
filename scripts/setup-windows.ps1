$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = Join-Path $root 'runtime\node\node.exe'
& $node (Join-Path $PSScriptRoot 'windows-links.mjs') restore
if ($LASTEXITCODE -ne 0) { throw 'Unable to link the bundled Windows server packages.' }
