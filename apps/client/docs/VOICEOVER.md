# Listening to the client

Before a release somebody goes through a morning's work by ear. It takes about fifteen minutes. The first time, the sidebar said "table row, empty cell, Pin, Archive" and never the name of a chat, no answer was read, and every line of a file was "end of text", while every test was green and the tree looked right.

## Start

1. `./b client --samples` opens a window with made-up chats. Nothing in it is real, so press anything.
2. ⌘F5 turns VoiceOver on. Leave its lesson with Escape the first time.
3. ⌃⌥⌘F10 shows its caption panel. What it says stands there in writing, also in a picture.

⌃⌥ with an arrow moves VoiceOver's cursor, ⌃⌥⇧↓ goes into a list or a group and ⌃⌥⇧↑ out of it. All other keys are ours and work as always. ⌃ alone keeps it quiet.

## The path

| Do this                                                           | You have to hear                                                                                                                                                                                                                               |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open the window, then ⌘N                                          | The window, then “Message, Do something, edit text”                                                                                                                                                                                            |
| ⇧Tab twice to the list of chats, then ↓ a few times               | “Workspaces, table, Row 1 of 15 New Chat, selected”, then each chat with its state: “Cache prompt prefixes between runs, working”, “Add skin tones to the picker, unread”. Not its Pin and Archive each time                                   |
| Return on “Add skin tones to the picker”                          | The message field of that chat                                                                                                                                                                                                                 |
| ⌃⌥← from there, then ⌃⌥⇧↓ twice                                   | “Conversation, group”, “Messages, group, 14 items”, “Answer”                                                                                                                                                                                   |
| ⌃⌥← until it stays                                                | Back to the first message: “Copy code, button”, “The choice is kept in settings.json, for each person.”, “Answer: Every hand and face …”, “Worked for 1m 12s, collapsed, button”, “You: Let people pick a skin tone …”. The chat scrolls along |
| ⌃⌥→ to the end                                                    | The same parts the other way, with “Code: export function …”, the buttons, “You: Does search find the variants too?” and each row of the table. Nothing is skipped                                                                             |
| ⌃⌥→ to a long block of code, then ⌃⌥⇧↓, ⌃⌥→ a few times, and ⌃⌥⇧↑ | “Code, python, 24 lines, group”, which one more step leaves behind. Inside it each line, and the chat scrolls along                                                                                                                            |
| ⌃⌥U in a long chat, ←/→ to Headings, Links or Messages, ↓, Return | The name of the list, “Part 17”, and then that heading, however far away it is. ⌃⌥→ goes on from there                                                                                                                                         |
| Step back while an answer is being written                        | Each element once. The page stays where the cursor is, and nobody hears “not responding”                                                                                                                                                       |
| ⌘N, type a few words, delete one letter                           | The letters and words                                                                                                                                                                                                                          |
| ⌘K, type “flag”, ↓, ↑                                             | The result that is chosen and its place: “Fix search for flag emoji, emojis · This Mac, 1 of 2”                                                                                                                                                |
| Return                                                            | The message field, then “Question with 4 choices: How should search find a flag?”                                                                                                                                                              |
| ↓, ↓, Return                                                      | “By country code, 2 of 4”, “Both, 3 of 4”, “Answer sent”                                                                                                                                                                                       |
| ⌘K, “New Project”, Return                                         | “Add project on This Mac, button”, then “Add Project, dialog”                                                                                                                                                                                  |
| Escape, ⌘K, “picker.ts”, Return, ↓                                | “src/picker.ts, edit text”, its first line, and then each line                                                                                                                                                                                 |
| ⌘K, “Terminal”, Return                                            | “Terminal, edit text”, and the line with the cursor. ⌘K clears the terminal there, so go on with the next step                                                                                                                                 |
| ⌘, and Tab through the page                                       | “Settings, table, Row 5 of 13 General, selected”, then each setting once with its state: “Open at login, on, switch”                                                                                                                           |
| Type in the list of settings, then ↓                              | The result that is chosen                                                                                                                                                                                                                      |

Turn the caption panel off with ⌃⌥⌘F10 and VoiceOver with ⌘F5, and look that it is off.

When something is silent, repeat the step in the Swift app. It reads chats and answers well, as texts and buttons one after another. It says nothing while the arrows go through ⌘K, and its message field has no name.

## What VoiceOver does with what we give it

- Of a row in a table it says what is **in** the cell, and never the cell's own name.
- It takes a row's index as the place among the rows that it gets, which are only the drawn ones.
- It walks a group element by element, in the order of `accessibilityChildrenInNavigationOrder`. Without that it goes by where things are, and the list of a chat also lies under the message field.
- Of a list that draws only what is in view it gets no more than that. It sets the focus on whatever its cursor reaches, also on a text, and the list scrolls by that. At the last thing that is drawn it says the same again with every step and stays there. So the next element has to be there before its cursor is, however tall the one under it is.
- It sets the focus only on what also tells whether it has it (`isAccessibilityFocused`). Without that it reads a text and the list never hears that the cursor is there.
- Who goes into a group begins with its first element. What is out of sight comes into the tree only once the cursor is in the chat, or one would begin far above the window.
- It asks dozens of things for each step, one after the other, and the app answers only while it waits for events. While something moves it hardly waits, so it gives who asks up to 8 ms more in each frame (`ui_mac_a11y_answer`). Before that VoiceOver lost steps and said “not responding” while an agent wrote.
- ⌃⌥⌘H and ⌃⌥⌘L say “Heading not found” and “Link not found” in the client, also with one in the tree. The rotor has them (⌃⌥U).
- ⌃⌥Page Up and ⌃⌥Page Down do nothing on macOS 27, in TextEdit neither. The keys without ⌃⌥ turn pages.
- It keeps quiet about a row that is chosen while the keyboard is in a text field, and about a dialog inside the window. We announce both.
- It drops an announcement that comes right before or together with a new focus. One that comes a moment later is said after it.

`packages/blood/docs/ENGINE.md` says under Accessibility where each of these is done.

## What the tests hold

`apps/client/window/tests/spoken_tests.blood` gives the trees of the real window to the real host of the Mac and reads them by the rules above (`packages/blood/ui/mac/listen_mac.m`). It fails when a chat, an answer, a line of a file, a result of ⌘K, a sheet or a question says nothing, or only its buttons, and when anything in the walk of the whole window is silent. When listening shows a new rule, put it into `listen_mac.m` first, see the test fail, and then repair it.

They can't hear the order in which VoiceOver says things, what it cuts short, or whether it is pleasant to listen to. That is what the path is for.

Narrator has its checks in [WINDOWS.md](../../../packages/blood/docs/WINDOWS.md), and how to write down what Orca says is in [TOOLS.md](../../../packages/blood/docs/TOOLS.md).
