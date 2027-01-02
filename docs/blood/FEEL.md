# How it should feel

Rules for the new client that come from studying Miso, the app that its engine is from, and from measuring. Each has a number or a check. What nobody can measure or show isn't here.

Looks are in [REFERENCE.md](../../apps/client/docs/REFERENCE.md), keys in [KEYBOARD.md](../../apps/client/docs/KEYBOARD.md), and the tools below in [TOOLS.md](../../packages/blood/docs/TOOLS.md).

## Where we stand

Measured on January 1, 2027, on one Mac with macOS 27 and a display of 60 Hz. The time goes from the input to the first changed pixels of the real window, in milliseconds. Each number is the median of a round. There were three rounds, in changing order, and the brackets have the range of the 95th percentiles.

| What                          | New client             | Miso                   | Swift app, Debug build   | The least possible here |
| ----------------------------- | ---------------------- | ---------------------- | ------------------------ | ----------------------- |
| A letter in the message field | 20, 20, 20 (35 to 47)  | 14, 14, 19 (36 to 42)  | 28, 74, 37 (39 to 193)   | 13, 16, 20 (33 to 46)   |
| Opening another chat          | 64, 62, 26 (44 to 178) | 66, 34, 31 (44 to 324) | 71, 129, 60 (103 to 226) | –                       |

"The least possible" is a window with one layer that changes its color.

Read them with care. The load of that Mac rose from 3 to 16 meanwhile, which made the switch scatter by a factor of two in every app. The Swift app was a Debug build on made-up data, and it opened its chats by a message and not by a key. Miso's window was 15 % smaller. So the table says that the new client answers in the next frame or two, and isn't slower than the Swift app. It doesn't say by how much it is faster.

## Answering

- **Show something in the next frame after a key or a click.** Later, people notice that they wait for the app. Number: `type_p95_ms` and `switch_p95_ms` of `./b speed` stay under 8.3, the time of a frame at 120 Hz. They were 0.9 and 2.7 in the quietest run.
- **Let what opens already be a little open in that frame.** A spring starts so slowly that its first frame looks like nothing. Number: what expands is 8.3 ms ahead (`EXPAND_LEAD_NS` in `kit/motion.blood`). A panel that grows with the text has two fifths of its way in the first frame.
- **Do no work of more than a millisecond in `on` or `draw`.** It delays everything after it. Number: `stream_p95_ms`, which was 2.0 while an answer came in at the end of 400 items.
- **Take the light from a button when it was clicked, until the pointer has left.** Otherwise it looks as if it could be clicked again. Check: `a click takes the light away at once` in `kit/toolbar/groups_tests.blood`.
- **When a page changes under a still pointer, light up what is there now.** Check: `a pointer that rests is on the next page's control in the frame after the page changed` in `ui/hover_after_change_tests.blood`.

## Motion

- **Let every movement turn around where it is.** People click twice before the first movement is over. Check: `a callout closes and opens with what is under it, and turns around without a jump` in `kit/display/callout_tests.blood`.
- **Move things that touch by the same spring.** Different ones open gaps between them. Check, for every frame: `a new pane grows beside the old one, and the two touch on every frame` in `kit/dock/view_tests.blood`.
- **Go on at the speed of the hand when it lets go.** Check: `a pane let go moves on at the speed of the pointer` in `kit/motion_tests.blood`.
- **Count a delay from the moment of the message.** After a rest the last frame can be minutes old, and a movement would begin in its middle. Check: `a delay counts from when its message came, however long the window rested before` in `ui/run_tests.blood`.
- **Leave nothing of a page that was replaced.** A fading old page over a new one looks like a fault. Check: `a node that moves to another parent stays, and its old page goes at once` in `ui/page_exit_tests.blood`.

## Scrolling

- **Keep what is being read in its place when something above it changes.** Check: `streaming at the end leaves the middle of a long history in place`, and `What is in sight stays where it is when rows come and go above it` in `kit/tree/folder_batches_tests.blood`.
- **Follow new text only from the end.** Check: `a log stays at the end while more arrives` in `kit/terminal/log_view_tests.blood`.
- **Let a gesture stay with the view and the direction it began with.** Otherwise a page stops at the first wide piece of code. Check: `a gesture keeps its view, its axis and passes over what cannot scroll that way` in `kit/scroll/scroll_tests.blood`.
- **Stretch past the end, and come back without asking for more frames.** Check: `a pan past the end hangs on the rubber band and springs back to the end, then asks for no frame` in `ui/slab_motion_tests.blood`.
- Number for all of them: `scroll_p95_ms` and `read_p95_ms` under 8.3. They were 0.5 and 1.5.

## Text

- **Keep a selection that is pressed until the button comes up.** It may be the start of a drag. Check: `a press on the selection keeps it until the button is up, and then places the caret` in `ui/field/area_tests.blood`.
- **Bring back the draft with its caret when a chat opens again.** Check: `a chat reopens immediately with its caret and an older save cannot write over later typing` in `composer/drafts/book_tests.blood`.
- **Lose no letter that is typed while a field is still on its way.** Check: `a name typed while its row still scrolls into sight arrives whole` in `kit/tree/sticky_folders_tests.blood`.

## The keyboard

