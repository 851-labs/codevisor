# Plugin panes, inline apps and live previews

## Show tools beside a conversation

- New Tab includes available plugin offers. Resolve machine, plugin and pane. Request a temporary launch URL. Show loading, missing plugin information, malformed address, uninstall, failed load and Retry. Keep the allowed origin for main-frame navigation. Open eligible outside HTTP(S) or mail links externally. Cancel unsupported navigation.
- A tool can deliver an inline app in a chat. Show inline, beside chat, in its own tab or picture in picture. Preserve view identity when moving. Show Here reclaims the view. Distinguish app-requested close, hidden or closed tab, moved app, expired link, uninstalled plugin and load failure. Reopen only when the backing view still exists.
- Agent live previews include computer and browser activity. Drag or resize, pin to any corner, Reset Size, Refresh, Show in Chat, Open in Tab, Open Full Screen or Close where supported. Keep inactive overlays from stealing input. Treat a stale/offline preview as a picture. No dedicated default key. Use pane commands when docked.

## State and service

Workspace descriptors retain plugin and resource IDs. Transcript carries inline references. Server owns app context and revision. Reacquire tokens on restore. Live surfaces and connection progress are transient. POST `/v1/plugins/{plugin}/panes/{pane}/token` or `/v1/plugins/apps/{view}/token`. Use returned web origin, app messages, `session.output`, `navigation.changed` and `/v1/live-preview/socket` for supported previews.

**Reconsider** A blank web view hides the difference between movement, expiration and deletion. Keep a single visible owner and a recovery action at the old location.

## Parity check

Move an app from transcript to a split and back. Reconcile close and visibility messages with the current owner. Reject late content from a discarded view and route external links outside its allowed origin.

Related Swift tests include [PluginAppDisplayMode](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PluginAppDisplayModeTests.swift), [PluginAppInlineModelCache](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/PluginAppInlineModelCacheTests.swift), [WebPaneNavigation](../../../packages/swift/CodevisorUI/Tests/CodevisorUITests/WebPaneNavigationTests.swift).

## Swift references

