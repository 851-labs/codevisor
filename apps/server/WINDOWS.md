# Windows server

The server runs on x64 Windows. It uses Windows PowerShell, ConPTY and the 64-bit .NET Framework 4 compiler. Interactive desktop access also needs Windows Forms and UI Automation. The standalone package includes the server, bundled plugins and CLI. You can connect from an existing Codevisor client.

## Run an archive on Windows

Extract `codevisor-server-windows-x64.tar.gz` into an empty local folder. Run these commands from that folder in Windows PowerShell.

```powershell
.\scripts\setup-windows.ps1
.\bin\codevisor-server.cmd serve
```

The archive includes portable Node, Bun and MinGit, bundled JavaScript modules, native dependencies, SQLite, FFmpeg and the compiled Windows helpers. Setup uses the bundled Node executable to create local directory junctions for workspace packages. It works offline. Run setup again if you extract a fresh copy in a different directory. The launchers set PATH for their own processes.

Keep server data separate from the install folder. Start only one server per data directory. The default data directory is `$HOME\.codevisor\data`. Use `CODEVISOR_DATA_DIR`, `CODEVISOR_LOGS_DIR`, `CODEVISOR_WORKTREES_ROOT` and `--port` to isolate another instance.

The server listens on loopback by default. In another PowerShell window check `Invoke-RestMethod http://127.0.0.1:49361/v1/health`, using the port printed on startup. To manage a background server instead, use `.\bin\codevisor.cmd start`, `status`, `logs`, `restart` and `stop`. The background server listens on all interfaces with token authentication.

Windows defaults to token authentication. Direct localhost clients are trusted. For remote access, use a private connection and keep token authentication enabled. A reverse proxy that connects to loopback must always set a forwarding header such as `X-Forwarded-For`. Without one, the request looks local. Treat the connection token printed by `.\bin\codevisor.cmd token` as a secret. The server can run commands as the account that started it.

## Update a published build

Run `.\bin\codevisor.cmd update` with the same data directory and port as the running server. The server verifies the archive checksum, prepares the new runtime under `server-updates` in the data directory and restarts with its existing configuration. The original launchers pick up the selected build on later starts. Keep the installation and data directories private to the user who runs the server.

Use the launchers in `bin` for an installation. The checkout scripts run the version from that checkout. An archive built without version metadata needs a fresh install to upgrade.

## Enable the desktop

For screen sharing, recording and Computer Use, run the server in an unlocked interactive desktop and opt in for that session.

```powershell
$env:CODEVISOR_WINDOWS_DESKTOP = '1'
.\bin\codevisor-server.cmd serve
```

This makes the signed-in desktop visible and controllable through Codevisor. Use a dedicated test account or VM. Windows services in session zero have no interactive desktop. App observations use Windows UI Automation. Protected windows and elevated applications can restrict input and capture. Windows reports its screens as one virtual desktop to the viewer. Recordings can target a single window or a single display.

The Mac viewer negotiates continuous updates with the Windows server. On a
single, unrotated display, the helper tries Desktop Duplication for a viewer
that draws its own pointer. Other display layouts and drivers use GDI capture.
The helper compares changed regions, reuses matching pixels during scrolling,
and limits queued frames based on viewer acknowledgements. Solid colors and
regions with up to 256 colors use lossless Tight encoding. Other regions use
JPEG. Viewers without continuous updates can request individual frames.

When Windows has a default playback device, the viewer can turn on system sound. All sounds playing on that device are included. Capture starts with the first listening viewer and stops when the last listener mutes or disconnects. This uses playback audio only and leaves the microphone alone.

Some Windows sandbox images have no audio hardware. Screen sharing still works, and the viewer hides the sound option. To enable sound, include a physical or virtual playback device in your image, start the Windows Audio and Windows Audio Endpoint Builder services, and select the default output in Sound settings. Reconnect the viewer after changing devices. Codevisor does not install audio drivers.

The Mac client can show a read-only preview of the window an agent is using. A preview has no clipboard, input or audio access and ends when the agent finishes its turn, switches windows or goes idle for 30 seconds. A window that cannot be captured has no preview.

The browser extension uses a native host registered for the current Windows account. Install the Codevisor extension in the browser to use that account's tabs. Managed Browser Use launches a separate profile and also works in a headless session. It can use installed Chromium browsers or download Chromium on first use.

## Check a disposable Windows machine

In an extracted installation with the portable tools, run the following in PowerShell. Skip the PATH line when using tools already installed on the machine.

```powershell
$env:Path = "$PWD\runtime\node;$PWD\runtime\bun;$PWD\runtime\git\cmd;$env:Path"
bun run test:windows
```

The smoke test starts a temporary local server and checks native networking, forwarded requests, files, Git, locked worktrees, process cleanup, terminals, machine statistics, ZIP skill imports and managed Browser Use. Run `bun run test:windows --desktop` from a signed-in session on a disposable desktop to also exercise Computer Use, recording and screen sharing with two viewers. This test opens a window, captures the desktop, switches between continuous and requested updates, checks playback audio when available and replaces the clipboard.

## Build from a checkout

Install development dependencies with `bun install --frozen-lockfile`. The Rust network addon needs rustup with the pinned Rust toolchain. On Windows use the Visual Studio C++ build tools with the Windows SDK. Turbo also needs the x64 Visual C++ runtime. On macOS or Linux install cargo-xwin and LLVM with lld-link on PATH, and add the Rust target `x86_64-pc-windows-msvc`.

On Windows x64 with network access, run `bun run build:windows` to create `tmp/codevisor-server-windows-x64.tar.gz` and its `.sha256` file. Transfer them to the Windows host, compare `Get-FileHash .\codevisor-server-windows-x64.tar.gz` to the published SHA-256 and follow the setup steps above. Keep production data outside the extracted folder.

On a Windows checkout, `bun run dev:windows` builds and starts a development server with data and logs under `tmp`. The desktop option works here as well. Development instances leave the installed browser's native messaging registration alone. After the first successful start you can also run `bun run test:windows` from the checkout.

## Run in a managed sandbox

Choose Windows in a Daytona or InstaBox sandbox profile. Codevisor installs the verified x64 archive under `C:\ProgramData\CodevisorSandbox` and starts the server on the signed-in desktop with desktop control enabled. A custom snapshot must have a signed-in interactive user and allow the provider to run PowerShell and create a temporary scheduled task. Start with a clean snapshot. Keep personal accounts and unrelated documents off that desktop.

When a chat selects a harness, the cloud prepares that harness first. The default
Codex installer uses OpenAI's Windows installer. You can still choose npm when
installing Codex manually.

For development builds, see the [cloud sandbox settings](../cloud/README.md#sandboxes).
