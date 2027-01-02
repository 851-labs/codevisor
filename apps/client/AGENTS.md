# The Codevisor client

The desktop client of Codevisor, in Blood, for macOS and soon Linux and Windows. It replaces the Swift app in `apps/macos`. Look things up there and in `docs/blood/features`, but don't translate it: take what it does, and build it the way it should have been built. The same goes for `apps/blood`, which goes away.

No Node and no JavaScript run in this client.

## Commands

Run them from the root of the repository. They wait in the repository's queue for the cores of this Mac by themselves.

```sh
./b check                      # type-check the client and the tools. --all: the engine too
./b test apps/client/panes     # the tests of a folder. --live: those that use the real Mac
./b style                      # the rules below that a program can check. --help lists them
./b client --samples           # build it and open its window, with made-up machines and workspaces
./b server                     # run the server of this worktree, and ./b client opens the window on it
./b drive start --samples      # run it without a window, then: ./b drive tree, do 'press New Chat', shot a.png,
                               # film a.mp4 'key cmd+b', stop
./b pictures                   # compare the window with the approved pictures. --approve keeps the new ones
./b compare chat-done          # put a screen beside the same one of the Swift app
./b speed                      # compare its speed, memory and size with the baseline
./b tree                       # every package with what it is
```

`packages/blood/docs/TOOLS.md` has the rest. Everything they make is in `build/`, so several worktrees can build and run the client at the same time. Never open a window to check something: `./b drive` shows the same.

## Done means it matches the Swift app

An area is done when `./b compare` shows that it matches its picture of the Swift app, in light and dark. Put the side by side into the pull request. Differences that we want are listed with their reason in [docs/REFERENCE.md](docs/REFERENCE.md), which also says how to measure and how to add a screen.

## Where things are

| Folder                                       | What it is                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------- |
| `main.blood`, `args.blood`, `pictures.blood` | The program: its layers, its options, the pictures to compare                         |
| `flows/without_window.blood`                 | What the app goes on doing while its main window is closed                            |
| `window`                                     | The window: joins the parts, the toolbar, the commands with their keys and menus      |
| `window/quitting.blood`                      | How the app ends: who is asked, and what is saved before                              |
| `window/menus.blood`                         | The menu bar, and what keeps the app going without its window                         |
| `window/flows/windows`                       | The windows beside the main one, and the cards at the top right of that one           |
| `pages`                                      | An open workspace: its tabs, and the panes of each                                    |
| `contents`                                   | What can be in a pane. One case for each kind of tab                                  |
| `conversation`, `chats`                      | An open chat, and the service for what is said in it. The example to copy             |
| `new_tab`, `sidebar`, `inspector`, `panes`   | What a person sees and would name                                                     |
| `workspaces`                                 | The words for machines, workspaces and tabs                                           |
| `settings`                                   | The settings: the list, the search and the way back. `rows` is what a page is made of |
| `settings/pages`                             | What is on each page of them, and what its controls do                                |
| `preferences`, `device`                      | What a person chose and where it is stored, and what this computer allows             |
| `drafts`                                     | What somebody wrote and hasn’t sent, for every place where they can write             |
| `icons`                                      | Every icon, by what it means                                                          |
| `installed`                                  | The client as the installed app: its server, and its first start after an update      |
| `feed`                                       | The feed. `timeline` merges the machines, `column` scrolls, `post` draws one          |
| `calls`                                      | A feature's questions to the machines, and the answers                                |
| `samples`                                    | The made-up world for tests, pictures and speed                                       |

What the server could use too, or a second program, goes to `packages/blood`. Its `README.md` says how.

## Adding a feature without being in anyone's way

