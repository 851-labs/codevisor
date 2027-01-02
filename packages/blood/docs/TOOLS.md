# Tools for looking and measuring

`./b help` lists every command. `packages/blood/tools` has what they run, each a package in Blood, which `scripts/tool.sh` builds when its code has changed. The compiler is the one that `scripts/blood.lock.json` pins for the client. Everything they make is in `build/`.

## Windows

[Ten minutes on Windows 11](WINDOWS.md) covers the checks that need a person at the desktop.

Use a Visual Studio 2022 x64 developer shell with the C++ tools, Clang, a Windows SDK, Git for Windows and Node. PowerShell runs `./b` through `b.cmd`. On Windows 11 on Arm, also install the ARM64 C++ libraries. The pinned compiler and development tools use x64 emulation. The client targets ARM64.

To cross-build on x64, use a fresh shell configured by `vcvarsamd64_arm64.bat` and run `./b build client.main --target aarch64-pc-windows-msvc -o build/client-arm64.exe`. Run the tests in the x64 shell.

The headless client uses a named pipe for drive. In scripts, `cmd+b` means the primary modifier on either platform. A Windows keyboard uses Ctrl+B. The client draws with the shared wgpu renderer on Direct3D 12. Set `UI_GPU=software` for the software driver. Running clients keep their own executable when the next build replaces it.

## Linux

`./b` needs Node, clang 19 or newer, lld and binutils, and building the client needs a few more. On Debian and Ubuntu these are all: `clang-19 lld-19 binutils bzip2 cmake make pkg-config`. The window also wants `bun install`, for its web pages. The Rust of `rust-toolchain.toml` builds the networking library that the client shares with our server (curl and OpenSSL, `apps/server-blood/native/net`), and a wgpu that takes less memory (`scripts/linux/wgpu.mjs`). Without Rust `./b check` and most tests work, but the client can't be linked. `./b client` then says so before it builds anything, with the command that installs Rust. Nothing else of the machine gets into a program. The first build makes the Linux that all builds are for, which takes a minute or two, and all worktrees share it (`scripts/linux/system.mjs`): the C library and the headers of Debian 11, with the Wayland of Debian 12. So a program starts on any distribution from the last five years. FreeType, HarfBuzz, Wuffs and the small libraries for X11 become part of it, which makes its letters and its pictures the same everywhere. `linux/sysroot.lock.json` and `linux/libraries.lock.json` pin them. To run, the client wants what every desktop has: Fontconfig, D-Bus, Wayland, X11, xkbcommon and a driver for Vulkan, such as `mesa-vulkan-drivers`. `film` also needs `ffmpeg`. `./b client` opens its window on Wayland, and on X11 where there is no Wayland or with `WAYLAND_DISPLAY` empty. Without a screen there are `drive`, `film`, `pictures`, `speed` and `--headless`, and a compositor without one shows the window as it really is: `WLR_BACKENDS=headless sway`, or `mutter --headless --virtual-monitor 1920x1200` for GNOME's. For X11 there is Xvfb, with a window manager such as `openbox`, `picom` for the shadow, or `mutter --x11`. Try a change of the host on all of them, because each tells a window other things.

Light or dark, the accent, the buttons of a window, larger text and the dialogs for files come from the desktop's portals over D-Bus. `dbus-run-session` gives you a bus of your own to try them: start `xdg-desktop-portal-gtk` and `xdg-desktop-portal` in it with `XDG_CURRENT_DESKTOP=GNOME`, change something with `gsettings set org.gnome.desktop.interface color-scheme prefer-dark`, and the window follows. `sh packages/blood/ui/linux/test.sh` checks all of that, the clipboard, drags, input methods and screen readers against a desktop that it plays itself.

Web pages come from a program of their own there. `sh packages/blood/webview/linux/test.sh` builds it and tries it without a window: pages, clicks, keys, questions, pop-ups, downloads, printing and the clipboard. In a container set `CODEVISOR_BROWSER_NO_SANDBOX=1`, since none allows Chromium its sandbox. Nothing else switches that off.

`node packages/blood/scripts/chat-tools.mjs CODE` calls the tools of `./b server --fake-agent` as one of its chats does, and `node packages/blood/scripts/browser/trial.mjs` lets a chat drive pages in the running client and says at each step what to look for.

