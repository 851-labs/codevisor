import { Buffer } from "node:buffer"

import type { ExecRequest } from "./provider.js"
import type { SandboxBatchRequest } from "./remote.js"
import { SANDBOX_SERVER_PORT } from "./windows-bootstrap.js"
import { powerShellValue } from "./windows-exec.js"

export const windowsLoopback = (
  method: string,
  path: string,
  binary: boolean,
  port = SANDBOX_SERVER_PORT
): ExecRequest => {
  const { args, attempts } = curlCommand(method, path, binary, port)
  const decode = binary ? "[Convert]::FromBase64String" : "[Text.Encoding]::UTF8.GetBytes"
  return {
    shell: "powershell",
    script: String.raw`
${invokeRequest}
$body = ${decode}([Console]::In.ReadToEnd())
$arguments = ${powerShellValue(args)}
[Console]::Out.Write((Invoke-CodevisorRequest $arguments $body ${attempts}))
`
  }
}

export const windowsBatch = (
  requests: ReadonlyArray<SandboxBatchRequest>,
  port = SANDBOX_SERVER_PORT
): ExecRequest => ({
  shell: "powershell",
  stdin: JSON.stringify(
    requests.map(({ method, path, body, bytes, optional }) => ({
      ...curlCommand(method, path, bytes !== undefined, port),
      label: method + " " + path,
      binary: bytes !== undefined,
      body:
        bytes === undefined ? JSON.stringify(body ?? {}) : Buffer.from(bytes).toString("base64"),
      optional
    }))
  ),
  script: String.raw`
${invokeRequest}
$requests = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$failedSteps = @()
foreach ($item in $requests) {
    $reply = ''
    if ($item.binary) { $body = [Convert]::FromBase64String($item.body) }
    else { $body = [Text.Encoding]::UTF8.GetBytes($item.body) }
    try {
        $reply = Invoke-CodevisorRequest $item.args $body $item.attempts
    } catch {
        $message = "$($item.label) failed on the sandbox: $($_.Exception.Message)"
        if (!$item.optional) { throw $message }
        $failedSteps += $message
    }
}
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject @{ failedSteps = $failedSteps; reply = $reply }))
`
})

const curlCommand = (method: string, path: string, binary: boolean, port: number) => {
  if (!/^[A-Z]+$/.test(method) || !path.startsWith("/") || /[\s"\\\0]/.test(path))
    throw new Error("Invalid Windows sandbox request")
  const url = "http://127.0.0.1:" + port + path
  const type = binary ? "application/gzip" : "application/json"

  const retrySync = method === "PUT" && !binary && path.startsWith("/v1/sync/")
  const args = [
    "-q --silent --show-error --globoff --noproxy * --max-time 285",
    "--request " + method,
    ...(method === "GET" ? [] : ['--header "Content-Type: ' + type + '" --data-binary @-']),
    '--write-out "%{http_code}" --url "' + url + '"'
  ]
  return { args: args.join(" "), attempts: retrySync ? 3 : 1 }
}

const invokeRequest = String.raw`
function Invoke-CodevisorRequest([string]$arguments, [byte[]]$body, [int]$attempts) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $env:SystemRoot 'System32\curl.exe'
    $start.Arguments = $arguments
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    [Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
    for ($attempt = 1; $attempt -le $attempts; $attempt++) {
        $curl = [Diagnostics.Process]::Start($start)
        try {
            $stdout = $curl.StandardOutput.ReadToEndAsync()
            $stderr = $curl.StandardError.ReadToEndAsync()
            try {
                $curl.StandardInput.BaseStream.Write($body, 0, $body.Length)
            } catch [IO.IOException] {
                if (!$curl.WaitForExit(1000) -or $curl.ExitCode -eq 0) { throw }
            } finally {
                $curl.StandardInput.Close()
            }
            $curl.WaitForExit()
            if ($curl.ExitCode -eq 0) {
                $reply = $stdout.Result
                $status = [int]$reply.Substring($reply.Length - 3)
                $text = $reply.Substring(0, $reply.Length - 3)
                if ($status -lt 200 -or $status -ge 300) {
                    $message = "HTTP $status"
                    try {
                        $problem = (ConvertFrom-Json -InputObject $text).error
                        if ($problem -is [string]) { $message += " " + $problem }
                        elseif ($problem.message) { $message += " " + $problem.message }
                    } catch {}
                    throw $message
                }
                return $text
            }
            if ($attempt -eq $attempts -or $curl.ExitCode -notin 7,52,55,56) {
                throw "Could not reach the Codevisor server inside the Windows sandbox. $($stderr.Result.Trim())"
            }
        } finally {
            $curl.Dispose()
        }
        Start-Sleep -Seconds $attempt
    }
}
`
