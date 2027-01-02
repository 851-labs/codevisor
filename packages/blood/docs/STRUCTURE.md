# Structure

What belongs to the client is in `apps/client`. What the server or another program can use too is a package in `packages/blood`. This follows the structure of [Miso](https://github.com/851-labs/miso), cut to one app.

## Packages

A folder with a `package.blood` is a package that does one thing. Its name is its path: `apps/client/transcript/rows` is `client.transcript.rows`, and `packages/blood/api/live` is `api.live`. The first line of its `package.blood` says its kind and what it is, as in `/// Part: the messages of a chat.` `./b tree` prints these lines.

| Kind | What it is | May use, of the client |
| --- | --- | --- |
| Words | Ids, records and a `service` with what can be asked | words |
| Tool | Does one thing for whoever calls it, and knows nothing of who that is | words, tools |
| Model | What is known now, and who may change it | words, tools, models |
| Part | What a person sees and would name, such as the sidebar | words, tools, models, parts |
| Subject | One job of a server | words, tools, models, subjects |
| Adapter | The layer behind a service: a connection, the disk, the clipboard | words, tools, models, adapters |
| Composition | Puts the others together: the window, what a pane shows, `main` | all |

Packages in `packages/blood` are for all of them, and tests may use anything.

1. **What must be kept is a package.** Only that seals `priv` fields, makes `deps` say what is used, and refuses circles.
2. **A part never names a composition.** It is given what it needs, asks services through `needs`, and says with `Out` what others should do.
3. **What is known has one owner.** The model has the answers of the server, and nothing that a person chose. What is chosen belongs to the part with the list. A part gets single fields of the composition as arguments, never the whole and never a copy.
4. **A composition has the same files everywhere:** `state`, `update` with an arm for each message, `draw`, `commands`, `menus`, `layout`, and flows. A flow goes through several parts and has a file with its name, such as `send`.
5. **A file is named for what it holds,** and a part has a file for each thing on screen, with its drawing and its messages.
6. **Room:** at most 10 files side by side and 400 lines in one, without tests.
7. **Near names are short.** In `client` it is `window.State`. This works for packages below, and not for those beside or above.
8. **Tests live with what they test,** in `NAME_tests.blood`.

**When not to cut.** A cut is right if one sentence says what the package is, its `on` takes at most three things from the composition, and the composition gets shorter by more than the glue is long. Otherwise it stays a file.

## A part of the screen

Everything that keeps state has the same shape, from a menu in the kit to the whole window.

- `struct State` holds what it remembers. It has no handles and does no work of its own.
- `enum Msg` lists what can happen to it.
- `on(mut s, move m, mut cmds)` is the only place that changes the state. Timers, focus, scrolling and the clipboard go through `cmds`.
- `draw(s, p, …, mut v)` reads the state and builds the frame. `p` is the palette. It changes nothing.
- `enum Out`, returned by `on`, tells the owner what it can't do itself. The owner decides.

The owner joins a part with `v.scope` for drawing and `cmds.scope` for messages.

## States are enums

What excludes each other is one enum with named cases, and each case carries what only it has:

- A file that loads is `Waiting(since)`, `Failed(reason)` or `Ready(text)`. With `is_loading`, `error` and `text` side by side there are eight combinations, and five of them are mistakes.
- A pane that is hidden, beside the page or over it has a `Placement`. `panes/panes.blood` is the example to look at.
- Text that is being edited is the exception: Blood can't change a case in place. Such a state is a struct, with a function that says which kind it is.

`./b style` finds a struct of the client with several bools, or with a bool beside an optional value. Everywhere, in the server too, it finds what a program does with them: values that change one by one or are asked together, texts with fixed words, a constant in front of a key in a set, and -1 for nothing. `./b style --help` has the signs, and `./b style --suspects` what only a person can judge. Nothing is left of either, so a suspicion counts as well: make it an enum, or say in the comment why none of the facts depends on another. Only `apps/client/chats` and `apps/client/conversation` still wait for that (`OPEN` in `tools/style/repository.blood`). `./b style --lives` puts all signs of a type or function into one line, the worst first, and counts them for each area; `--upstream` reads the packages that follow Miso. `--excused` lists what a comment excuses. What was there before is in `tools/style/hidden/known.txt`, and that list only gets shorter. Where they really have nothing to do with each other, its comment says so: `/// Independent: how it looks has nothing to do with what is in it.` Above a field, the comment excuses only that one. A single line that isn't a state says `// Not a state: …` and why.

## Words that everything uses

| Word | What it is |
| --- | --- |
| `State`, `Msg`, `Out`, `on`, `draw` | see above |
| `Request`, `RequestId`, `ServerMessage`, `Event` | what is asked, the number that ties an answer to it, all that a server sends, one thing that happened |
| `Command` | what a person can do in the window, from a menu, a key or the palette |
| `Snapshot` | how something was at one moment |
| `Options` | what the owner of a control chooses for it |
| `take_…`, `flush` | hands over what waits; waits until everything so far is done |
| `is_…`, `has_…`, `can_…` | a `bool` |
| `…_id`, `…_index`, `MAX_…`, `…_MS`, `…_WIDTH` | what names a thing, its place in a list, a limit, a unit |
| `…Error`, `reason` | why something failed, and the same as a text |
| `Fake…`, `Mock…` | stands in for the real thing in tests, or as a layer in `samples` |

## Who may use a name

- `pub`: another package uses it.
- `priv`: of a function, only its file uses it. Of a field, only its package does.
- Neither: other files of the package use it.

## Tests

A test runs a real scene and finds things by the name that a screen reader says. `kit.testing.TestWindow` opens a page in a window that nobody sees, and clicks, types and waits in it. `apps/client/window/tests/window_tests.blood` shows how.

An ordinary test uses only made-up layers, such as `std.sys.MemFs`, `std.sys.Clock.Test` and the mocks in `samples`, so its result only depends on the code. One with real files, processes, sockets, threads, clocks or windows has `@tag("live")` before its name, and `./b test` leaves it out. Keep those for what is only true of the real thing.

`./b test` keeps the verdict of a test that passed until something that it can reach has changed. `Mutex`, `Atomic`, `dbg` and whatever asks the system keep a test from that, so it runs each time.

`random_tests` runs a test many times with random steps, and when one goes wrong it finds the shortest way there. `random_tests.check_trials` says how.

## Maps

`Map` and `Set` can be made slow by whoever picks the keys. So keys from outside, such as paths and names, go into a `std.BTreeMap` or a `std.BTreeSet`.
