# The keyboard

Everything in the window can be reached and used without a mouse. One sentence explains it to a person:

> **Arrows move inside a thing, Tab goes to the next thing, Return goes in, and Escape goes out.**

## Where the keyboard is

The keyboard is always in one **region**, and a window never loses it. In `client.window` that is one enum, `Region`:

| Region      | What is in it                                                          | Where the keyboard goes first                                  |
| ----------- | ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| `Toolbar`   | The buttons over the window                                            | The first button                                               |
| `Sidebar`   | The list of workspaces, with their tabs under them                     | The row of what is open                                        |
| `Page`      | The panes of the selected tab. Each split is a small region of its own | The main control of the pane: the composer, the text, the rows |
| `Inspector` | Its sections, and what the selected one shows                          | The list of the section                                        |

Over the regions lie **layers**: a menu, the palette, a sheet, a popover, a drawer. A layer takes the keyboard when it opens, and nothing under it hears a key. When it closes, the keyboard goes back to the control that had it, with the same selection.

The settings have a window of their own, and each window remembers where its keyboard was. Escape leads out of a search there and up to the page above, and ⌘W closes them.

## What each key does

| Key                           | In a list: sidebar, files, changes                                                                  | On buttons and forms         | In text                                    | In a terminal or a web page |
| ----------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------------------ | --------------------------- |
| ↑ ↓                           | The row before or after. In the sidebar it shows at once                                            | The nearest control that way | Moves the caret                            | Its own                     |
| ← →                           | Folds and unfolds, to the parent and the first child                                                | The same, sideways           | Moves the caret                            | Its own                     |
| Home, End, Page Up, Page Down | The ends, and a page                                                                                | –                            | Moves the caret                            | Its own                     |
| Letters                       | The row that starts with them                                                                       | –                            | Types                                      | Its own                     |
| Space                         | Does it and stays: selects, folds, previews a file                                                  | Presses                      | Types                                      | Its own                     |
| Return                        | **Goes in:** opens it, and the keyboard goes along. In files it renames, as in Finder, and ⌘↓ opens | Presses                      | A new line, or sends                       | Its own                     |
| ⌃Return, ⇧F10                 | The menu of the row, as with a right click                                                          | The menu of the control      | The menu of the text                       | Its own                     |
| Tab, ⇧Tab                     | The next thing. A list is one stop                                                                  | The next control             | The next control. Types a tab in an editor | Its own                     |
| Escape                        | **Goes out**                                                                                        | Goes out                     | Goes out                                   | Its own                     |

On Linux the menu key does what ⇧F10 does.

**Escape takes one step at a time**, and only the first of these that there is:

1. It ends what was just begun: a drag, letters of an input method, suggestions, an edit.
2. It closes the top layer.
3. It closes a part of the pane that was opened for a moment, such as the find bar.
4. From the toolbar, the sidebar and the inspector it goes back to the page.

In the page there is no further out. There Escape belongs to the pane, for instance to stop an agent.

An app in a chat has Escape first, as a page does. When it has no use for it, Escape goes back to the message field, and only the next one stops the agent. Tab goes through the app and on to what comes after it.

The live view of an app that an agent uses is a control of its chat. Return shows that app, + and − change its size, its menu moves it, and Escape closes it.

## Between regions

