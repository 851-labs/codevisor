# Chromium browser and downloads

## Left

- [x] (L) Open a live page on the workspace’s machine from a tab, split or chat link. Start at Google or the saved address and keep the same page when I move it.
- [x] (L) Keep local browser sign-ins when updating from Swift on Mac and when going back.
- [ ] (L) Verify the signed update across multiple machines and keep cookies in sync when switching clients.
- [x] (M) Use ⌘L to edit an address or search Google. Keep focus and typed text and explain empty or invalid input.
- [x] (M) Suggest matches from my last 200 visits per profile and online search. Ignore stale results and keep typed addresses out of search suggestions.
- [x] (M) See the page title, icon, address, startup and first paint. Go back or forward, stop loading, reload with ⌘R or bypass the cache with ⌘⇧R.
- [x] (M) Recover with Back or Try Again and tell a missing site, refused connection, proxy issue, secure connection failure, lost machine or redirect loop apart.
- [x] (M) Restore navigation, icons and tabs after relaunch without reopening dismissed dialogs. Keep background tabs beside their opener without stealing focus or opening after the parent closes.
- [x] (M) Open links and popups with the same sign-in and independent navigation. Answer dialogs and choose whether to leave a page with unsaved work.
- [x] (M) Find on the focused page with ⌘F and ⌘G or ⌘⇧G. Zoom in, out and reset without triggering chat shortcuts.
- [x] (M) Track active, complete, canceled and failed downloads. Cancel, open, reveal in Finder or clear them.
- [x] (L) Cover a live or scrolling page with a sheet, palette or split drag without a flash or stale interactive picture. Freeze hidden pages, release memory and reload safely when needed.
- [x] (M) Move a live page into a separate browser window and back to the workspace.
- [x] (M) Open Developer Tools with ⌘⌥I and switch between responsive, phone (390 × 844), tablet (820 × 1180) and desktop (1440 × 900) views. Set width and height from 1 to 10,000, rotation, pixel ratio from 0.1 to 8, mobile and touch options, reset and see resize failures.
- [x] (L) Let a connected chat open, select, control and close only its own pages, with permission prompts, download progress and device emulation. Refuse missing or disconnected targets and requests to quit the app.

## Browse

- Open a browser in the workspace on the target machine. Restore its address or start at Google. Address field accepts HTTP(S) or search, suggests history and remote completions. Preserve focus while editing. Show blank/invalid, starting, first paint, loading with Stop, ready, failed with Back/Try Again and closed. Keep URL, title and favicon in the pane.
- Back, Forward, Reload, ignore cache, open link in new tab, handle popups and page dialogs including Leave/Stay for unsaved work. Open in a separate browser window and return to workspace. Handle hidden pages, frozen snapshots, memory release and reload. A retained image is not interactive.
- Open Location ⌘L, Developer Tools ⌘⌥I, device sizes ⌘⌥M, Reload ⌘R, ignore cache ⌘⇧R, Print ⌘P, Zoom ⌘+ or ⌘=, ⌘−, reset ⌘0. Find on Page ⌘F, next ⌘G, previous ⌘⇧G. Browser focus takes precedence over transcript actions.
- Responsive viewport, phone 390×844, tablet 820×1180, desktop 1440×900, manual width/height 1–10000, rotate, pixel ratio 0.1–8, mobile, touch and reset. Surface resize failure. Downloads menu tracks active, complete, canceled and failed transfers. Cancel, Open, Show in Finder or Clear.
- Scope browser automation to the connected chat and its targets. Support target creation, activation, attachment and closure, permission prompts, download progress and emulated devices. Reject missing chat/target, disconnected session and attempts to close the app. Distinguish DNS, connection, proxy, secure connection, offline and redirect failures.

## State and wire

User defaults `browserHistory.{profile}` retain 200 canonical visits. Profile cookies, favicon cache, pane navigation and layout survive independently. Restore navigation without reviving dismissed dialogs. Under `/v1/browser` POST `/proxy-session`, inspect `/proxy-failure`, POST `/state/cookies`, GET/PUT `/state/panes/{pane}` and `/state/favicons/{hash}`. React to Chromium navigation, target, paint, dialog and download events and workspace pane updates.

