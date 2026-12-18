import type { ExecRequest } from "./provider.js"
import { SANDBOX_SERVER_PORT } from "./windows-bootstrap.js"
import { powerShellValue } from "./windows-exec.js"

export const windowsLoopback = (
  method: string,
  path: string,
  binary: boolean,
  port = SANDBOX_SERVER_PORT
): ExecRequest => {
  if (!/^[A-Z]+$/.test(method) || !path.startsWith("/") || /[\s"\\\0]/.test(path))
    throw new Error("Invalid Windows sandbox request")
  const url = "http://127.0.0.1:" + port + path
  const type = binary ? "application/gzip" : "application/json"
  const decode = binary ? "[Convert]::FromBase64String" : "[Text.Encoding]::UTF8.GetBytes"
  const retrySync = method === "PUT" && !binary && path.startsWith("/v1/sync/")
  const args = [
    "-q --silent --show-error --globoff --noproxy * --max-time 285",
    "--request " + method,
    ...(method === "GET" ? [] : ['--header "Content-Type: ' + type + '" --data-binary @-']),
    '--write-out "%{http_code}" --url "' + url + '"'
  ]
  return {
    shell: "powershell",
    script: String.raw`
$start = [Diagnostics.ProcessStartInfo]::new()
$start.FileName = Join-Path $env:SystemRoot 'System32\curl.exe'
$start.Arguments = ${powerShellValue(args.join(" "))}
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.StandardOutputEncoding = [Text.Encoding]::UTF8
$body = ${decode}([Console]::In.ReadToEnd())
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$attempts = ${retrySync ? 3 : 1}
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
            [Console]::Out.Write($text)
            break
        }
        if ($attempt -eq $attempts -or $curl.ExitCode -notin 7,52,55,56) {
            throw "Could not reach the Codevisor server inside the Windows sandbox. $($stderr.Result.Trim())"
        }
    } finally {
        $curl.Dispose()
    }
    Start-Sleep -Seconds $attempt
}
`
  }
}