PNG, JPEG, GIF, WebP, BMP and PPM are decoded by Wuffs (`ui/linux/raster.c`), whose code can't read or write outside of what it was given. Only for other kinds, such as HEIC, AVIF and SVG, the client asks GdkPixbuf. Its newest version has each kind in a package of its own, which not every system has.

Input methods come from the compositor on Wayland, and from IBus or Fcitx on X11: with `XMODIFIERS=@im=ibus`, or without it when one of them runs already. Run `ibus-daemon -rx` or `fcitx5` in the same `dbus-run-session` as the client to try one.

Screen readers ask over a bus of their own, which `at-spi-bus-launcher --launch-immediately` starts in the same `dbus-run-session` as the client. `orca --replace --debug-file=orca.log` then writes what it says to the lines with `SPEECH OUTPUT`, also on a machine without sound, and Accerciser shows the tree. `./b drive tree` prints what the app tells every host.

The renderer takes any GPU with Vulkan or OpenGL, and Mesa's software driver without one. `UI_GPU=software` asks for that one. `./b pictures` always does, and finds no font of the system but one for emoji that `linux/libraries.lock.json` pins, for the same pixels on every machine. It compares them with `apps/client/pictures/linux`. The pictures of the Mac, one folder higher, show how it is meant to look.

The first `./b client` build uses Cargo and CMake to build the native screen channel. Linux also needs pkg-config. Worktrees share the compiled library. The client loads it from beside the executable. Picture comparisons use synthetic screens and skip the native channel build.

`./b package` puts a release client and its matching channel library under `build/packages`. On Windows it produces a portable folder and ZIP. On macOS it produces an ad hoc signed app bundle and ZIP.

On a Mac `./b package --whole` makes the app as people will get it, with the server, the updater and the icon inside. `--server FOLDER` takes a server that is already built. It has the identity of the released Codevisor, so build and open it only on a Mac without Codevisor. `node scripts/release/blood-app/sign.mjs APP` signs it with our Developer ID certificate, `check.mjs APP VERSION BUILD` beside it names what is missing or signed wrongly, and `packages/blood/scripts/browser/try-app.sh APP` opens pages in its Chromium. `Build the Blood app` on GitHub does all of this every day, and for Linux and Windows too. It publishes nothing. Everybody can download what a run keeps, so only a run that somebody started by hand keeps the signed Mac app, for one day.

On Linux `./b package` makes three packages: a `.deb`, an `.rpm` and a package for Arch. Each asks its distribution for the libraries, so nobody installs one by hand. `apps/client/linux` has the entry for the desktop's menu. The command `codevisor-app` starts the client with the server of this computer. Only one copy of the installed app runs: a second start brings the first to the front. The libraries it may ask for are in `scripts/linux/libraries.mjs`: only those that a plain Debian, Fedora and Rocky Linux have. The command stops when a program needs any other.

The package brings the server too. `--server FOLDER` takes one that `scripts/release/build-server-runtime.sh` made, which saves minutes, and its version and build are then those of the package. Without it the server is built as well, which needs `bun install` and the built plugins. In `/usr/lib/codevisor`, `package` has the version of the package, laid out like a server's archive with the client in `bin`, and `codevisor-app` is a small starter (`apps/client/installed/linux/starter.c`). Each version runs from a folder of its own in `versions`, with hard links to the files of `package`, and `app` is a link to the newest one.

The first start of the app switches the server on for this person: as `codevisor-server.service` of their own systemd, which starts it at every login, or as a process where there is no systemd. It goes on when the window closes. A server that the person installed or started themselves is used instead, and the package never touches it. `systemctl --user mask codevisor-server` keeps ours off. The package also brings the command `codevisor` for a terminal. The same starter runs it, so it is of the version that the app has, and `codevisor start` starts the same server as the app. Somebody who has one of `install.sh` too gets that one, as its folder comes first in `PATH`. Removing the package ends the servers of everybody who used it and deletes the newer versions that the app took (`scripts/linux/removed.sh`). It leaves their data.

A newer package from apt or dnf never ends anybody's work (`scripts/linux/installed.sh`). Each server that runs is asked with `codevisor restart --when-paused`: its chats pause, and go on with the new version. It stays as it is when that would end something for good: a program in a terminal, a command in the background, a question that waits for an answer, a voice call, a clone, or an agent that can't go on later. Then it keeps all files of its version, and changes when the person opens the app the next time, or logs in again. Such an update has no guard as our own ones have, so there is no way back and no copy of the databases.

