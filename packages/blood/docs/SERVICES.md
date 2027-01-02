# Services

A screen asks for things in the words of the app: open this chat, send this message. A **service** lists what can be asked and what can come back. A **layer** does it. The compiler knows which services a function uses, because its `needs` row names them, and refuses a call that nobody provided a layer for.

## The shape

`State` with `on` is the view model, `draw` is the view, and the service is what `on` talks to.

1. `on` calls the service. The call returns a `core.RequestId` at once, and never waits.
2. The window takes what came in, once a turn, and gives each answer to the part that it is for.
3. The part drops an answer whose `RequestId` its state no longer waits for.
4. A part that goes away ends what must not run on.

`draw` has no `needs`, so it can't call a service. That is checked, not agreed.

## Three layers

| Layer | Where | What it does |
| --- | --- | --- |
| Live | an Adapter of its own | Turns calls into jobs for a worker or messages to a server, and the answers into events |
| Mock | `samples` | A small believable world, for pictures and for trying things |
| Test | a `_tests` file, or `samples` | Notes each call, and answers what the test says |

`apps/client/main.blood` chooses the layers, and nothing else does. Live and Mock pass the same test of what the service promises.

The platform is a service as well. What is different on macOS, Linux and Windows is one package with a service, and a folder `mac`, `linux` and `windows` with a layer each. Whoever uses it doesn't know where it runs.

## Asking a server

`client.calls` is the way from a feature to the machines. A feature has four pieces, and `apps/client/calls/calls_tests.blood` is a whole one to copy:

1. **Words:** the service, with a function for each thing to ask that returns a `core.RequestId`, `take_events`, and an enum with what comes back. An answer that can fail is a `Result<_, api.Failure>`, and `Failure.message` says it to the person.
2. **Live:** an enum of questions with `client.calls.Question`: which call of `api` each one is, and which event its answer makes. That runs on the worker, so an answer is turned into the words of the app there, not in `on` or `draw`. A `client.calls.Line` sends them.
3. **Mock:** a layer in `samples` that keeps its events in a list until `take_events`.
4. **The window:** the service in `News` and a line in `State.take_news`, both in `apps/client/window/flows/news.blood`, and the mock in `samples.Everything`, which is what `main.blood` and the tests provide.

Which machines there are, what is on them and what happens there comes from `client.workspaces.MachineService`. A feature whose content changes by itself hears that as `MachineUpdate.Event` and asks again. It never asks on a timer.

A service whose function gives the answer itself, such as `fn list(folder: str) -> Entries`, can't be done over a network without stopping the window. It always takes both halves: the question with its `RequestId`, and the event.

## How the client stays up to date

`client.connection` is the live layer of `MachineService` and of `client.calls.Addresses`. It has a task for each machine, and each is at one of three things:

1. **It asks for everything:** `GET /v1/navigation`, which ends at a cursor.
2. **It follows:** the WebSocket `/v1/events/socket?since=CURSOR` brings each event after that cursor. An event names the one before it. `navigation.changed` carries the records that changed, whole, and they replace what was there. Any other event goes to the window as `MachineUpdate.Event`.
3. **It waits to try again:** after 250 ms, then twice as long each time up to 5 seconds, with up to 250 ms on top so that the machines don't ask together. A connection that held for 30 seconds starts this over. A server that says nothing for 90 seconds is gone, because it speaks every 25.

After a lost connection it goes on from its cursor, so only what changed is sent. When an event is missing, or the server no longer has those after the cursor, it asks for everything and says `MachineUpdate.Missed`. Whoever shows something else of that machine asks again then, as after an `Event`.

**What was seen last.** The workspaces that show, with their tabs, are in `seen.json` in the folder for caches. The worker writes it a second after a change and when the program ends, always as a whole file. `main` reads it before the first window, so the first frame is full, and the machines are `Connecting` until they answer. It is no source: each start asks for everything once, so a mistake in it is gone a moment later. A file with another version isn't read.

**While a machine is away** everything it had stays, and its row says so. A question to it is answered at once with the reason, instead of after a time limit. What it says for the first time after a start makes no notice, because it is from before.

## A chat

`client.chats` has the words for what is said in a chat and the service for it, `client.chats.live` is the live layer, and `client.conversation` shows it. They are the example to copy for something that streams.

**Following.** `Chats.open` starts a task for the chat. It asks for the last 8 items (`GET /v1/sessions/ID/transcript`), which end at a cursor, and follows the chat's own socket (`/v1/sessions/ID/events/socket?since=CURSOR`) from there. After a lost connection it goes on from its cursor, with the same waits as above, and what was said stays on screen. When events are missing it asks for the items again. A chat is opened when somebody sees it for the first time. At most 16 are followed. One more ends the one that was opened longest ago, which is asked for again when somebody looks at it. One with a prompt that isn't in a turn yet is never ended.

**Before the server has answered** a chat shows with its last page, as the server sent it, from a file in the folder `chats` of the cache. It is written when the chat is read, and read once more for it when a turn has ended. So a chat is there at once after a restart, also while its machine is away. The server's answer takes its place. 100 chats are kept.

**What the window gets.** Not the server's events, but what is different in the chat: this item is now so, this is what waits. Each item comes whole, so a change that replaces another one loses nothing. While the window is busy the worker joins them, and a hundred pieces of an answer are one change.

