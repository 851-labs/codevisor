& {
    $ErrorActionPreference = 'Stop'
    if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or
        ![Environment]::Is64BitProcess -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw 'Run the Codevisor installer in 64-bit PowerShell on x64 Windows.'
    }

    $invite = $env:CODEVISOR_INVITE
    $env:CODEVISOR_INVITE = $null
    $curl = "$env:SystemRoot\System32\curl.exe"
    $tar = "$env:SystemRoot\System32\tar.exe"
    $powershell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $archiveName = 'codevisor-server-windows-x64.tar.gz'
    $origin = 'https://updates.codevisor.dev'

    function Get-ReleaseFile($Url, $OutputFile) {
        $uri = [Uri]$Url
        $protocols = '=https'
        if ($uri.Scheme -eq 'http' -and $uri.IsLoopback) { $protocols = '=http' }
        $options = @('-q', '--fail', '--silent', '--show-error', '--location', '--retry', '3',
                     '--proto', $protocols, '--header', 'Cache-Control: no-cache')
        if ($OutputFile) { $options += @('--output', $OutputFile) }
        & $curl @options -- $Url
        if ($LASTEXITCODE -ne 0) { throw "Unable to download $($uri.AbsolutePath)." }
    }

    function Get-ArchiveUrl {
        if ($env:CODEVISOR_SERVER_ARCHIVE_BASE) {
            return $env:CODEVISOR_SERVER_ARCHIVE_BASE.TrimEnd('/') + '/' + $archiveName
        }
        if ($env:CODEVISOR_VERSION) {
            if ($env:CODEVISOR_VERSION -notmatch '^v?(\d+\.\d+\.\d+(?:-alpha\.[1-9]\d*)?)$') {
                throw 'Set CODEVISOR_VERSION to a published stable or alpha version.'
            }
            return "$origin/updates/v$($Matches[1])/$archiveName"
        }
        $manifest = (Get-ReleaseFile "$origin/server/stable.json" | Out-String) | ConvertFrom-Json
        $target = $manifest.targets.'windows-x64'
        if (!$target) { throw 'The stable release does not include a Windows x64 server yet.' }
        $version = $manifest.version
        $url = "$origin/updates/v$version/$archiveName"
        if ($version -notmatch '^\d+\.\d+\.\d+$' -or
            $target.archiveURL -cne $url -or $target.checksumURL -cne "$url.sha256") {
            throw 'Invalid Windows server release information.'
        }
        return $url
    }

    function Test-Installation($Directory) {
        foreach ($file in 'bin\codevisor.cmd', 'bin\codevisor-server.cmd', 'bin\codevisor-terminal-proxy.cmd',
                 'apps\server\dist\windows-launcher.js', 'runtime\node\node.exe', 'runtime\bun\bun.exe', 'runtime\git\cmd\git.exe') {
            if (!(Test-Path -LiteralPath (Join-Path $Directory $file) -PathType Leaf)) { return $false }
        }
        return $true
    }

    function Install-Release($Url, $Hash, $Directory) {
        $marker = Join-Path $Directory 'installed.sha256'
        if (Test-Path -LiteralPath $Directory) {
            if ((Test-Path -LiteralPath $marker -PathType Leaf) -and
                [IO.File]::ReadAllText($marker) -eq $Hash -and (Test-Installation $Directory)) { return }
            throw "An incomplete installation exists at $Directory. Move it aside and run the installer again."
        }
        $archive = [IO.Path]::GetTempFileName()
        try {
            Write-Host 'Downloading Codevisor Server for Windows x64'
            Get-ReleaseFile $Url $archive
            if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $Hash) {
                throw 'The Windows server archive failed checksum verification.'
            }
            New-Item -ItemType Directory -Path $Directory | Out-Null
            try {
                & $tar -xzf $archive -C $Directory
                if ($LASTEXITCODE -ne 0) { throw 'Unable to extract the Windows server.' }
                $setup = Join-Path $Directory 'scripts\setup-windows.ps1'
                $options = @('-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $setup + '"'))
                $process = Start-Process -FilePath $powershell -ArgumentList $options -NoNewWindow -Wait -PassThru
                if ($process.ExitCode -ne 0 -or !(Test-Installation $Directory)) {
                    throw 'Windows server setup failed.'
                }
                [IO.File]::WriteAllText($marker, $Hash)
            } catch {
                $failure = $_
                try {
                    [IO.Directory]::Delete("\\?\$Directory", $true)
                } catch {
                    Write-Warning "Could not remove the incomplete installation in $Directory."
                }
                throw $failure
            }
        } finally {
            [IO.File]::Delete($archive)
        }
    }

    function Get-UpdatedPath($Current) {
        $pattern = '^' + [Regex]::Escape($root) + '\\[a-f0-9]{16}\\bin\\?$'
        $other = @($Current -split ';' | Where-Object {
            $_ -and [Environment]::ExpandEnvironmentVariables($_) -notmatch $pattern
        })
        return (@($bin) + $other) -join ';'
    }

    function Add-CommandsToPath {
        $env:Path = Get-UpdatedPath $env:Path
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
            $previous = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
            $updated = Get-UpdatedPath $previous
            if ($updated -eq $previous) { return }
            $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
            if ($previous) { $kind = $key.GetValueKind('Path') }
            $key.SetValue('Path', $updated, $kind)
        } finally {
            $key.Dispose()
        }
        if (!('Codevisor.EnvironmentChange' -as [type])) {
            Add-Type -Namespace Codevisor -Name EnvironmentChange -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet=System.Runtime.InteropServices.CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, UIntPtr wParam, string lParam,
    uint flags, uint timeout, out UIntPtr result);