`scripts/linux/try-package.sh` installs a package on a fresh system, opens the window, compares the pictures and goes through the life of the server (`try-servers.sh`). CI does that on ten systems in containers, and once more on one with systemd.

`./b speed` counts memory as the share that `smaps_rollup` names. Many a container forbids to count instructions, and then it leaves them out.

## Checking

`./b check` type-checks `apps/client` and the tools, twice side by side: with the tests, and without them as the app is built. It takes a few seconds, and about 15 seconds of one core after a package was added or its `package.blood` changed. `./b check --all` looks at the engine and all other packages too. After a new package that takes five minutes of one core, so it is for changes in `packages/blood`.

`./b test PATH` runs the tests of a package, a folder or a file. `--live` runs those with `@tag("live")`, which use real files, processes, windows or clocks, and `--all` both. Live tests that were left out are counted at the end, and when none of the tests you named ran, the run fails. `--callers` adds the tests of what uses that code. Without a path it runs all tests. A test that passed runs again only when something that it can reach has changed.

The tests of a large package run in groups of up to 200, one group after another, because all tests of the engine at once take the compiler 19 GB, and a group 3 to 5. Tests of `client.window` and `client.flows` compile the whole client, which takes 9 GB. A group that takes more than 12 GB, or than 70% of the computer's memory, is stopped and split. The end of the output has the totals and how to run each failure again. On Windows the groups are smaller, and nothing stops one. Calling the compiler's own `blood test` has none of this, so don't do that for more than a few files.

Blood runs one test command at a time in a store, its memory of a worktree. So a second `./b test` takes another store while the first one runs, and a third one a third. A store takes about 100 MB for a small package and can grow to 2 GB for the engine, and the first run in it compiles more than the next ones. A fourth command waits. Name all paths in one command when you want them all: what they share is then checked once. Split them to see one result sooner. `--last` and `--failed` look in the store of the command that began last, and there at its last group. Calling the compiler's own `blood test` always waits.

A random test that fails prints `MISO_REPLAY=` and a token. Before `./b test` and the file of the test, that takes the same few steps again.

`./b style` checks what the compiler doesn't, in a second or two. `./b style --help` lists the rules. `./b style --server` says only what is about the server and its updater, and `node apps/server-blood/dev.mjs check` begins with it.

## The server's API

`./b api` writes `packages/blood/api/generated` from the schemas in `packages/api`: a type for each schema, and a function for each call. Run it after a change there. `bun run blood:api:check` fails when that was forgotten, also before a push.

## Many worktrees on one Mac

Each worktree has its own `build/`, and all share the compiler and its cache in `~/.codevisor-development/artifacts/blood`. So a second worktree doesn't compile again what the first one has. Everything that compiles asks the repository's queue for cores first (`scripts/heavy.mjs`), four at most, and for memory. A check and the tests of a few packages have cores of their own there, so they hardly wait. Several steps in a row wait once with `node scripts/heavy.mjs sh -c './b check && ./b style'`. The app itself doesn't wait. After each `./b test` the finished test programs go from the worktree's part of the cache: no other worktree can use them, and the next run hardly gains from them. Test results and compiled code stay.

On a Mac `./b client` and `./b drive start` build without optimization, which takes about two thirds of the time for a first build and half of it after an edit. The app is slower then. `BLOOD_FLAGS=--release ./b client` builds the fast one, to judge how smooth something is. `./b client --bench`, `speed`, `pictures`, `compare` and `package` always build that.

What a fresh worktree costs for work on the server, measured on a Mac with 14 cores while other agents were building. The time leaves out the wait in the queue. The cores' time says more than the minutes, which depend on what else runs:

| Step | Time | Time of the cores | Largest process |
| --- | --- | --- | --- |
| Create the worktree, with its packages | 52 s | | |
| `node apps/server-blood/dev.mjs check .`, the first time | 2 min 30 s | 57 s | 0.9 GB |
| The same with one line changed | 12 s | 4 s | 0.1 GB |
| `dev.mjs programs`, the first time: all four | 12 min 4 s | 6 min | 2.3 GB |
| The same with nothing changed | 6 s | 3 s | 0.2 GB |
| `dev.mjs programs codevisor-server` after one line | 55 s | 35 s | 2.3 GB |
| `dev.mjs test server.journal`, the first time | 55 s | 25 s | 2.2 GB |
| The same again | 13 s | 4 s | 0.5 GB |