- `apps/macos/Codevisor/Features/Panes` — [PluginPaneFactory.swift](../../../apps/macos/Codevisor/Features/Panes/PluginPaneFactory.swift), [PluginPane.swift](../../../apps/macos/Codevisor/Features/Panes/PluginPane.swift), [PluginAppPane.swift](../../../apps/macos/Codevisor/Features/Panes/PluginAppPane.swift), [PluginAppPaneHost.swift](../../../apps/macos/Codevisor/Features/Panes/PluginAppPaneHost.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps` — [PluginAppPaneModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps/PluginAppPaneModel.swift), [PluginAppInlineModel.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps/PluginAppInlineModel.swift), [PluginAppInlineContent.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Transcript/PluginApps/PluginAppInlineContent.swift)
- `packages/swift/CodevisorUI/Sources/CodevisorUI` — [WebPaneNavigation.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/WebPaneNavigation.swift), [WebPaneView.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/WebPaneView.swift), [WebConnectionRecovery.swift](../../../packages/swift/CodevisorUI/Sources/CodevisorUI/WebConnectionRecovery.swift)
- `apps/macos/Codevisor/Features/Session/ComputerUse` — [ComputerUsePiPOverlay.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/ComputerUsePiPOverlay.swift), [BrowserUsePiPModel.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/BrowserUsePiPModel.swift), [ComputerUsePiPModel.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/ComputerUsePiPModel.swift), [PluginAppPiPCard.swift](../../../apps/macos/Codevisor/Features/Session/ComputerUse/PluginAppPiPCard.swift)
- `packages/swift/CodevisorClient/Sources/CodevisorClient` — [CodevisorServerClient+Plugins.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+Plugins.swift), [CodevisorServerClient+PluginApps.swift](../../../packages/swift/CodevisorClient/Sources/CodevisorClient/CodevisorServerClient+PluginApps.swift)

[All areas](README.md)

## How a plugin's page is kept apart

A page comes from the machine of its workspace. The client asks for its address each time that it opens (`POST /v1/plugins/{plugin}/panes/{pane}/token`), because one works for only ten minutes. The server puts the plugin's own page into a sandboxed frame in a page of ours, which speaks the MCP Apps protocol with it. The client adds the look of the app, and that the page has the whole place, to the address.

The client uses the Chromium of the browser for it (`packages/blood/webview`, `Home.Plugin`), with narrower rules than a tab of the browser has. They are the same on all three systems: `mac/page.m`, and `browser/homes.c` for Linux and Windows. An HTML file that the client shows as a page stays at its address in the same way.

|                                                                         | A tab of the browser             | The page of a plugin                                                                                                 |
| ----------------------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| What it keeps                                                           | A store for each machine         | A store for each plugin, on all machines the same. Cookies without an end go with the app.                           |
| The way to it                                                           | Through the proxy of the machine | Straight to the server of the machine                                                                                |
| Another address                                                         | Opens in it                      | Only within its own origin. Web and mail that somebody clicks open outside of the app, everything else doesn't open. |
| New windows                                                             | A tab beside it                  | The same as another address, and only after a click or a key                                                         |
| Downloads, choosing files, `alert` and `confirm`, camera and microphone | Ask the person                   | Never                                                                                                                |
| Its menu                                                                | All of it                        | Without Back, Reload, Print and View Source                                                                          |

The page looks as the app does. Chromium tells every page whether the app is dark, and the client gives our page around that of the plugin the background of the app, because Chromium would paint a white or a black of its own there. Both change while a page is open, and it keeps what somebody did in it.

An answer of 400 or more is a failure and not a page, because nobody sees an address there. A page that was closed or failed starts anew with a new address.

New Tab asks for what the plugins offer when it shows, and again after one of them changed (`mcp.updated`). An icon is good for a day, as its server says, and is asked for again when a plugin of its machine changes. The one from before stays until the new one is there, also while the machine is away. A tab keeps the plugin and its page as the Swift app does, `plugin:{id}` and the type of the pane, so both apps open the same tabs.

## How an app shows in a chat

A tool of a plugin can return an app. The server notes it with the call (`_meta.codevisorExecution.apps`) and keeps it with the turn (`apps`), so it is there again after a restart. It stands under the work and over the words of the answer, as in the Swift app.

`apps/client/chat_apps` runs the pages. One opens once its row is in sight (`POST /v1/plugins/apps/{view}/token`) and goes on while somebody reads elsewhere in the chat. At most six run at once. The one that was out of sight for longest goes first: its app gets a moment to save what it has, its place keeps its height, and it opens anew when somebody comes back to it.

An app is 240 points tall until it says more, and then between 80 and 720. Under the title bar and the composer its picture shows, and the page itself only in the part that is clear, because nothing can be drawn over a native view. What floats over an app, such as the button to the end of the chat, cuts a hole into the view on a Mac, where the picture shows (`View.surface_that_stays`). On Windows the whole page is a picture meanwhile.

**The wheel** scrolls the chat also over an app. Only when what is under the pointer has more to show that way, such as a list in the app, it gets the wheel, and at its end the next turn is for the chat again. A small script in the frame of the app says what could scroll there. In the Swift app such a list only moves with its bar. Sideways always goes to the app.

**The keyboard** comes into an app with a click or with Tab, which goes to the first thing in it, or to the last with Shift. Behind the last thing Tab goes on in the chat. Escape belongs to the app first, for its menus. When the app has no use for it, it leads back to the message field.

**What an app can say to the client.** The app is in a sandboxed frame in a page of our server, which speaks the MCP Apps protocol with it and passes on what only the client can do: its size, links, messages for the chat, how it wants to show, whether it wants a frame, and that it is done. That page looks for the handler that the Swift app puts there (`window.webkit.messageHandlers.codevisorApp`). Ours puts one there too, in the page and not in its frames (`plugin_page/inbox.blood`), and asks it again and again for what came in (`webview`, `Command.Evaluate`). So an app can reach neither. Chromium has such a script only in time for the second page that it shows, so an app begins with an empty one, of which the client hears nothing.

All apps share one store, which is gone when Codevisor quits. Otherwise their pages are kept apart as the table says.

**An app has one page, which moves.** When an app asks for more room, its page goes on in a pane beside its chat, or in a tab after it where a split has no room (`apps/client/pages/flows/browser/apps.blood`). Nothing is loaded anew, so what somebody typed in it stays. Its place in the chat then says where it is and leads there. It comes back when the app asks for that or to be closed, or when its pane closes. Reopen and another device that opens the tab take the page out of the chat again. Each app is in one place at a time: whether the chat shows it follows from whether the workspace has a pane for it, so both survive a restart.

**Picture in picture** is a card over the chat of the app (`apps/client/chat_apps/card.blood`). It stays while somebody reads elsewhere in the chat, and each chat has room for one: the newest, which can also be the live view of computer use. Its handle and its cross stand over the page and not on it, because nothing can be drawn over a native view. The handle drags it into a corner and has the menu, and its edges make it wider. Its height is that of the app. An app that wants to be closed there goes back into the chat.

What pages of plugins stored in the Swift app stays in its WebKit folder. Chromium can't read it, so a page starts there as on its first day. Only plugins that somebody made themselves have pages.

## Left

- [x] (L) Choose a plugin in New Tab and open its page on the right machine, including after restarting the app.
- [x] (S) See the plugin's own icon in New Tab, on its tab and in the sidebar, for a light and a dark app.
- [x] (S) See the new icon of a plugin after an update changed it, also in the settings.
- [x] (S) See a plugin's page light or dark as the app is, also when that changes while it is open.
- [x] (S) Open the page of a plugin beside a bot, also after a restart.
- [x] (S) Open the tab of an app that the Swift app opened from a chat, beside a chat or a bot. It comes from the machine of the tab, or from the one that the tab names.
- [x] (L) Use an app returned by a tool inside chat and see it update while the agent works.
- [x] (S) Let an app write into the chat in its own name, also while the machine is away.
- [ ] (S) Use an app in the conversation with a bot, where it stands like one of its messages.
- [x] (M) Move the same app beside chat or into a tab and bring it back without losing its state.
- [x] (M) Move the same app into picture in picture and bring it back with Show Here without losing its state.
- [x] (M) Follow links inside the page and open outside web or mail links in the right app, with unsupported destinations blocked.
- [x] (L) Watch live browser activity, refresh it and keep a still picture when the machine goes offline. Apps that an agent uses show already: see [computer use](computer-use.md).
- [x] (M) Drag, resize, pin or reset a preview, move it between chat and a tab, and close it without losing typing focus.
- [ ] (M) See whether an app moved, was hidden or closed, expired or was uninstalled and reopen it only when available.
- [x] (M) Retry failed loads and recover from missing plugin details or invalid addresses without old updates replacing the current view.
