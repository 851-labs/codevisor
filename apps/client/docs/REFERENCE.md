# The Swift app is the reference

People who switch from the Swift app must recognise every screen, with at least the same features and details. So an area is done when it matches its picture of the Swift app, in light and in dark. The comparison goes into the pull request.

```sh
./b compare --list              # the pictures of the Swift app that there are
./b compare chat-done --light   # the Swift app at the left, this client at the right
./b compare chat-done --places  # and a list of the words and controls that stand somewhere else
```

It fetches the pictures, draws this client without a window on the same made-up data, and writes three files to `build/compare`:

| File                              | What it shows                                                  |
| --------------------------------- | -------------------------------------------------------------- |
| `chat-done-light.png`             | both beside each other. This one goes into the pull request    |
| `chat-done-light-over.png`        | one over the other. What isn't in the same place has two edges |
| `chat-done-light-differences.png` | everything that isn't the same, in red                         |

`--places` finds each line of words and each control of the Swift app in our picture, and prints what stands somewhere else there, such as `305,274  281x7  1 higher`. Start with that list: a line that is a point off shows on the whole screen as red.

It also prints how much of the picture differs. Use the number to see whether a change brings you closer, not as a goal: a moved row makes all below it differ. [PAIRS.md](PAIRS.md) has the numbers of all pairs.

## Two looks, and which macOS a picture comes from

The Swift app has two looks, because macOS draws its frame. Our client has both. `SystemStyle` in `packages/blood/ui/look.blood` is decided once, from the version of macOS at the start. Linux and Windows have the look of macOS 27.

|                                 | macOS 26                                                           | macOS 27                             |
| ------------------------------- | ------------------------------------------------------------------ | ------------------------------------ |
| Sidebar                         | a panel of glass with round corners, 8 points in                   | flat, out to the edge of the window  |
| Inspector                       | glass out to the edge, with a dark and a light line before it      | flat, out to the edge                |
| Glass                           | no outline, light all around it, and a wide shadow under it        | a gray outline, and light from above |
| Tabs and buttons on the sidebar | no capsule, and the chosen one is gray                             | in a capsule of glass                |
| Title bar over a chat           | no line: the chat goes on under it and fades out                   | the chat ends at it, with a line     |
| Quiet words on glass            | stronger                                                           | weaker                               |
| Sheets                          | rounder, with a shadow, and a main button that is off is pale blue | no shadow, and that button is gray   |

**The pictures of `./b compare` come from macOS 27.0.** Those of `./b compare --macos-26` come from macOS 26.6: chats, bots, the palette, a sheet, the sidebar, the inspector and the pages of the settings. They are smaller, because that screen was, so the settings end below their first 690 points. That Mac always showed its scroll bars, and `--macos-26` draws ours with them too. Both commands draw our client in the look that belongs to the pictures, whatever your Mac has. Before you compare with a picture that somebody took of a screen, ask which macOS it shows.

```sh
./b compare --macos-26             # every picture of macOS 26
./b compare --macos-26 --inactive  # the window while somebody works in another app
```

A part of the kit asks what differs, and not for the version: `p.floats_sidebar()`, `p.goes_under_title()`, `p.sheet_radius()`. To see the other look in a running client, start it with `MISO_LOOK=macos-26`.

The pictures show an active window without the tint of the desktop, and `./b compare` draws ours without it too. `scripts/reference/README.md` says how to take one that is inactive or over a colorful desktop.

## Measure, don't guess

The pictures have one pixel for each point, so measure places, heights and colors in them. For what a picture can't say, such as a font's weight or a spring, read the Swift code of the view. Put what more than one area needs into `packages/blood/kit`.

### Reading the Files and Changes pairs

Both comparisons include the entire 1280 × 820 window. Check the regions separately with the same 12-level channel threshold before moving rows to lower the score.

- In `pane-tree`, the Files inspector starts at x = 1020. It accounts for 0.92 percentage points in each theme. The rest of the 4.9% light and 5.1% dark difference is in the sidebar, conversation and window frame. The search field, upload control and Git colors described below stay visible. The Swift sample opens two media tabs only for its pane scenes, so this comparison uses `--world panes`.
- In `pane-changes`, the review column runs from x = 270 to x = 1020. It accounts for 1.41 percentage points in light and 1.44 in dark. The rest of the 3.8% and 3.4% difference comes from the sidebar and inspector. The code and number baselines align. Text weight, syntax colors and the shared toolbar still differ. The repeated text in the large addition makes small differences in letter rendering visible on every line.

## When your screen isn't there yet