The worktree takes 0.2 GB of the disk before the first build, and the built programs take another 0.2 GB. `du` says 2.3 GB, because it counts the packages and the large files of Git that all worktrees share. `bun run dev` with the Swift app takes 2.3 GB of memory and 3.4 GB of build output, so stop it when nobody looks at it. Once an hour the queue removes `tmp/build`, and what our tools built in `build/`, from worktrees where nothing has used them for four hours. Your own files in `build/` stay. The terminal and networking libraries of the server are built once for the whole Mac. The first build of them took 38 minutes, and no worktree after it waits for them.

So work on the server like this:

- Check after each change. It costs next to nothing, and finds most mistakes.
- Run the tests of the folder you changed, by its name.
- Build only the program you need: `dev.mjs programs codevisor-server`. All four are for a change that reaches all of them.
- Keep one worktree for a task until it is done. Nearly all of the cost is in its first check and its first build.

## Without a window

The app has its normal state, but no window, no Dock icon and no menu bar, and needs no permission. Nothing on the screen changes, and any number can run beside each other.

```sh
./b drive start --samples --light    # builds, starts, waits until it rests, prints its name: client-1
./b drive tree                       # what a screen reader finds
./b drive do 'press New Chat' 'key cmd+b'
./b drive shot window.png
./b drive film toggle.mp4 'key cmd+b' 'key cmd+b'
./b drive stop
```

`start` takes the options of the app, `--size WxH` and `--name NAME`. The other commands mean the only app of this checkout, or the one after `--name`. `list` shows all, and `logs` prints what an app wrote. `stop --all` ends those that were started from this checkout. An app that nobody asks for anything ends after 30 minutes.

The tree has a line for each control: its number, role, name, value, states, and its place and size in points. `press #11` or `press src` clicks its middle. A number stays with its control while that is there.

```
window front 1280x820
#7 group "Sidebar" 0,0 270x820
  #10 list "Workspaces" 0,52 270x768
```

`do` takes the actions of scripts without a time: the start of `dev_tools/script.blood` lists them. It answers once everything rests, and stops at the first line that fails. If something never stops moving, it says so after 3 seconds. Menus, alerts and file dialogs don't open: the tree shows what they would, and `do 'pick 2'` takes an item by its number, `do 'pick 1 ticked'` with the box of the alert ticked. `do 'drop 1100 300 /a/photo.png | /a/folder'` lets go of files of another app over that point, and `carry` only holds them there.

On Windows, `ctrl`, `alt` and `win` mean the physical keys, including with `hold` and `with`. The same script can say `cmd` and `opt` everywhere for the primary shortcut key and Option or Alt.

`do behind` shows how the window looks while another app is in front, and `do front` takes that back.

With several windows, all of this is for the one in front, as for a person. The tree shows the other one as `beside`, and `do 'side press Back'` acts in it. So `do 'key cmd+,' 'shot settings.png'` takes the settings.

An app can go on without a window, in the Dock or in the menu bar. The tree says so, with the alert that then stands alone. `do dock` clicks it in the Dock, `do 'menu View > Zoom In'` chooses in the menu bar, and `do 'item Quit Codevisor'` in the menu of its own item. `./b drive menus` prints both menus with their keys.

`film` records what these actions do as an MP4 with 60 frames a second, and writes `toggle.png` beside it: up to twelve of its frames side by side, for whoever can't watch a film. It prints the time of each. `--more 2` goes on for two seconds after the last action, for what comes from a server or never rests. While it films, the app's clocks move by one frame of the film at a time, so the film is smooth and has every frame, however busy the Mac is. It says nothing about speed: that is what `./b speed` is for. A film takes a minute at most. The Mac uses its own encoder and Windows uses Media Foundation.

What it can't show: the title bar, the shortcuts of the menu bar that macOS handles itself, the list of an input method, and VoiceOver. `compose` and `commit` mark and confirm text as an input method does, on a Mac and Linux. The clipboard is the app's own and starts empty.

## With a real server

```sh
./b server                            # builds and runs the server of this worktree, until Ctrl-C
./b client                            # opens the window on it
./b drive start --server-data "$(./b server --folder)" --cache build/client-cache
```