'@
        }
        $result = [UIntPtr]::Zero
        [void][Codevisor.EnvironmentChange]::SendMessageTimeout(
            [IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
    }

    function Connect-Machine {
        $cli = Join-Path $bin 'codevisor.cmd'
        if ($invite) {
            & $cli start
            if ($LASTEXITCODE -ne 0) { throw 'Unable to start Codevisor Server.' }
            $login = @('auth', 'login', '--invite', '-')
            if ($env:CODEVISOR_MACHINE_NAME) { $login += @('--name', $env:CODEVISOR_MACHINE_NAME) }
            $savedPath = $env:Path
            try {
                $env:Path = "$directory\runtime\node;$directory\runtime\bun;$directory\runtime\git\cmd;$savedPath"
                $invite | & "$directory\runtime\node\node.exe" "$directory\apps\server\dist\windows-launcher.js" cli @login
                if ($LASTEXITCODE -ne 0) { throw 'Unable to join this machine to your account.' }
            } finally {
                $env:Path = $savedPath
            }
            return
        }
        if ($env:CODEVISOR_NO_SETUP -ne '1' -and ![Console]::IsInputRedirected -and ![Console]::IsOutputRedirected) {
            & $cli setup
            if ($LASTEXITCODE -eq 0) { return }
        }
        Write-Host 'Run codevisor setup in PowerShell to connect this machine to your account.'
    }

    $root = Join-Path $HOME '.codevisor\server'
    if ($env:CODEVISOR_INSTALL_DIR) { $root = $env:CODEVISOR_INSTALL_DIR }
    $root = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($root).TrimEnd('\')
    if ($root -notmatch '^[A-Za-z]:\\' -or $root -match '[;%]') {
        throw 'Choose a local CODEVISOR_INSTALL_DIR without semicolons or percent signs.'
    }
    $url = Get-ArchiveUrl
    $checksum = (Get-ReleaseFile "$url.sha256" | Out-String).Trim()
    if ($checksum -notmatch '^([a-f0-9]{64})(?:\s+\*?codevisor-server-windows-x64\.tar\.gz)?$') {
        throw 'The Windows server archive has an invalid checksum.'
    }
    $hash = $Matches[1].ToLowerInvariant()
    $directory = Join-Path $root $hash.Substring(0, 16)
    $bin = Join-Path $directory 'bin'
    Install-Release $url $hash $directory
    Add-CommandsToPath
    Write-Host "Installed Codevisor Server in $directory"
    Connect-Machine
}
