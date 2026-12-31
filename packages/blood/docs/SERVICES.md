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
4. **The window:** a line in `State.take_news` of `apps/client/window/news.blood`, and a layer in `main.blood`.

Which machines there are, what is on them and what happens there comes from `client.workspaces.MachineService`. A feature whose content changes by itself hears that as `MachineUpdate.Event` and asks again. It never asks on a timer.

A service whose function gives the answer itself, such as `fn list(folder: str) -> Entries`, can't be done over a network without stopping the window. It always takes both halves: the question with its `RequestId`, and the event.

## What waits between threads

1. Every channel and every list that one thread fills and another empties has a bound, and a line beside it says what happens when it is full.
2. Of a state, only the newest waits: it replaces or joins what nobody took yet.
3. Work that needs an answer is never dropped without a word. The thread that draws never waits: a job that finds no room is told at once that there is too much to do.
4. Whoever makes a channel closes it.
5. A lock is never held while a file is read, a program runs or a server answers. Copy out what that needs, do it, and take the lock again.

## When the other end is lost

- Nothing that changes something is asked twice. If the connection ends in the middle of it, the answer is that nobody knows whether it was done, and the app says so.
- What only reads is asked again.
- What was seen last stays on screen.

## What the language doesn't allow

- A bundle takes no arguments, so layers that are given a connection are one layer for several services.
- A trait method can't have `needs`, so a window uses `Runner.next` or the `_with` forms, whose closures can.
- A stored closure can't use a service. So a command can't hold work to do later, and answers come back as messages.
- A function can't provide a layer to a closure that it is given.