Add `--also-server DIR` to `--server-data` to try two machines in one window. Use the data folder of a second running local server.

To try an account, start the dev cloud and give both its port: `./b server --dev-cloud-port PORT`, and the client `--instance-id NAME --dev-cloud-port PORT`.

The server has the data of `bun run dev` in this worktree, in `tmp/.codevisor`, so stop that one first. The client never meets the server of the installed app. With words such as `--samples` or `--light`, `./b client` adds none of its own.

To try sending, run `./b server --fake-agent`. It has a folder of its own, a workspace with a chat, and a Codex that isn't real: whatever you send, it thinks, runs a command and streams the same answer. It needs no account, and it can be stopped and spoken to in the middle of its turn. After “Take your time” its command runs for 30 seconds, “Ask me something” brings a question and “Ask me later” one after 12 seconds, and “Reach the limit” ends with a usage limit that resets two hours after the server began. “Show files” answers with a picture, a film and a link to a table, and “Show more files” with a PDF, two pictures in a table, one outside of the project and one that is gone. “Show a model” brings a 3D model and a recording from outside of the project. `--second-agent` adds a Goose that isn't real either, with models of its own. It takes the first change of a setting in a chat and refuses the next. `--beside` starts a second server of this kind next to the first, for everything that needs two machines: `--also-server` of `./b drive start` takes its folder, which `--fake-agent --beside --folder` prints. Never send prompts to a real agent for a trial, because they use the person's account. On a Mac and on Linux this server doesn't find the agents that are installed on the computer. The client meets it with:

```sh
./b drive start --server-data "$(./b server --fake-agent --folder)" --cache build/fake-agent-cache
```

To try an app in a chat, there is a board to click in, in `packages/blood/scripts/trial-apps`: a list that scrolls by itself, a field, a tool call, a link, a message to the agent, and something that grows after a second. `server.mjs` is its plugin, for any server. With `--samples`, run `node packages/blood/scripts/trial-apps/page.mjs` and send “Show the board”. Both need the client with Chromium.

For a text of your own, `POST /dev/transcript-stress` makes a chat with `{"action":"seed","folderPath":"/any/folder","title":"Fix it","turns":3}`, and its answer has the `sessionId`. Then `{"action":"chunk","sessionId":"…","text":"Hello"}` streams text into it, and `{"action":"finish","sessionId":"…"}` ends its turn.

## Options of the app

| Option | What it does |
| --- | --- |
| `--samples`, `--many` | made-up machines and workspaces, and very many of them |
| `--open NAME` | opens a workspace |
| `--light`, `--dark` | that look, whatever the system has |
| `--hud` | the times of the frames. ⌃⌘P toggles it |
| `--script FILE`, `--shot NAME` | plays a script, or captures the window, then quits |
| `--out FOLDER` | where captures go, `build/shots` without it |
| `--slow`, `--calm` | slow motion, and Reduce Motion |
| `--bench` | plays a script, prints a report as JSON, then quits |
| `--headless`, `--size WxH`, `--scale 1` or `2` | no window, and how large it would be |

With `--bench`, `--script`, `--shot` and `--pictures` the window opens behind the others and leaves the keyboard alone.

## Pictures

`./b pictures` draws the states of the window that `apps/client/pictures.blood` lists, light and dark, and compares them with the approved ones in `apps/client/pictures`. It takes seconds and no window. The clock moves by the same step in every frame, so the same code gives the same pixels. For what changed it writes the approved picture, the new one and the changed pixels side by side to `build/pictures`, and ends with 3, or with 1 when one couldn't be drawn. Look at them, then run it with `--approve`. Names limit both.

After each merge `Check client pictures` draws them on GitHub's machines, and fails when one differs from the approved one. Its page lists the merges since the last pass, and its run keeps the pictures. A red one means “waits for approval”. While many areas change the look at once, the agent for icons and pictures does that for all: in the evening and in the morning it looks at each picture that differs or is new, takes those of the newest run on main with `packages/blood/scripts/renew-pictures.sh`, for all three systems, and ships them in a pull request of their own. What looks wrong it sends to the owner. If you see that your merge changed a picture that you didn't mean to change, repair it at once.

## Speed and size

`./b speed` plays `apps/client/speed/script.txt` without a window and compares the numbers with `apps/client/speed/baseline.json`. It ends with 1 and a line for everything that got clearly slower or larger.