1. **Give it a folder of its own.** `apps/client/transcript` is the package `client.transcript`. The first line of its `package.blood` says its kind and what it is, as in `/// Part: the messages of a chat.` No list needs a line for it.
2. **Join it in one place, with one line in each list:**

   | You add                                     | Where it joins                                                                                                                                                |
   | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | A kind of tab, such as a terminal           | A case in `State`, `Msg` and `State.new` of `contents/state.blood`, and in `TabContent` of `workspaces`. What its service says is a case of `PaneEvent` there |
   | A section of the inspector                  | A case of `Section` in `inspector`                                                                                                                            |
   | A command, with its key and menu item       | A line in `Command` and `for_kit` in `window/commands.blood`. The menu bar, the palette and the tooltips follow                                               |
   | A setting                                   | A case of `Setting` in `preferences`, with its place, and a row on a page in `settings/pages`                                                                 |
   | A page of the settings                      | A case of `Place` in `settings/places`, its icon, and a function that makes its rows                                                                          |
   | A link to a setting                         | `window.Msg.OpenSettings(Link.to(.General, "menu-bar-mode"))`                                                                                                 |
   | An icon                                     | A case of `Icon` in `icons/icons.blood`                                                                                                                       |
   | A sheet, or something over the whole window | A field in `window.State`, its message, and a line at the end of `draw`                                                                                       |
   | An option of the command line               | `args.blood`                                                                                                                                                  |
   | A service that answers                      | `take_news` in `window/flows/news.blood`, its message in `window/state.blood`, and its layer in `main.blood`                                                  |

3. **Keep what you change elsewhere small.** Someone else is in the same file. If your feature needs more than a few lines in `window` or `pages`, the way they join parts is wrong: say so before you work around it. Joining needs nobody's permission: keep to the lines that your part needs, run the tests of what you touched, and name the area's owner at the top of the pull request. Ask only before you change how someone else's part works.
4. **Show it in `samples`,** so that it can be seen without a server, and add a case to `Picture` if it has a look of its own.

The kinds of packages, and who may use whom: `packages/blood/docs/STRUCTURE.md`. In short, a part never names a composition, and says with `Out` what others should do.

**A whole one to copy is the chat.** `chats` has its words and its service, `chats/live` follows the server, `samples/chats.blood` is the mock, and `conversation` is what a person sees. `chats/live/live_tests.blood` plays a server that loses connections, and `conversation/conversation_tests.blood` uses the chat as a person does. "A chat" in `packages/blood/docs/SERVICES.md` says what was decided and why.

## Rules

- **No implicit state machines.** What excludes each other is one enum with named cases that carry their data: `Load { Waiting(since), Failed(reason), Ready(items) }`, never `is_loading` with `error: Option<str>`. The only bools in a `State` are answers that have nothing to do with each other. `./b style` refuses new ones in the client and the server.
- **`State`, `Msg`, `Out`, `on`, `draw`.** Only `on` changes the state. `draw` reads it, and does no work that `on` could have done once.
- **Everything outside goes through a service:** the server, files, processes, the clock. `on` asks and never waits, and the answer comes back as a message. The live layer is given in `main.blood`, the mock is in `samples`. What goes to a server goes through `client.calls`: see "Asking a server" in `packages/blood/docs/SERVICES.md`, and copy `calls/calls_tests.blood`.
- **Platform code has its own files.** Native code is in a folder called `mac`, `linux` or `windows` of a package that wraps just that one thing, behind a service. Nothing else asks which platform it is on.
- **Icons by meaning.** `icons.Icon.Terminal.symbol()`, never `kit.Symbol.…`. `Icon.drawing` there says which drawing of `design/icons` each has.
- **Look and controls come from `packages/blood/kit`.** Colors, sizes and springs are its tokens. A control that two parts need goes there.
- **Every control has a name** for screen readers, works with the keyboard, and is told by the same name in tests. [docs/KEYBOARD.md](docs/KEYBOARD.md) says where the keyboard is, what each key does, and the few lines that a pane needs for it.

## Speed

It is a feature of every change, not a later step.

- A key or click shows in the next frame. Work that takes longer than a millisecond doesn't belong in `on` or `draw`: a worker does it.
- `draw` runs for every frame while something moves, up to 120 times a second. It draws only what can be seen, and copies no text or list. Lists that can be long use `kit.list`, `kit.tree` or `kit.navigation`, which do.
- An idle window draws nothing. No timer runs to look whether something has changed.
- What was seen last is kept, so that the first frame is full.

`apps/client/window/tests/speed_tests.blood` fails when an idle window draws or a long list costs more than a short one. `./b speed` measures the rest. Run it after a change to what scrolls, streams or starts.

## Before you ship

