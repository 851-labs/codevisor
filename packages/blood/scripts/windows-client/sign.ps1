# Use the user's certificate store. No key material belongs in the build folder or command line.
param(
    [Parameter(Mandatory)][string]$File,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9A-Fa-f]{40}\z')][string]$CertificateThumbprint,
    [Parameter(Mandatory)][ValidatePattern('\Ahttps?://[A-Za-z0-9.-]+(?::[0-9]+)?(?:/[A-Za-z0-9._/-]*)?\z')][string]$TimestampUrl
)
$ErrorActionPreference = 'Stop'
$path = (Resolve-Path -LiteralPath $File).Path
$tool = (Get-Command signtool.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
& $tool sign /s My /sha1 $CertificateThumbprint /fd SHA256 /tr $TimestampUrl /td SHA256 $path
if ($LASTEXITCODE) { throw "Signing or timestamping failed for $path" }
& $tool verify /pa /all $path
if ($LASTEXITCODE) { throw "Signature verification failed for $path" }