The switch replay starts at New Chat. Three Next Workspace shortcuts should end on Add skin tones to the picker. The speed tool uses Option+Command+Down on Mac and Alt+Down on Linux and Windows. Older Linux runs sent the Mac shortcut and measured a window that stayed on New Chat.

| Number | What it is |
| --- | --- |
| `first_frame_ms` | from the start of the program to its first frame |
| `scroll_frame_ms`, `switch_frame_ms`, `drag_frame_ms` | CPU time of a frame at the 95th percentile while the sidebar scrolls, the workspace changes, or a divider is dragged |
| `stream_frame_minstr` and the like | the same while an answer comes in at the end of a chat with 400 items |
| `read_frame_minstr` and the like | the same while that chat scrolls |
| `scroll_frame_minstr` and the like | millions of instructions for each of these frames. They hardly change on a busy Mac |
| `idle_frames` | frames drawn while nothing happened. It must be 0 |
| `memory_mb`, `memory_many_mb`, `size_mb` | the app at rest, the same with very many workspaces, and its program on the disk |

On Windows the tool reports private bytes for the client and omits instruction counts. Windows baselines are separate by processor, core count and OS version.

On a busy Mac it only compares and saves instructions, idle frames, memory and size, because times say nothing then. It only compares times from Macs with the same chip. `./b speed --save-baseline` makes what it measures the new baseline. Do that when a change is worth what it costs, and say why in the commit.

A frame has 8.3 ms at 120 Hz, and that includes the GPU.

### Windows desktop measurements

Run `./b speed --startup` from a Windows developer shell on an idle desktop. It opens five real
sample windows one at a time, each with an empty profile and only Windows on PATH. It returns
failure above 1,300 ms median startup or 150 MB median private bytes two seconds after showing.
The time limit allows for normal variation around the one-second target. This is separate from
the headless speed suite because it repeatedly takes foreground focus. See
[the launch trace](WINDOWS.md#windows-startup) for what changed.

#### Before the Windows startup work

One visible sample window on InstaBox, Windows Server 2025 Datacenter build 26100 x64,
AMD EPYC 9554P with 8 virtual processors and 16 GiB, using D3D12 WARP. The client opened
`add-skin-tones-to-the-picker` with `--samples`, a fresh profile and only Windows on PATH.
These numbers cover the client process. The sample used no server.

| Measurement | Result |
| --- | --- |
| Process launch to responsive, uncloaked window and desktop compositor flush | 5,335 ms |
| Private bytes / working set at that point | 400.35 / 112.44 MB |
| After eight seconds to settle | 400.37 / 112.49 MB |
| After another ten minutes untouched | 399.82 / 17.15 MB |
| CPU time during those 600.017 seconds | 62.5 ms, or 0.0104% of one core |
| Key down to compositor flush in command search | 19.57 ms median, 35.68 ms p95, 106.16 ms first and slowest |

Startup and idle used the local build with the #2519 fix. Poll the window at 10 ms intervals during launch.
Read process CPU time, private bytes and working set at each endpoint without polling during idle.
The working set fell while private bytes barely changed. The process still owned that memory.

For typing, a local build with #2521 timed 20 spaced foreground letters A through T with the
performance counter. Start at `WM_KEYDOWN`, wait for the app to drain the text event and submit
the next nonempty frame, then stop after `DwmFlush`. Verify the final text on screen. This includes
composition on the virtual desktop and excludes physical keyboard and display latency.

The checked-in M4 Max baseline (14 cores, `aaf8a0c65+`) records 48.874 MB with few workspaces,
52.118 MB with many and zero idle frames. It measures headless footprint. It has no matching
window startup, idle CPU or key-to-display measurements. A speed ratio would be misleading.

## The report of `--bench`

Everything is in milliseconds. `frames_with_too_much_work` counts frames whose CPU work alone took longer than a refresh. `idle.frames` must be 0. A script can say `mark scroll`: what follows is then a part called `scroll` in `parts`, up to the next mark. `million_instructions` is what all threads ran in it.

## Headers and shaders

`./b headers` writes the headers that C and Metal share with Blood, after a change to the types in `ui/host/abi.blood`, `ui/gpu/abi.blood` or `kit/pickers`. `packages/blood/ui/mac/build-metallib.sh` compiles the shaders, and `./b check` refuses ones that are out of date.
