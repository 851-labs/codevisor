import { spawn } from "node:child_process"
import { once } from "node:events"
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { serveDevEphemeralArtifacts } from "../../packages/devtools/src/dev-ephemeral.ts"

const testInstall = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
$original = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
if ($null -ne $original) { $kind = $key.GetValueKind('Path') }
try {
    $url = "$env:CODEVISOR_SERVER_ARCHIVE_BASE/install.ps1"
    $log = Join-Path $env:CODEVISOR_INSTALL_DIR 'setup.log'
    & { Invoke-RestMethod $url | Invoke-Expression } *> $log
    Get-Content -LiteralPath $log
    $bin = Split-Path -Parent (Get-Command codevisor.cmd).Source
    $root = Split-Path -Parent $bin
    if ((Split-Path -Parent $root) -ne $env:CODEVISOR_INSTALL_DIR) { throw 'Wrong install directory' }
    foreach ($name in 'codevisor', 'codevisor-server', 'codevisor-terminal-proxy') {
        if ((Get-Command $name).Source -ne "$bin\$name.cmd") { throw "Missing $name on PATH" }
    }
    codevisor --help
    if ($LASTEXITCODE -ne 0) { throw 'The installed CLI did not run.' }
    Invoke-RestMethod $url | Invoke-Expression
    $paths = $key.GetValue('Path') -split ';'
    if (@($paths -eq $bin).Count -ne 1) { throw 'Expected the user PATH to include Codevisor once' }
    $checksum = Join-Path $env:CODEVISOR_INSTALL_DIR 'codevisor-server-windows-x64.tar.gz.sha256'
    [IO.File]::WriteAllText($checksum, '0' * 64)
    try {
        Invoke-RestMethod $url | Invoke-Expression
        throw 'Accepted a corrupt archive'
    } catch {
        if ($_.Exception.Message -notmatch 'failed checksum verification') { throw }
    }
    if (($paths -join ';') -ne $key.GetValue('Path') -or (Get-Command codevisor).Source -ne "$bin\codevisor.cmd") {
        throw 'A failed install replaced the working CLI'
    }
    Set-Location -LiteralPath $root
    $env:Path = "$root\runtime\node;$root\runtime\bun;$root\runtime\git\cmd;$env:Path"
    bun run test:windows
    if ($LASTEXITCODE -ne 0) { throw 'Windows smoke test failed.' }
} finally {
    if ($null -eq $original) { $key.DeleteValue('Path', $false) }
    else { $key.SetValue('Path', $original, $kind) }
    $key.Dispose()
}
`

const verify = async (url, directory) => {
  const child = spawn(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", testInstall],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        CODEVISOR_INSTALL_DIR: directory,
        CODEVISOR_INVITE: "",
        CODEVISOR_NO_SETUP: "1",
        CODEVISOR_SERVER_ARCHIVE_BASE: url
      }
    }
  )
  const [status] = await once(child, "exit")
  if (status !== 0) throw new Error("Windows installation test failed")
}

if (process.platform !== "win32") throw new Error("Run this check on Windows")
const repoRoot = process.cwd()
const directory = await mkdtemp(join(tmpdir(), "Codevisor install "))
try {
  const name = "codevisor-server-windows-x64.tar.gz"
  for (const file of [name, name + ".sha256"]) {
    await copyFile(join(repoRoot, "tmp", file), join(directory, file))
  }
  const { server, url } = await serveDevEphemeralArtifacts({
    repoRoot,
    archiveRoot: directory,
    host: "127.0.0.1"
  })
  try {
    await verify(url, directory)
  } finally {
    server.close()
  }
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5 })
}