**Text that streams** comes in pieces that say where they begin, counted in UTF-16 units. A piece that is known already adds nothing, one that overlaps adds only its end, and a newer `generation` begins the text again. `chats/live/patches.blood` is all of that.

**What a person sends shows at once**, before the machine has it:

1. `Chats.send` gives the prompt an id. The row that shows now is the one that stays.
2. The worker sends it. If the machine is away, or the connection ends before the answer, it sends it again with the same id. The server answers a repeated id with its first answer, so it's never there twice.
3. It waits under the chat until the event with its id says that it is part of it. After three tries in vain it says "Waiting to send", and it goes on trying. So it does after eight seconds without an answer, because a machine that fell asleep doesn't end the connection. One that the machine keeps for later says "Queued".
4. A no from the machine stays with its reason, and the person can try again or discard it.

**What isn't sent survives the end of the program.** Until the machine has a prompt, or has refused it and the person decides, it is in `client.sqlite` too, under `unsent-message.ID`. The worker compares what it knows with what it has written and writes the difference, so no step of a prompt has to think of it. At the next start it opens those chats by itself and sends again with the same id, whether anybody looks at them or not. The server never forgets an id, so a program that ends between the answer and the writing does no harm. When the program ends it waits two seconds at most for a machine that answers, and not at all for one that is known to be away. If the file can't be written, `Chat.problem` asks the person to keep the program open until the prompt is sent.

A change to the queue that hasn't reached its machine is lost when the program ends.

**What couldn't be saved** is on one card at the top right, whatever it was: layouts, changes that no machine has heard, drafts, projects or a setting. Once the disk takes anything again, the rest is written again by itself. Somebody whose drafts the disk didn't take is asked before the app ends.

**What can't be read.** One value that isn't JSON any more goes into `client_quarantine`, where the Swift app puts such values, and a card says so. A file that is damaged as a whole can be replaced from the page of the start. The next start does it before anything is open, and keeps the damaged file under another name. Sharing is off after both, because nobody can read any more whether it was allowed.

**A half-written answer** to a question is kept as a draft under `answer/MACHINE/CHAT` until the machine has it. What is typed into a secret field never is.

**What was read.** What is new in a chat counts as read once it is in front of the person: on screen with its text, in the window that has the keyboard, and with nothing over it. That is the main window or a pane in a window of its own. `State.look` of the window says so after each turn. It is a change like a rename: it shows at once everywhere, waits in the sidebar’s list until its machine has it, and is saved with that list, so it survives quitting. Only the last word about a chat waits, whether it was read or marked as unread, so an older one can’t arrive after it. A person who marks a chat as unread while looking at it is right until something new is said.

**The stop button** stays until the last words are on screen, because the text is still being written there when the turn has ended. Pressing it then shows them at once, and asks the server nothing. While the turn runs, `Chats.stop` makes `Chat.stop` `Asked` until the turn is over. When the machine can't be reached three times, or the agent still works after five seconds, it is `None` again and `Chat.problem` says why.

**When an answer doesn't end by itself,** `Turn.progress` says why, and the last row of the turn says it with what the person can do. After a usage limit the server goes on by itself when the limit resets. `Chat.resume` is its plan, from the page and from `session.autoResume.updated`, and belongs to the last turn. The window reads the clock of the person once for the words, and again at the reset or at midnight, when they change. `Chats.cancel_resume` shows at once and is taken back if the machine refuses. A turn that the server dropped because it restarted is `Interrupted` and can be sent again. Its question can still be answered, as that of a turn that waits for an update.

**An agent that says nothing for five minutes** may have ended without a word. Then the chat is read once more, and that shows only when its turn is over. A long command is as quiet, so the person isn't told anything. A question that waits for an answer doesn't count.

**The queue.** `Chats.change_queue` sends one now, deletes it, edits it or puts all in another order. The change shows at once and waits in a list until the machine has answered it. Each list that the machine tells in the meantime is changed once more by those that wait, so nothing jumps back. Changes go out one after another, before new messages, and are repeated like those. When the machine refuses one, its queue is asked for and shown, and `Chat.problem` says why. An edit of a message that has left the queue is queued as a new message, because the words would be lost otherwise. `Stage.AwaitingStep` is a message that the agent takes at its next step, after the tool that runs.

## What waits between threads

1. Every channel and every list that one thread fills and another empties has a bound, and a line beside it says what happens when it is full.
2. Of a state, only the newest waits: it replaces or joins what nobody took yet.
3. Work that needs an answer is never dropped without a word. The thread that draws never waits: a job that finds no room is told at once that there is too much to do.
4. Whoever makes a channel closes it.
5. A lock is never held while a file is read, a program runs or a server answers. Copy out what that needs, do it, and take the lock again.

## When the other end is lost

- Nothing that changes something is asked twice. If the connection ends in the middle of it, the answer is that nobody knows whether it was done, and the app says so. The exception is what carries an id that the server knows again, as a prompt does.
- What only reads is asked again.
- What was seen last stays on screen.

## What the language doesn't allow

- A bundle takes no arguments, so layers that are given a connection are one layer for several services.
- A trait method can't have `needs`, so a window uses `Runner.next` or the `_with` forms, whose closures can.
- A stored closure can't use a service. So a command can't hold work to do later, and answers come back as messages.
- A function can't provide a layer to a closure that it is given.