- `apps/client/reference.json` says what to do in this client to get to each picture, in the words of `./b drive do`. Add the steps of yours there.
- For a menu item use `{ "menu": "Edit…", "index": 1 }`. Give its visible label and its one-based number. For an item in a submenu give both labels, as in `["Grouping", "Machine"]`, and count the items of submenus too, but not the submenus. The runner checks the open menu and uses the number for a native menu or the label for a Blood menu.
- The made-up data is the same on both sides: `apps/client/samples` here, and `scripts/reference/world.mjs` for the Swift app. Change both, so that each pair shows the same chat.
- If the Swift app has no picture of your screen or state, ask the agent "Pictures of the Swift app to compare with", which owns them. Those that several areas wait for come first. The shared look, such as the frame, the tabs and the cards, is with client-look. `scripts/reference/README.md` says how they are made.

## A real window on the Mac

Without a window there are no traffic lights, and nothing of the desktop comes through. Take a picture of the real window at 1280 by 820 points and give it to the command:

```sh
./b compare chat-done --light --picture window.png
```

## Differences that we want

Only what is listed here may look different. Add a line with the reason when you decide on one.

On Windows and Linux, use the same Swift pictures to check layout, sizes and order in both themes. If a picture is missing, read sizes and colors from the view too.

| Where             | Difference                                                                                                                                                         | Reason                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Without a window  | no traffic lights and no round corners of the window                                                                                                               | macOS draws them                                                                                                |
| Icons             | Shapes can differ. Keep size and visual weight.                                                                                                                    | SF Symbols are for Apple’s systems only. Ours run on all three.                                                 |
| Windows fonts     | Letter shapes and ink can differ. Keep line heights and spacing.                                                                                                   | DirectWrite draws Inter and JetBrains Mono.                                                                     |
| Windows title bar | Minimize, maximize or restore, and close sit at the top right.                                                                                                     | Windows users expect them there and use maximize for Snap Layouts.                                              |
| Windows glass     | Blur and tint can differ within the same bounds.                                                                                                                   | Windows and macOS blend the backdrop differently.                                                               |
| Linux fonts       | Letter shapes and ink can differ. Keep line heights and spacing.                                                                                                   | FreeType draws Inter and JetBrains Mono.                                                                        |
| Linux emoji       | The drawings differ. Keep their size.                                                                                                                              | The desktop's own font draws them, mostly Noto.                                                                 |
| Linux title bar   | The buttons are where the desktop has them, mostly at the right.                                                                                                   | People choose their side and number for all apps at once.                                                       |
| Cards             | The reason is gray. The newest card is on top, and more than three wait for room.                                                                                  | Pale red on pink is hard to read, and no message is lost.                                                       |
| Cards             | The ten seconds run only while the window is in front. “Couldn’t Save Your Data” stays and has Try Again.                                                          | Nobody misses what went wrong while they were in another app.                                                   |
| New post, reply   | They look like X’s compose window: large words on the sheet, no title, a cross to close.                                                                           | The Swift app gets the same look with #2752.                                                                    |
| Settings list     | Appearance stands after Shortcuts, so the pages under it are one row lower.                                                                                        | The Swift app has nowhere to choose light or dark.                                                              |
| Developer         | The version of the app is under the update channel, so what follows is one row lower.                                                                              | The Swift app says it only in its About window.                                                                 |
| Machines          | The line under a name says the system too, as in “Codevisor Cloud · Linux”.                                                                                        | The icon is chosen by the person, so it doesn’t say it.                                                         |
| Menu bar mode     | The switch counts at once, without a question about restarting.                                                                                                    | The app doesn’t have to start anew for it.                                                                      |
| Quit              | The question names websites where changes may be lost, also when it is switched off.                                                                               | The Swift app closes such pages without a word.                                                                 |
| Screen sharing    | The details hang from their button. The keys of the other Mac are there.                                                                                           | Swift's sample has no connection and hangs them from the picture.                                               |
| Desktop split     | Its controls are in the pane, also while the other side has the keyboard.                                                                                          | Swift has them in the toolbar, and only with the keyboard there.                                                |
| Desktop           | Who loses control of a Linux desktop to another person leaves it to them.                                                                                          | Swift asks for it again at once, and two people fight over it.                                                  |
| Full Disk Access  | The small window goes once its piece is in the list.                                                                                                               | On a small screen it would lie over the password question.                                                      |
| Missing Git       | The sheet has “Install Git” (winget on Windows, the package-manager line to copy on Linux, else the download page) and “Not Now”, which opens the app without Git. | The Swift app’s sheet can’t be closed and leaves no way to install; New Chat, settings and sign-in need no Git. |
| Place of a model  | “Checking sign-in…” while the machine finds out who is signed in, then the model or the sign-in.                                                                   | The Swift app says “Select a model” with nothing to select.                                                     |
| Slow agents       | “Codex is slow to answer” while it is asked again, and “doesn’t answer” with Retry only after that.                                                                | The Swift app asks again too, but doesn’t say what takes so long.                                               |
| Plugin page       | A page that fails says “Couldn’t load this plugin’s page” with Try Again, and has the keyboard.                                                                    | The words and the button are those of web pages.                                                                |
| Plugin page       | The old `window.codevisor` is gone. Pages speak the MCP Apps protocol, as the plugin guide says.                                                                   | It told a page the folder of the workspace, and no guide names it.                                              |
| App in a chat     | What went wrong is said in the words of a plugin’s page in a tab, such as “The link … has expired.”                                                                | Both are the same page, so they say the same.                                                                   |

