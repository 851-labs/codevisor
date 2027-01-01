# Listening to the client

Before a release somebody goes through a morning's work by ear. It takes about fifteen minutes. The first time, the sidebar said "table row, empty cell, Pin, Archive" and never the name of a chat, no answer was read, and every line of a file was "end of text", while every test was green and the tree looked right.

## Start

1. `./b client --samples` opens a window with made-up chats. Nothing in it is real, so press anything.
2. ⌘F5 turns VoiceOver on. Leave its lesson with Escape the first time.
3. ⌃⌥⌘F10 shows its caption panel. What it says stands there in writing, also in a picture.

⌃⌥ with an arrow moves VoiceOver's cursor, ⌃⌥⇧↓ goes into a list or a group and ⌃⌥⇧↑ out of it. All other keys are ours and work as always. ⌃ alone keeps it quiet.

## The path

| Do this                                       | You have to hear                                                                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open the window                               | The window, and the message field: "Message, Do something, edit text"                                                                                                         |
| ⇧Tab to the list of chats, then ↓ a few times | Each chat with its state: "Add skin tones to the picker, unread". Not its Pin and Archive each time                                                                           |
| Return on it                                  | The message field of that chat                                                                                                                                                |
| ⌃⌥← from there, again and again               | The answer from its end to its start: each paragraph, list item, "Code: …", each row of a table, and the buttons between them. The chat scrolls along, and nothing is skipped |
| ⌃⌥→ back to the end                           | The same parts in the other direction                                                                                                                                         |
| Type a few words, delete one, then Return     | The letters and words, and the message field again                                                                                                                            |
| ⌘K, type "flag", ↓, ↑                         | The result that is chosen, and its place: "Fix search for flag emoji, emojis · This Mac, 1 of 5"                                                                              |
| Return                                        | "Question with 4 choices: How should search find a flag?"                                                                                                                     |
| ↓, ↓, Return                                  | "By country code, 2 of 4" and so on                                                                                                                                           |
| ⌘K, "New Project", Return                     | "Add Project, dialog", then its first button                                                                                                                                  |
| Escape, ⌘K, "picker.ts", Return, ↓, ↓         | The name of the file, and then each line                                                                                                                                      |
| ⌘K, "Terminal", Return                        | "Terminal", and the line with the cursor                                                                                                                                      |
| ⌘, and Tab through the page                   | Each setting once, with its state: "Open at login, on, switch"                                                                                                                |
| Type in the list of settings, then ↓          | The result that is chosen                                                                                                                                                     |

Turn the caption panel off with ⌃⌥⌘F10 and VoiceOver with ⌘F5, and look that it is off.

When something is silent, repeat the step in the Swift app. It reads chats and answers well. It says nothing while the arrows go through ⌘K, and its message field has no name.

## What VoiceOver does with what we give it

- Of a row in a table it says what is **in** the cell, and never the cell's own name.
- It takes a row's index as the place among the rows that it gets, which are only the drawn ones.
- It walks a group element by element. Of a list that draws only what is in view it gets no more than that, so the list has to scroll as the cursor comes near the edge.
- It keeps quiet about a row that is chosen while the keyboard is in a text field, and about a dialog inside the window. We announce both.

`packages/blood/docs/ENGINE.md` says under Accessibility where each of these is done.

## What the tests hold

`apps/client/window/tests/spoken_tests.blood` gives the trees of the real window to the real host of the Mac and reads them by the rules above (`packages/blood/ui/mac/listen_mac.m`). It fails when a chat, an answer, a line of a file, a result of ⌘K, a sheet or a question says nothing, or only its buttons, and when anything in the walk of the whole window is silent. When listening shows a new rule, put it into `listen_mac.m` first, see the test fail, and then repair it.

They can't hear the order in which VoiceOver says things, what it cuts short, or whether it is pleasant to listen to. That is what the path is for.

Narrator has its checks in [WINDOWS.md](../../../packages/blood/docs/WINDOWS.md), and how to write down what Orca says is in [TOOLS.md](../../../packages/blood/docs/TOOLS.md).
