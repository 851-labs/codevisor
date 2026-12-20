import { Buffer } from "node:buffer"

import type { ExecRequest } from "./provider.js"
import { windowsRoot } from "./windows-archive.js"
import { powerShellValue } from "./windows-exec.js"

type Environment = Readonly<Record<string, string>>

export const SANDBOX_SERVER_PORT = 49361

const startInDesktop = (environment: Environment): string => String.raw`
$ErrorActionPreference = 'Stop'
${windowsRoot}
$settings = ConvertFrom-Json -InputObject ${powerShellValue(JSON.stringify(environment))}
foreach ($entry in $settings.psobject.Properties) {
    [Environment]::SetEnvironmentVariable($entry.Name, $entry.Value, 'Process')
}
$env:CODEVISOR_WINDOWS_DESKTOP = '1'
& (Join-Path $root 'bin\codevisor.cmd') start --port ${SANDBOX_SERVER_PORT}
if ($LASTEXITCODE -ne 0) { throw 'The Windows server did not start.' }
`

const runAsSignedInUser = (script: string) => String.raw`
$deadline = [DateTime]::UtcNow.AddSeconds(90)
do {
    $user = (Get-CimInstance Win32_ComputerSystem).UserName
    if ($user) { break }
    Start-Sleep -Seconds 1
} until ([DateTime]::UtcNow -ge $deadline)
if (!$user) { throw 'Windows has no signed-in desktop. Use a Windows image with automatic sign-in.' }
$taskName = 'Codevisor-' + [guid]::NewGuid().ToString()
$arguments = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}'
$action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $arguments
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal | Out-Null
try {
    Start-ScheduledTask -TaskName $taskName
    $deadline = [DateTime]::UtcNow.AddMinutes(6)
    $finished = $false
    do {
        Start-Sleep -Seconds 1
        $info = Get-ScheduledTaskInfo -TaskName $taskName
        if ($info.LastRunTime.Year -gt 2000 -and (Get-ScheduledTask -TaskName $taskName).State -eq 'Ready') {
            if ($info.LastTaskResult -ne 0) {
                throw "Starting Codevisor in the Windows desktop failed (exit $($info.LastTaskResult)). Check codevisor logs as $user."
            }
            $finished = $true
            break
        }
    } until ([DateTime]::UtcNow -ge $deadline)
    if (!$finished -and !(Test-CodevisorServer)) { throw 'Timed out starting Codevisor in the Windows desktop.' }
} finally {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
}
`

export const startWindowsServer = (environment: Environment = {}): ExecRequest => {
  const start = startInDesktop(environment)
  return {
    shell: "powershell",
    script: String.raw`
function Test-CodevisorServer {
    try {
        $network = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
        if ($network.GetActiveTcpListeners().Port -notcontains ${SANDBOX_SERVER_PORT}) { return $false }
    } catch {}
    try {
        $health = Invoke-RestMethod -Uri 'http://127.0.0.1:${SANDBOX_SERVER_PORT}/v1/health' -TimeoutSec 5
        return $health.ok -and (Get-Process -Id $health.processId).SessionId -ne 0
    } catch { return $false }
}
if (!(Test-CodevisorServer)) {
    if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) {
${runAsSignedInUser(start)}
    } else {
${start}
    }
    if (!(Test-CodevisorServer)) { throw 'The Windows server did not become ready in the signed-in desktop.' }
}
`
  }
}

export const joinWindowsServer = (
  name: string,
  environment: Environment | undefined,
  marker: string
): ExecRequest => {
  const start = startWindowsServer(environment)
  return {
    ...start,
    script: String.raw`
$invite = [Console]::In.ReadToEnd().Trim()
Write-Output '${marker}'
${start.script}
$body = @{
    inviteCode = $invite
    managedBy = 'external'
    machineName = ${powerShellValue(name)}
} | ConvertTo-Json -Compress
$uri = 'http://127.0.0.1:${SANDBOX_SERVER_PORT}/v1/cloud/connect'
$joined = Invoke-RestMethod -Uri $uri -Method POST -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 60
if (!$joined.deviceId) { throw 'The Windows server could not redeem the invite.' }
`
  }
}
