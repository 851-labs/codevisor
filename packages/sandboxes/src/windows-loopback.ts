import { Buffer } from "node:buffer"

import type { ExecRequest } from "./provider.js"
import { SANDBOX_SERVER_PORT } from "./windows-bootstrap.js"

export const windowsLoopback = (method: string, path: string, binary: boolean): ExecRequest => {
  const url = "http://127.0.0.1:" + SANDBOX_SERVER_PORT + path
  const target = Buffer.from(JSON.stringify({ method, url })).toString("base64")
  const type = binary ? "application/gzip" : "application/json"
  const decode = binary ? "[Convert]::FromBase64String" : "[Text.Encoding]::UTF8.GetBytes"
  return {
    shell: "powershell",
    script: String.raw`
Add-Type -AssemblyName System.Net.Http
$target = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${target}')) | ConvertFrom-Json
$handler = [Net.Http.HttpClientHandler]::new()
$handler.UseProxy = $false
$handler.AllowAutoRedirect = $false
$client = [Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromMinutes(5)
$http = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($target.method), $target.url)
try {
    if ($target.method -ne 'GET') {
        $body = ${decode}([Console]::In.ReadToEnd())
        $http.Content = [Net.Http.ByteArrayContent]::new($body)
        $http.Content.Headers.ContentType = [Net.Http.Headers.MediaTypeHeaderValue]::new('${type}')
    }
    $response = $client.SendAsync($http).GetAwaiter().GetResult()
    $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if (!$response.IsSuccessStatusCode) {
        $message = "HTTP " + [int]$response.StatusCode
        try {
            $problem = (ConvertFrom-Json -InputObject $text).error
            if ($problem -is [string]) { $message += " " + $problem }
            elseif ($problem.message) { $message += " " + $problem.message }
        } catch {}
        throw $message
    }
    [Console]::Out.Write($text)
} finally {
    $http.Dispose()
    $client.Dispose()
}
`
  }
}