A message whose machine is away says "Waiting to send" and goes out when the machine is back. The Swift app gives up after 30 seconds with "Not Delivered", and the person has to send it again.

The feed says above its first post which machines can't be reached. In the Swift app their posts are missing without a word.

An answer that stopped because Codevisor restarted says so and offers Retry. The Swift app shows nothing under it, so it looks as if the agent had finished. A usage limit that the chat has gone on from shows what the provider said, without buttons, because “Won’t resume automatically” would stand above the answer that did.

Connection Details keeps the Swift card order and 300-point panel. Use an opaque surface for contrast over bright video, and tighter rows to fit a 480-point viewer. Separate skipped pictures from missing tiles and show the key-to-picture delay so the viewer can distinguish presentation delays from network loss.

The list of pages in Settings has a magnifier at its top that opens a field, where the Swift app has none. Typing in the list does the same. There are more than a hundred rows, and people look for one by its name. The list has an Appearance page after Shortcuts, because the Swift app follows the system and has nowhere to choose. Once somebody moves in the list with the arrow keys, the page that shows is marked in the accent color, as in every list that has the keyboard. With the pointer it is gray, as in the Swift app.

The card of an iPhone app that an agent built shows our phone, and not the icon of that app. It stays in a chat after somebody switches iOS Distribution off, where the Swift app hides it. Otherwise the answer would speak about a card that isn't there.

The search of Settings finds plugins by their names, and its key can be changed under Shortcuts like any other.

Settings › Sandboxes says why something failed on the page itself, with Try Again, where the Swift app shows an alert. A reason such as the id of a machine has to stay readable while somebody looks for it at the provider. Advanced is a row that opens, as its fields are rows too.

The inspector keeps task output inline so the chat stays visible. Copy Link has its own tab stop so keyboard users can copy a destination without opening a context menu. Machine calls the elapsed wait **Response** because it includes scheduling and server work. Harness keeps a successful card visible alongside a failed one so people can read the available measurements while retrying.

Files uses the same first row and 23-point spacing as Swift. Search and upload stay at the bottom so they don’t push files down. The blue folder is our own drawing, because the Swift app shows the one of macOS. Git colors and letters identify changes even when a folder is closed or someone can’t distinguish the colors.

The voice pill starts above the composer so it leaves the input free. Its saved position is relative to the window so resizing keeps the controls in reach. Captions sit beside the call, above the pill when there is room.

Voice settings keeps a secure replacement field available with a saved key. People can replace a key in one save without first removing the working one.

The Bots list opens the last bot, or the first active bot on a new installation with bots, so the keyboard can go straight to a conversation. An unread preview has more weight, and a closed group keeps its arrow and count. A waiting bot distinguishes input from approval. The list uses Swift’s short failure message. Open the conversation for the reason. Bots of a machine that is away are paler, where the Swift app shows them as if they could answer.

⌘K has the same panel, groups and names as in the Swift app, and finds more: chats, tabs, files and settings, also with a typing mistake. Without a search it also lists New Project, Keyboard Shortcuts, and the commands for tabs, splits and moving around that run now, so people can learn their keys there. In the Swift picture they are missing because its window had no keyboard focus. The magnifier, the headings and the icons are our own drawings.

Computer Use asks for its permissions without opening System Settings over macOS's own question, which the Swift app does after two seconds. The sheet also says that System Settings asks for an administrator’s password or Touch ID, as long as one of the two is missing. The live view says why when the picture breaks off, where the Swift app's goes without a word. With the keyboard, Return on it shows the app, and + and − change its size, because its edges can't be dragged. For an agent on another computer a click anywhere on the picture opens that desktop, and not only on the button in the middle.

Settings opens 720 points high the first time, and not 560. At 560 the permissions on General end below the window, and somebody who looks for why Computer Use doesn't work has to guess that they are there. It can be made as small as in the Swift app. Menu bar mode begins at once without a restart, so its question says that instead. Developer shows the version of the app, which the Swift app has only in its About window.

Settings → Shortcuts has the groups, names and notes of the Swift app. There it only shows keys. Here each command has a field that records others, so commands without keys are listed too, and so are those for files and changes. The field only shows while the pointer is over the row or the keyboard is there. Until then the keys are on a small cap, as in the Swift app.