Never run `git reset --soft origin/main` to combine commits. Worktrees share `origin/main`, so another fetch can move it and make your next commit undo recent merges.
Use `git reset --soft "$(git merge-base HEAD origin/main)"` instead, then commit and rebase onto main.

1. `./b check`, `./b style`, and `./b test` with the folders you changed, all in one command. With `--live` only for a change to what those tests use.
2. `./b pictures`, and look at each difference in `build/pictures`: is it what you meant to change? Don't put approved pictures into your pull request. They are binary, so every second one would conflict, and only GitHub's machines draw those of all three systems. After the merge `Check client pictures` is red. That means “waits for approval”: the agent for icons and pictures looks at each picture in the evening and in the morning, and approves them for all three systems. A new screen needs only its case in `Picture`.
3. Use what you changed with `./b drive`, and look at a picture of it. If something moves, film it and look at the frames.
4. `./b speed` when it could have become slower.
5. `bun run ship`. Its push runs `./b style` once more, and refuses what it finds in the files you changed.

Don't run all tests here, also not for the engine: many agents share this Mac, and a full run can take it more than an hour. GitHub does it after the merge, for what the changes since the last run can reach. `Check Blood client on Linux` runs all tests of the client and the ordinary ones of the engine, `Check Blood client on Mac` the live ones, and Windows also those of the client when a folder of it changed, or how the engine lays out or measures text. A run after a merge tests what changed since the last run that looked at main, and again what was red in that one. `Start Build and Blood checks` starts them, as `scripts/blood-queue.json` says: one run at a time for all merges since the last one, the check that waited longest first, and none while Build or a release waits for a machine. Documents and approved pictures start nothing. Each night Mac and Windows run everything. `Check client pictures` draws the pictures on all three systems after the merge. Pull requests have no such check. When you can't try something here or through `away`, ask GitHub on your pushed branch for only what you need: `node scripts/blood-check.mjs windows apps/client/window` runs the tests of some folders on one system (with `--live` after them those that use the real system), `node scripts/blood-check.mjs build-client-blood windows` one system of a check, and `node scripts/blood-check.mjs check-client-blood-mac` a whole one. It waits for its turn, says when the run starts and what failed. Main and the releases go first. All branches together always get two machines, one of them a Mac if somebody needs one, and up to six when main leaves room, the oldest wish first, and a branch has one run per system at a time. Asking again ends your older run of the same check. `gh workflow run` on a branch asks for the same: that run ends at once as “skipped”, and the real one follows. Only tests with `@tag("screen")` need a real screen and run nowhere but here. Don't wait for it after you have shipped. When it fails, its page lists the merges since the last pass. If yours is among them, see whether it was yours, and repair it. `packages/blood/scripts/ci.sh` is what it does, and `sh packages/blood/scripts/ci.sh files test-1` lists the tests of one job.

**When main itself doesn't type-check,** two merges have crossed, and every agent sees it in the same minute. One repairs it, the others go on:

1. `git fetch` and look again. It is often repaired by then.
2. `gh pr list --search "Repair main in:title"`. If there is one, it is being done: work on, and merge main later.
3. If there is none, open yours before you test it, with a title that starts with `Repair main:`. Merge it when `./b check` passes. It needs no other tests.

## Writing Blood

Follow the [Blood style guide](https://github.com/anomalyco/blood/blob/HEAD/docs/style.md), and what is around you. What is easy to get wrong:

- Name things with the word that a developer would search for: a noun for a type, a verb for a function, a unit in a constant (`EXIT_TIMEOUT_MS`), one word for one idea.
- `pub` is for other packages. A function that only its file uses is `priv`, and one that the rest of the package uses has neither. A field of a `pub struct` is `pub` or `priv`, and `priv` lets the whole package use it.
- Parameters borrow. `move` passes something on, `.clone()` makes a second owner.
- A closure that is kept can't capture. Pass a function.
- A default of a field must be a constant, not a field of one.
- `std` first: `std.num.clamp`, `std.Vec.sort_by`, `std.enc.*`, `std.text.*`.
- An ordinary test uses only made-up layers. One with real files, processes, sockets, windows or clocks gets `@tag("live")`.
- Comments say what the code can't, in plain English.