**Reconsider** The Mac browser is Chromium. Shared web views for plugin and sign-in content have different navigation and lifetime rules. Avoid inheriting their controls by accident.

## Parity check

Search terms use Google. Keep typed addresses out of remote suggestion requests. Ignore superseded results. A popup inherits the profile with independent navigation. A background tab goes beside the opener without taking focus. If the opener closes, discard a late placement.

Related Swift tests include [BrowserSuggestions](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/BrowserSuggestionsTests.swift), [BrowserPopup](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/BrowserPopupTests.swift), [WorkspaceBrowserLinks](../../../packages/swift/CodevisorCore/Tests/CodevisorCoreTests/WorkspaceBrowserLinksTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [BrowserPane.swift](../../../apps/macos/Codevisor/Features/Panes/BrowserPane.swift), [BrowserCommands.swift](../../../apps/macos/Codevisor/Features/Panes/BrowserCommands.swift)
- `apps/macos/Codevisor/Chromium` — [ChromiumBrowserModel.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserModel.swift), [ChromiumBrowserToolbar.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserToolbar.swift), [ChromiumBrowserWindow.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserWindow.swift), [ChromiumPageFinder.swift](../../../apps/macos/Codevisor/Chromium/ChromiumPageFinder.swift), [ChromiumPageDialogs.swift](../../../apps/macos/Codevisor/Chromium/ChromiumPageDialogs.swift), [ChromiumViewport.swift](../../../apps/macos/Codevisor/Chromium/ChromiumViewport.swift), [ChromiumPageFreezer.swift](../../../apps/macos/Codevisor/Chromium/ChromiumPageFreezer.swift), [ChromiumDownloads.swift](../../../apps/macos/Codevisor/Chromium/ChromiumDownloads.swift), [ChromiumBrowserConnection.swift](../../../apps/macos/Codevisor/Chromium/ChromiumBrowserConnection.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [BrowserAddressEditor+macOS.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserAddressEditor+macOS.swift), [BrowserSuggestions.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserSuggestions.swift), [BrowserHistory.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserHistory.swift), [BrowserCookieSync.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserCookieSync.swift), [BrowserPaneSync.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserPaneSync.swift), [BrowserFaviconStore.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/BrowserFaviconStore.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Browser.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Browser.swift)

[All areas](README.md)

## How the page gets into the window

On a Mac each page is a native view of Chromium in the client's window (`packages/blood/webview/mac`).

On Windows and Linux Chromium runs in a program of its own, which the client starts with the first page. Both programs share its code (`packages/blood/webview/browser`). On Windows the sandbox needs a separate program: only CEF's bootstrap can start it, with our code as a library. Each page is a child window in the client's window there, and both programs talk over two pipes (`webview/windows`).

On Linux no window of another program can lie in ours on Wayland, so Chromium draws without a window, and the client draws its pixels as a picture in its own frame (`webview/linux`, `ui/linux/guests.c`). It is the same way on Wayland and X11.

- **Pixels.** The browser program writes each picture into shared memory that only the two can open, and says over a socket which part changed. Three pictures take turns, so neither program waits for the other, and the window draws the newest one. Without a graphics card a page of 1200 × 800 pixels runs at 120 frames a second with 75 % of a core, and one of 2400 × 1600 at 59. With Chromium on an NVIDIA card those are 27 % and 114 frames. The first picture comes 120 to 160 ms after a tab opens.
- **The pointer** goes to the page wherever the app shows and takes nothing above it. The app hears where it is too. A menu of the app over a page only covers what it covers.
- **The keyboard.** A page is a control of the app, and has the keyboard when that control has it. It sees every key first but Ctrl+T, W, N and Tab. What it leaves over can be a shortcut of the app. What somebody types right behind a shortcut waits until it is known who has the keyboard then (`ui/linux/behind.c`), or Ctrl+L and an address typed at once would lose its first letters to the page.
- **Light and dark.** A page that can be either is what the app is, also when that isn't what the system is. Windows does the same.
- **Input methods, the clipboard and the cursor** are those of the window.
- **Dragging.** Files, words and pictures go from other programs and from the app into a page, and from a page to both. The page answers for the place under the pointer, so the pointer shows whether it takes them. A picture leaves as a file, which is written only when somebody asks for it. A file dropped where the page wants none changes nothing, and the page stays.
- **Menus, questions, files and hints.** Without a window Chromium shows none of its own. The client shows them as its own menus, dialogs and tooltips.
- **The tools for developers** open with F12 or Ctrl+Shift+I, or with Inspect in the menu of a place, beside the page or under it in a narrow pane. Chromium opens them only in a window of its own, so the client loads them as another page, and the browser program passes on what they and the page say to each other (`webview/linux/browser/tools.c`). No other program can listen. They close with the page, and a script that they hold goes on when they close.
- **What pages keep,** such as sign-ins, is in `~/.codevisor/data/client/browser`, and what they can load again in `~/.cache/codevisor/browser`. Only the installed app keeps them. Nobody else can open the folder. Cookies aren't in the system's keyring, which could ask for a password with each start.
  On Windows the two are `%LOCALAPPDATA%\Codevisor\App\browser` and `…\Codevisor\Cache\browser`, and Chromium encrypts the cookies with a key of the Windows account. A browser that was killed leaves processes that hold these files a moment longer, so the next one waits until Windows lets it move the folder.
- **The sandbox** stays on. Some systems, such as Ubuntu since 23.10, allow it only with a small helper that belongs to root, which the package brings. Without either way pages don't open, and the client says so.

Keep presentation fixed for the life of a page. A page that moves between splits keeps its browser, history, selection and scroll position. Let a separate window host the same view only where reparenting works. Never silently reload a form.

Today's [Mac bridge](../../../apps/macos/Codevisor/Chromium/ChromiumBridge.mm) calls `SetAsChild` for pages, popups and developer tools. Give each visible page a clipped NSView on Mac or a child HWND on Windows, positioned at the physical pixel bounds of the Blood pane. The host owns focus transitions and resize. Native children sit above Blood. Keep controls outside their rectangle. Hide the child before presenting a covering sheet or dragging a split, show a noninteractive snapshot and restore focus on return. Free snapshots when uncovered. Hide background tabs and stop sending frames. Release the browser only on explicit eviction with a visible reload state.

| Question                  | CEF child                                                                                                   | CEF off-screen in Blood                                                                                                                                                                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sharpness and composition | Native scale and text rendering. Clip to the pane. Overlapping Blood layers need the snapshot handoff.      | Blood can clip and animate the page and popups. Report exact device scale and screen coordinates on each monitor change. Draw one texel per physical pixel with no fractional resampling.                                                                 |
| 120 Hz scroll             | Chromium schedules presentation with the system compositor. Best candidate for high refresh. Still measure. | CEF defaults to 30 fps. Request the display rate, coalesce damage and present only the newest complete frame. A 120 Hz display gives 8.33 ms including import and Blood drawing. Measure unique frames, since requesting 120 does not guarantee delivery. |
| Video                     | Chromium controls decode and composition, including possible hardware overlays.                             | Same decoder availability, another composition step. Do not assume overlay or protected video support. Check A/V sync, color and dropped frames under load.                                                                                               |
| Input methods             | Chromium owns the native text client. Forward app shortcuts only after page focus arbitration.              | Forward keys, pointer capture, wheel phases, drag, composition, cancellation and commit. Transform caret bounds for candidate windows. Test composing across focus changes.                                                                               |
| Screen readers            | Keep the native subtree in tab order between Blood controls. Test reading order and focus return.           | Map CEF accessibility tree and location changes to native accessible objects. Implement hit testing, actions, selection and focus. Pixels alone are inaccessible.                                                                                         |
| Memory and download       | Shared runtime and Chromium processes plus page surfaces.                                                   | Same distribution and process costs. Add application textures and transient copies per visible pane.                                                                                                                                                      |

For off-screen frames use [CEF's render callbacks](https://github.com/chromiumembedded/cef/blob/master/include/cef_render_handler.h). Import IOSurface into Metal, a shared texture into D3D or Linux native buffer planes into the GPU backend. Copy into an owned texture within the callback. Never retain a borrowed frame handle. Track popup damage separately. Use dirty BGRA rectangles for software fallback. Send no continuous ticks when idle. See [frame settings](https://github.com/chromiumembedded/cef/blob/master/include/internal/cef_types.h), [Linux handles](https://github.com/chromiumembedded/cef/blob/master/include/internal/cef_types_linux.h) and [accessibility callbacks](https://github.com/chromiumembedded/cef/blob/master/include/cef_accessibility_handler.h).

### Cost and decision gates

For the [pinned build](../../../packages/devtools/src/chromium-artifact.ts) 152.0.5+gb129680, the [CEF distribution](https://cef-builds.spotifycdn.com/index.html) minimal archives measure 125.1 MiB for Mac arm64, 163.6 MiB for Windows x64 and 306.6 MiB for Linux x64 by HTTP Content-Length. These include development files. They are proxies for download cost, not packaged app deltas. On Mac the unpacked Release framework occupies 317.1 MiB before helpers, signing and profile data. Both modes need it once. Keep the signed runtime separately versioned and shared by every pane. Include it in update and security patch planning. Loading it on demand saves startup memory. Shipping it separately would also defer the initial download but makes first use depend on network access.

At 1440 by 900 points at 2×, BGRA costs 19.8 MiB per surface. Two owned off-screen textures add 39.6 MiB per pane over Chromium's own buffers, or 79.1 MiB for two splits. Full software copies at 120 Hz move 2.32 GiB/s per copy per pane. A frozen snapshot costs another 19.8 MiB. These are calculated buffer costs. Renderer heaps, GPU process, codecs and cache are page dependent. Before rollout record signed app and compressed update deltas, profile growth, proportional process-tree memory and GPU allocations for cold start, first page, second split, hidden tab and close on each OS. On Windows it takes 420 MB unpacked, and a trial setup with it has 234 MB. On Linux it takes 360 MB unpacked, the whole app 880 MB installed, and the packages have about 300 MB instead of 170. Total resident memory there remains unmeasured.

System WKWebView, WebView2 and WebKitGTK reduce bundled engine bytes where already installed. They introduce three sets of profile, proxy, automation, emulation and popup behavior. This app already depends on Chromium targets and per-machine proxying. Keep one engine. Reconsider off-screen everywhere only after a side-by-side trial at 1× and 2× with a scrolling text page and video. Record presented frame intervals, missed refreshes and input to first changed pixel. Require working composition and VoiceOver, Narrator and Orca before adopting that route.

### Mac profile and page probe

On an Apple silicon Mac run `node scripts/heavy.mjs --short sh packages/blood/scripts/browser/run.sh`. The probe embeds the Swift app's pinned framework, helpers and storage library, with a disposable bundle identifier. Its AppKit container never goes on screen. Creating the application installs the event adapter. Attaching the first native child starts Chromium.

The seed process calls the Swift app's `ChromiumBrowserConnection.makeView`. A loopback proxy serves one made-up site and sets two HttpOnly markers, one with an expiry and one for the session. After Chromium shuts down, the runner copies only that temporary client's data into a fresh home. A new process opens the same machine through `BloodBrowserPage`. Only a request carrying both markers gets the expected page title. The runner checks the two PNGs for exact equality. The images are in `build/cef/swift.png` and `build/cef/page.png`.

The same bundle then runs the client’s C adapter on another fresh copy of the seed. Five pages alternate between the original proxy and a second proxy that requires authentication. The second machine must reach the same origin without either marker. Run the adapter again on that copy to check that session cookies survive its shutdown too. The client adds a third marker that must survive relaunch. The runner restores the original Swift executable and opens the client's closed copy with Swift's connection. All three markers must arrive. The untouched seed must still have only its original two. This exercises rollback on the pinned build using a mock keychain. It does not establish access to the signing identity's keychain item or live cookie sync. The runner removes the temporary homes on exit. The adapter’s first page is in `build/cef/child.png`.

Keep the Swift bundle identity and signing identity on upgrade. The production root is Application Support under the bundle identifier, then `Chromium-v2`. Each machine uses the lowercase SHA-256 of its UTF-8 ID under that root. The storage library scopes Keychain queries by bundle identifier. The test overrides the root in both processes, uses a mock Keychain and runs ad hoc signed. It tests the directory mapping, session persistence and page rendering. The signed round trip below checks Keychain access separately.

One arm64 run with Chromium 152.0.7977.54 on a static 960 × 600 local page gave the following sums of `ri_phys_footprint` for the probe and its descendants after two seconds at each step.

| State                          | Processes |     Host |      Tree |  Increase |
| ------------------------------ | --------: | -------: | --------: | --------: |
| Cold                           |         1 |  6.7 MiB |   6.7 MiB |           |
| One page                       |         6 | 49.2 MiB | 196.8 MiB | 190.1 MiB |
| Second page open, first hidden |         7 | 50.7 MiB | 228.9 MiB |  32.0 MiB |

The embedded Frameworks directory added 320.2 MiB and Resources added 18.9 MiB by apparent size. The probe executable including the test harness measured 1.1 MiB. The whole probe zipped to 138.2 MiB. Measure the signed release delta again when packaging the client. These readings exclude the Blood window, separate GPU accounting and real site workloads. A hidden tab retains its renderer. Avoid preloading tabs.

### Covering the native page

Use `kit.web.surface` for a page in a pane. Keep a snapshot underneath it before an overlay appears. The Mac host places or hides the native child in the same transaction as the covering frame. Leave a whole point around the native page so the snapshot stays aligned to pixels and clears the half-point dividers. Otherwise the inspector's line covers the page even at rest.

- [x] Check Chromium’s viewport through a split, a divider drag, closing the split, hiding the inspector and resizing the window. On a Mac with port 3000 free, run `node packages/blood/scripts/browser/widths.mjs`. It opens the sample site in a window and compares `innerWidth` and the document rectangle with the space left by the sidebar, inspector, divider and editor. The fixture hides scrollbars because a scrollbar can narrow the document without narrowing the viewport.

A snapshot has the size in points that the page had when captured and the page background. Keep that size while dragging. Clip what no longer fits and fill new space with the background until the resized page paints. This keeps text stationary. The first capture should be ready before revealing the child to avoid Chromium's white startup frame.

In an instrumented Blood sample window on macOS 26.6.2, the native host loaded a local static page and passed a PNG snapshot to a Metal texture through a pixel buffer. ScreenCaptureKit recorded the window while the palette and Add Project sheet opened and closed, and during a split and divider drag. In each of the light and dark recordings, a fixed patch of the page remained visible in every captured frame after the first paint. The recording was variable rate. This does not establish 120 Hz behavior or freshness on scrolling pages, video or animations.

In the Mac client, a recording of a long emoji page exposed one blank frame after the palette closed. The native child now stays transparent and ignores hits while Chromium presents again. A second window recording retained page content in the sampled patch throughout 539 captured frames of scrolling, Find, the palette, a split and divider drag and the Add Project sheet. Capture was variable rate on a 60 Hz display. The result does not establish 120 Hz behavior.

| Light                                                                              | Dark                                                                             |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| ![Light page and overlays](../../../packages/blood/scripts/browser/light-page.png) | ![Dark page and overlays](../../../packages/blood/scripts/browser/dark-page.png) |

The same ad hoc signed Blood test executable in a minimal bundle measured 13.5 MiB alone and 353.8 MiB with Chromium, its helpers, resources and the test bridge. The added apparent size was 340.3 MiB, or 138.0 MiB after zipping both bundles with the same settings. The recording adapter was only in the disposable test app. The Mac development client uses the shared `webview.Pages` service. The Mac package uses the same adapter via [pages.sh](../../../packages/blood/scripts/browser/pages.sh).

### Shared page contract

The window owns `webview.Pages`. Open a browser profile or a plugin instance with a server-issued grant. Return a stable page ID immediately. Place that ID as hidden or visible with window, rectangle and scale. Focus, navigate and close by ID. Route events once per window turn by ID and navigation generation. Closing is terminal. A late callback cannot target another pane. Keep proxy sessions, downloads and profile grants in services. A plugin cannot choose the browser profile.

Give each plugin installation and account its own isolated request context and storage. Resolve approved origins from the server grant. Enforce them in the host on initial navigation, redirects, frames, subresources, workers and popups. Deny by default on a missing or revoked grant. No ambient browser cookies, native bridge, downloads or automation rights. Sign-in has a separate short-lived context with a scoped callback. Keep provider flows that require a system browser external.

### Pages of a machine behind the relay

Chromium reaches a machine through the proxy of its server, which also decides what may be reached. To a machine on this computer or on the same network that is an address. Over the relay and the direct path the client has a line of its own, which Chromium can't use. `web_door` stands before such a line: a proxy on the loopback that asks for a password.

Everybody on the computer can reach a port of the loopback, also a page in any browser. So the door says no to everything without the password, always the same 407, and ends the connection. What a page sends behind its own request is never read, even if it has the words of a proxy in it. With the password only a tunnel and a page by its whole address pass, and never a request for the machine's own server. The door puts the password of the machine's proxy in place of its own, and that proxy takes it out before a site hears anything. Both passwords stay in memory and in the pipe to the browser program.

A site can answer 407 itself. Chromium would take that for its own proxy and forget the password, so the door makes a 502 of it, and of every answer whose first line could be read in two ways. To know where an answer begins it takes one request at a time on a connection, as Chromium does anyway.

Each machine has a door of its own with a port that the system picks and a new password each time. `client.web_host` has one state for it: shut, waiting, refused, asking, opening or open. It opens with the first page and shuts with the last one. In between it keeps its port and its password, also when its line ends. It then waits for another one and answers 502 at once, and only where it leads changes. So a page that is open gets its WebSocket back with its own next try, as hot reload does, and one that couldn't open tries again by itself.

A machine that stops without a word is noticed by the relay only after a minute or more. So when a page has waited for five seconds and nothing at all has come from the machine meanwhile, the door asks its server for `/v1/health` over the same line. If that isn't answered within ten seconds either, whoever waits hears that the machine is away, and the door goes on asking until it is back. A page that takes two minutes on a machine that answers still loads.

Bytes wait in the network while the other side is slow, so the client holds at most a few pieces of a download.

### Mac packaging and profile migration

Use [client.sh](../../../packages/blood/scripts/browser/client.sh) and [embed.sh](../../../packages/blood/scripts/browser/embed.sh) as the development bundle reference. The release bundle needs the signed `WebPage.dylib` alongside the pinned Chromium framework and helper apps in its private Frameworks directory. The client loads the adapter before AppKit startup and starts Chromium only on the first page.

Check the release bundle against [the embed script](../../../scripts/embed-chromium.mjs) and [the pinned helper names](../../../packages/devtools/src/chromium-artifact.ts).

- `Contents/Frameworks` contains `WebPage.dylib`, `CodevisorBrowserStorage.dylib` and the complete `Chromium Embedded Framework.framework` with its executable, Libraries and Resources.
- That same directory contains a helper app for every entry in `chromiumHelperSuffixes`. Use `chromiumHelperName` on the product name. For Codevisor the base helper is `Codevisor Browser Helper.app`. Each bundle needs its Info.plist and the corresponding executable in Contents/MacOS.
- `Contents/Resources` contains `Chromium-DevTools.js`, `Chromium-DevTools-resources.json`, `Chromium-LICENSE.txt` and `Chromium-CREDITS.html`. The last two are distribution notices.

The signed Mac release opens the existing Swift folder in place. The client must load `CodevisorBrowserStorage.dylib` at process startup so Chromium uses the bundle’s Keychain item. Loading the adapter later cannot install the interposition in time. The release check requires the startup link and the adapter refuses to open the kept profile if the library is absent. Development, ad hoc staging and sample runs use disposable storage with a mock Keychain. Never point a development or migration test at a person's profile.

A signed rehearsal with a made-up local site and a linked test account preserved an expiring cookie and a session cookie. Blood added two more. All four survived a Blood relaunch and a return to Swift. Without the startup link Chromium created a different key and deleted the cookies. Keep both clients on the same pinned Chromium build while rollback is supported. This rehearsal did not cover multiple machines, downloads or a Mac with standalone Chromium installed.

### Chat-owned pages

The browser host must match the chat in the channel's open frame with the chat in the connect request. Bind it to the authenticated machine and a new connection number on each reconnect. After permission, call `client.pages.State.authorize_browser` with that `client.web.Channel`. Route only that channel's typed actions through `browser_control`. Call `disconnect_browser` on channel close or socket loss. A layout ID never grants access. The person can take over a page, including by editing its address. Closing the chat also ends control.

The Mac host registers while the workspace is available. The attached page owns its queue of visits, viewport changes, mouse events and inserted text. Replacing the attachment drops pending operations. Read the title and address from the controller for the tool’s post-action query. Never forward unrestricted browser protocol messages.

A live Mac check with a test chat and the server’s tool gateway declined the first request, allowed a fresh connection, opened a form, filled it and downloaded the submitted text. Dropping the host socket stopped another click and the returning host needed a new connection. This check used a scripted model and disposable profiles. Sending download progress back to the chat remains open.

### Restoring a browser tab

The shared pane holds the last completed public address and title, just as Swift's browser navigation record does. The device history retains icons with the last 200 visits for each machine. A restored sidebar can show them before the workspace opens, without starting Chromium. An evicted icon reloads with its page. Dialogs, in-flight requests and chat control grants never go into the cache. The live Chromium back and forward stack lasts only for that page's lifetime.

## How a chat drives its pages

The server's browser tools speak Chromium's protocol for developers. The client has one socket to each machine for it, on every system, and says in it what this computer is called.

- **Whose pages.** A chat has those that it opened and those that its own pages opened. It never sees the other tabs, which the Swift app shows it. A new page stays behind the tab that somebody looks at. That of a bot stands beside its conversation, also if nobody has opened the bot yet. “Take over” beside the address ends it for that page: the chat hears of it, its pointer goes, and the page stays where it is.
- **Whether it may.** The chat’s mode decides (`browser_control/access.blood`). One with full access is never asked for, and neither is one whose agent has no modes, or that only plans for now. In any other the question stands in the chat like one of the agent’s, and the sidebar says Needs Approval. It stays there when the agent has given up waiting, which takes 25 seconds. The answer holds for the chat on its machine, also after a restart, and the Mode menu has Ask Me Again. It is kept on this computer, so each of somebody’s computers asks once. The mode is read from the machine whenever the chat takes up a page, so a chat that loses full access is asked for from then on.
- **The session.** The client attaches to the page with a session of its own in that protocol, so it disturbs neither the client's own questions nor the developer tools. Questions, answers and events go through as they are (`browser/driving`), frames of other sites included. What would reach the whole browser or another page is refused, and so are files of this computer for a chat of another machine.
- **Sizes.** Another device is the one of the page's own bar, so the person sees it and can change it. Places in the page are counted in points of that device, however small it shows.
- **Downloads** go to the person's folder, and the machine gets a copy piece by piece.
- **Permissions** such as location or camera are refused, as in the Swift app, and the chat hears which. On Linux Chromium refuses them itself without asking anybody, so there only the page hears it.
- **Nobody looks.** Chromium lets such a page sleep, and then each move of the pointer takes five seconds. So the session keeps its page awake.

On Linux the tools read, typed, clicked, took pictures, answered a dialog, followed a popup, downloaded a file and resized a page in a real window. A second chat saw none of it, and after “Take over” the first one lost its page. The nine steps of `packages/blood/scripts/browser/trial.mjs` are also right on Windows and on a Mac with macOS 27.