- **Reach every control, and say what it is.** Check: `Tab gets to every control, each says what it is and shows that it has the keyboard` in `window/tests/keyboard_tests.blood`. It walks through each scene of the window. Add yours to its `Scenery`.
- **Show the ring after a key and not after a click.** On a Mac a click shows none. Check: `cmds.focus shows the ring after a key and not after a click` in `ui/focus_visible_tests.blood`.
- **Give the keyboard back to who had it, with the same selection.** Check: `a drawer, the palette and the settings give the keyboard back` in the keyboard tests, and `a field has its selection again when a panel gives the keyboard back` in `ui/field/enter_tests.blood`.

## Menus and pickers

- **Show a menu in one frame, and let it only fade when it goes.** Number: the palette was there in one frame after 14 to 28 ms, in four tries.
- **Let the pointer cross other rows on its way to a submenu.** Number: it has 250 ms (`SUBMENU_AIM_MS`), and a submenu opens after 120. Check: `A submenu opens where the pointer rests, and stays while the pointer moves to it` in `kit/overlays/custom_menu_tests.blood`.
- **Go to a row by typing its name.** Number: letters belong together for 800 ms. Check: `Letters go to the row that starts with them` in the same file.
- **Keep the highlight on its row when the menu changes.** Check: `The highlight stays on its row when the menu changes, and goes with it` there.

## Lists

- **Let a frame cost what is in sight.** Check: `a frame costs the same with ten times as many workspaces` in `window/tests/speed_tests.blood`.
- **Open a large folder as quickly as a small one.** Check: `a frame of a folder that opens or closes costs what is in sight, however much it holds` in `kit/tree/transitions_tests.blood`.

## Waiting and errors

- **Show a spinner only for what takes its time.** One that only flashes makes a quick answer look slow. Number: in the settings it begins to show after about half of its 0.9 second spring (`PATIENCE` in `settings/form/row.blood`).
- **Keep what somebody wrote when it can't be saved, say why, and let them try again.** Check: `a text that wasn't saved stays, says why, and can be sent again` in `settings/form/form_tests.blood`.
- **Draw, however much news comes.** Check: `a page that never stops telling still gets its frames` in `ui/room_tests.blood`.

## At rest

- **Draw nothing when nothing changes.** Every frame costs battery. Number: `idle_frames` of `./b speed` is 0. Check: `a window that nobody touches draws nothing` in the speed tests.
- **Let a field with the keyboard rest too.** Check: `a focused field at rest asks for no frames and no clock` in `ui/field/area_tests.blood`.
- **Step a small sign without drawing the window.** The sign of a working chat changes eight times a second, and only its own dots are painted. Check: `chats at work move their small signs without drawing the window` in `window/tests/speed_tests.blood`.
- **Let a click or a letter settle at once.** A spring on a button draws the whole window for as long as it moves. Check: `the first letter in an empty composer is there in a frame, and nothing moves on after it` there. The spring of Send alone took about 20 frames after the first letter.
- **Keep a spinner still in a window that is covered.** Number: with two chats at work it took 8 to 13 ms of processor time in each second and 18 wakeups, and now 1 to 5 and 3. Check: `a sign that blinks wakes the window only at its own next step` in `ui/canvas_rest_tests.blood`.
- **Slow down what moves forever when nobody can see it.** Check: `A covered window with a motion that never ends wakes the app less and less` in `ui/mac_program_tests.blood`. It needs a real screen.

## What people have set up for themselves

- **Reduce Motion: change places at once, and fade.** Check: `Instant snaps every change in the frame that makes it and asks for no frame after; Reduced snaps moves but keeps fades` in `ui/slab_motion_tests.blood`.
- **Increase Contrast: make the fill of every control stronger.** Number: by more than 1.8 times. Check: `Increase Contrast makes the fill of every control stronger` in `kit/tokens_tests.blood`.
- **Reduce Transparency: let nothing show through.** Check: `With Reduce Transparency nothing of the page shows through a bar` in `kit/look_options_tests.blood`.
- **Keep words on glass readable over any color.** Number: a contrast of 4.5 for labels and 3 for secondary text. Check: `Labels on glass have a contrast of 4.5 over any color` in `kit/glass_contrast_tests.blood`.

## The worst today

1. **Switching a tab in the Swift app.** Its main thread was busy for 126 ms at the first visit of a tab and for 49 to 50 ms at later ones, and the window came to rest after 178 to 313 ms. Medians of two runs of `Bench tab switch` on GitHub, January 1.
2. **The Swift app at rest while chats work.** It took 1081 ms of processor time in each second, so one whole core, with two chats at work in the sidebar. That was the Debug build, and nobody has measured a release. The new client took 18 ms.
3. **The new client at rest in the same state.** It took eight times what Miso does: 18 ms against 2 in each second, and 74 wakeups against 8. The small sign of a working chat moves in both. Since its steps no longer draw the window, a rented Mac showed 9 to 11 ms instead of 16 to 17, and 26 wakeups instead of about 60. What is left is a picture for each step: ours has eight in a second, as in the Swift app, and Miso's about four.

## Further than Miso

- **Tab leaves the message field.** In Miso it types a tab there, and somebody without a mouse has to know another key. Ours leaves, as the keyboard tests check.
- **The palette finds chats, files and settings.** Miso's finds commands only.
- **Rest as cheaply as Miso while chats work.** That is 3 in the list above, and it is open.

## How to measure again

- `./b speed` plays the same script without a window. Take its times on a quiet Mac only. Instructions, idle frames, memory and size count on a busy one too.
- `./b drive film` records every frame of an action, so that a jump can be seen without a person.
- For the real window: post the key to the process, take the frames of its window from ScreenCaptureKit, and compare pixels. Put a window that does nothing else beside it, for the least possible. Do several rounds in changing order, and write down the load.