| What                                                                                                          | Mac             | Windows and Linux                     |
| ------------------------------------------------------------------------------------------------------------- | --------------- | ------------------------------------- |
| Next and previous region, in the order of the table above. Works everywhere, also in an editor and a terminal | F6, ⇧F6         | F6, Shift+F6                          |
| The split or the region on that side                                                                          | ⌃⌘← ⌃⌘→ ⌃⌘↑ ⌃⌘↓ | Alt+Shift+← → ↑ ↓                     |
| The split after and before                                                                                    | ⌥⌘] ⌥⌘[         | Alt+Page Down, Alt+Page Up            |
| The row after and before in the sidebar. While it is hidden, the tab                                          | ⇧⌘] ⇧⌘[         | Ctrl+Shift+] and [                    |
| The workspace after and before                                                                                | ⌥⌘↓ ⌥⌘↑         | Alt+↓ ↑, in a terminal Ctrl+Shift+↓ ↑ |
| The tab after and before                                                                                      | ⌃⇥ ⌃⇧⇥          | Ctrl+Tab, Ctrl+Shift+Tab              |
| Back and forward through what was open                                                                        | ⌘[ ⌘]           | Alt+← →, also Ctrl+[ ] but in a shell |
| Bots and Code                                                                                                 | ⌥⌘← ⌥⌘→         | Alt+Shift+1, Alt+Shift+2              |
| Select Tab 1–9 in this workspace. Nine selects the last tab.                                                  | ⌘1–9            | Ctrl+1–9, Ctrl+Shift+1–9 in a shell   |
| New Tab                                                                                                       | ⌘T              | Ctrl+T, Ctrl+Shift+T in a shell       |
| Close the focused split or its tab                                                                            | ⌘W              | Ctrl+W, Ctrl+Shift+W in a shell       |
| Close Tab including its splits                                                                                | Command palette | Command palette                       |
| Reopen Closed Pane                                                                                            | ⇧⌘T             | Ctrl+Shift+R                          |
| Split Right                                                                                                   | ⌘D              | Ctrl+D, Ctrl+Shift+E in a shell       |
| Split Down                                                                                                    | ⇧⌘D             | Ctrl+Shift+D                          |
| Split Left or Split Up                                                                                        | Command palette | Command palette                       |
| Mute Call and Unmute Call, while one is live                                                                  | ⇧⌘M             | Ctrl+Shift+M                          |
| End Call, which has no key so that nobody ends one by accident                                                | Command palette | Command palette                       |

A command that shows something also moves there: a new tab, a split, a file from the palette, Find. One that starts something goes to the main control, whatever had the keyboard there before: New Chat goes to the message, also from its own page, and a new bot to the message for it. Toggle Sidebar and Toggle Inspector only show and hide, except that a drawer is a layer and takes the keyboard.

Letters that are typed while a button has the keyboard go to the message, and the keyboard goes along: to the message of the same split, or else of the one that was used last. So somebody can choose a model and write on. Space and Return still press the button. Files and terminals don't take letters this way, as a stray one does harm there.

A click works as the keyboard does. On a workspace, a tab or a file it goes in, so that a person can type at once.

## What is remembered

- Every region, split, tab and workspace knows what in it last had the keyboard, and gives it back. If that is gone, its main control gets it.
- When what has the keyboard goes away, it moves to the neighbor in a list, or else to the main control of the same region. When the region goes away, such as a hidden sidebar, it moves to the page.
- Going to another workspace with a shortcut leaves the keyboard in the kind of region where it was.

## How it looks

What has the keyboard shows it **only after a key moved it there**. A click takes the ring away again.

| What                            | With the keyboard               | Without                  |
| ------------------------------- | ------------------------------- | ------------------------ |
| A control                       | The focus ring of the system    | Nothing                  |
| A list                          | The selected row has the accent | The selected row is gray |
| Text                            | The caret                       | Its selection is gray    |
| A split, when there are several | The title is darker             | The title is lighter     |

The engine and the kit draw all of this. A pane never draws a ring of its own.

## When you build a pane

1. **Say which control is the main one** with `v.main_stop()` right after it. That is all it takes to be reached and remembered. While your pane loads it has the keyboard without a control, and the first one that shows gets it. Don't keep an id to give the keyboard back to.
2. **Move the keyboard only when a person did something that leads there.** Never because something loaded or an agent said something.
3. **What is a command goes into the one list,** `Command` in `window/commands.blood`, with the place where it counts. Bind a key yourself only for what the focused control does, with `v.on_key`, and only without ⌘ or ⌃.
4. **Let Escape pass** when there is nothing of yours to end or to close.
5. **Put `v.arrow_keys()` on a group of controls,** such as a form or a row of buttons, and arrows move between them. Lists of `kit.list`, `kit.tree` and `kit.navigation` do it already.
6. **An editor or a terminal keeps Tab and Escape,** and never F6 or a key with ⌘ that it doesn't need itself. A terminal whose program has ended gives them back, and Return starts another. A question of the terminal, such as whether to paste several lines, has the keyboard until it is answered.
7. **Everything has a name** that a screen reader says, and that doesn't only repeat its icon. `apps/client/window/tests/keyboard_tests.blood` walks through the whole window by keyboard. It fails for what can't be reached, for what has no name, for two buttons with the same one, such as “Close” for each of several tabs, and for words that a control says once more: give a `form_row` whose control has its title `is_read_by_control`, and its detail to the control with `kit.explained` or `TextField.help`. Add your pane to its `Scenery`. A name is not yet heard: [VOICEOVER.md](VOICEOVER.md) has the path to listen to before a release, and what VoiceOver does with what we give it.

## One state for each thing

| What can only be one of several                                         | Its enum                                              |
| ----------------------------------------------------------------------- | ----------------------------------------------------- |
| The region with the keyboard                                            | `window.Region`                                       |
| The sidebar or the inspector: hidden, beside the page, a drawer over it | `panes.Placement`                                     |
| A layer: closed, opening, or shown with what had the keyboard before    | its `Stage` in the kit, such as `CommandPaletteStage` |
| Where a shortcut counts                                                 | `window.Place`                                        |

Which control has the keyboard is known to the engine alone. Nobody keeps a copy, and nobody keeps a `has_focus: bool`.

## Shortcuts

`Command` is the only list. The menu bar, the palette, the tooltips and the settings read it, and a command that can't run now is off in the menu and missing in the palette.

- **The palette** has each command once, in the order, the section and with the icon of `palette_commands` in `window/flows/palette.blood`. A test fails for a new command that isn't there. Below the commands come bots and workspaces. Chats, tabs, files and settings show when somebody types. What is found as it was typed hides guesses, and what somebody uses often comes first. `client.palette` ranks them, and `State.go` takes the keyboard along to where they lead.
- **The page of shortcuts** in the settings has the same groups, in `window/flows/navigation/shortcuts.blood`, with a note for a command whose name doesn't say where it counts. Keys of a control, such as Return in the message field, are listed there too, but can't be changed.
- **Tab gets to every control,** whatever “Keyboard navigation” in the settings of macOS says, so the client doesn't offer to turn that on as the Swift app does.
- **Names of keys** are those of the Mac in the code: `cmd` is ⌘, and Ctrl on Windows and Linux. What has other keys there is in `pc_keys`, beside `mac_keys`, and so are those for a terminal, whose program gets Ctrl with a letter. Ctrl+Alt types signs on many of those keyboards, so nothing uses it with a sign.
- **The closer place wins.** A key that means something in a terminal means that there, and its usual command is still in the menu, in the palette and, for the palette itself, on ⇧⌘P.
- **Keyboard layouts.** A shortcut with a letter goes by the letter that the key types. One with a sign that the layout types only with Shift or ⌥, or not at all, has another key there, and labels, menus and the page of shortcuts show that one: `[` and `]` are Ö and Ä in Germany and ^ and $ in France, and `=` is +, where that has a key. Digits are on the keys that they are printed on, so ⌘1 needs no Shift in France. What a person records is saved as an American keyboard has it, and so stays right with another one. `ui/key_layout.blood` has the rule, and the systems only say what each key types. `MISO_KEYBOARD=German ./b drive start --samples` shows a window for such a keyboard.
- **A person's own keys** win over all of these in the same place.

The same keys with several meanings, and who gets them:

| Keys        | Where                      | What they do                                                                          |
| ----------- | -------------------------- | ------------------------------------------------------------------------------------- |
| ⌘K          | Everywhere                 | The palette                                                                           |
|             | Terminal                   | Clears it. ⇧⌘P opens the palette                                                      |
|             | Simulator                  | Its keyboard. ⇧⌘P opens the palette                                                   |
| ⌘W          | Everywhere                 | Closes the top layer that isn't a menu, else the split, else the tab, else the window |
| ⌘L          | Chat, with a selection     | Adds it to the chat                                                                   |
|             | Browser                    | The address                                                                           |
| ⌘S          | Editor                     | Saves                                                                                 |
|             | Simulator                  | Takes a screenshot                                                                    |
| ⌘F, ⌘G, ⇧⌘G | The pane with the keyboard | Find there, next, previous                                                            |
| ⌘[ ⌘]       | Everywhere                 | Back and forward through what was open                                                |
| ⇧⌘[ ⇧⌘]     | The sidebar shows          | The row before and after                                                              |
|             | It is hidden               | The tab before and after                                                              |
| ⌥⌘← ⌥⌘→     | Everywhere                 | Bots and Code. Alt+Shift+1 and 2 on a PC, where GNOME changes its workspace with them |
| Ctrl+[ ]    | A terminal on a PC         | Escape, and a jump in editors. Alt+← and → go back and forward there                  |
| ⌘← ⌘→       | Simulator                  | Turns it. In text they move the caret                                                 |
