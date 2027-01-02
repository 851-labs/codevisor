# The engine, Miso and Blood

`packages/blood/ui` and `packages/blood/abi` are the engine. They come from [Blood](https://github.com/anomalyco/blood), which [Miso](https://github.com/851-labs/miso) changed for a native Mac app, and the kit and the small packages under it are Miso's own. `packages/blood/upstream.json` names these packages, the commit of Miso that we have, and the release of Blood that is in it. Our compiler has the same version as that release: upgrade both together.

## Take a newer Miso

`ui`, `abi` and `dev_tools` follow a newer Miso than the other packages (`ahead` in `upstream.json`). In the kit, Markdown and the transcript both sides changed the same things: here they look as the Swift app does. So take the engine as a whole, and from the kit only single changes that we want.

Miso merges each release of Blood, so this usually brings both.

1. `./b upstream status` lists what we changed. Know why before you go on.
2. `./b upstream merge miso COMMIT ui abi dev_tools` reports what merges, conflicts, is new, moved or gone in the engine. Without names it is all packages. `--write` does it, with diff3 marks where both changed the same lines, and writes the new commit to `upstream.json`.
3. Resolve the conflicts. What only Codevisor needs shouldn't be in these packages, so theirs usually wins.
4. If the version of Blood is another one: put it into `workspace.blood` and `scripts/blood.lock.json`.
5. Generated files come from their scripts: `./b headers`, then `packages/blood/ui/mac/build-metallib.sh`.
6. `./b check --all`, `./b test packages/blood/ui packages/blood/abi --all`, then `./b test`, `./b pictures` and `./b speed`.
7. Look whether the notices in `THIRD_PARTY_NOTICES.md` and the lists below are still right. The lists are Miso's, from its `blood/docs/ENGINE.md`.

`./b upstream merge blood TAG` brings a release of Blood into `ui` and `abi` before Miso has it. Do that only when it can't wait, because Miso will resolve the same conflicts in its own way.

`./b upstream add PACKAGE` takes one more package from Miso, at the same commit.

## What we changed

Besides the paths, which `./b upstream` takes care of. Say here what and why.

- `ui/windows/shell_win.c`, `ui_win.h` and `uia_win.c` are adapted from Blood v0.0.28 for this checkout's host ABI. The renderer contract lives in [RENDERER.md](RENDERER.md). The temporary D3D11 clear exercises the host until the shared implementation is linked.
- `ui/linux` is ours. Miso's branch `linux-port` showed the way, but its host was one for Wayland and X11 each. Here `host.c` has what all windows share, `desktop.c` paces the windows on a screen and keeps their size, `frame.c` draws their edge, shadow and buttons, `input.c` and `keys.c` read the pointer and the keyboard, `ibus.c` asks input methods on X11, `wayland.c` and `x11.c` speak with the system behind the table of functions in `desktop.h`, `bus.c` has the lines to D-Bus, `copies.c` lets one copy of the app run, `settings.c` what the person set on their desktop, `portal.c` the dialogs for files and the notices, `look.c` how a window looks for all of that, `cargo.c` what we give to other apps, `parcels.c` what we take from them, `board.c` the clipboard, `drag.c` a drag over a window or out of it, `tree.c` what a window shows, `a11y.c` what screen readers hear of it, `a11y_calls.c` and `a11y_text.c` what they ask and do, `wayland_boards.c`, `x11_boards.c` and `x11_drags.c` how each system carries these, `touch.c` what fingers do in the app and `x11_fingers.c` how a window follows one on X11, `text.c` and `icons.c` make the glyphs, and `ui/renderer` draws. Inter and JetBrains Mono stand in for the fonts of the Mac, with its line heights, letter spacing and weight of ink, and `symbols.py` makes the symbols from Lucide.
- `ui/windows/text_win.c`, `text_win.h` and `dwrite_c.h` come directly from Blood v0.0.28, `pkg/ui/win`. Keep the DirectWrite color layers, the text-only header and `text_test.c` when taking a newer version.
- `ui/mac/glass_mac.inc` puts `packages/blood/THIRD_PARTY_NOTICES.md` into the program. Miso has that file one folder higher.
- `GlassLook.is_outlined` is ours: without it glass looks as on macOS 26, with a wide shadow and no dark line around it. The record keeps its size: `BARE_RIM` in `ui/glass.blood` is added to the rim, and `bare` in both shaders reads it.
- `dev_tools/film.*` is ours, and `drive.blood` and `tools.blood` know its two requests: `./b drive film`.
- `dev_tools/tools.blood` has a name of ours for the clipboard type that nothing pastes.
- `ui/outline_fit.h` and `ui/mac/outline_snug_mac.inc` are ours: they move the strokes of an outline onto whole pixels where 17 or fewer make a point size, so that our icons are sharp on a normal screen. An outline asks for it with `UiOutline.snaps_to_pixels`, the last field. `outline_path` in `ui/mac/outlines_mac.inc` moves its points with it.
- `outline_for` in `ui/mac/outlines_mac.inc` takes the outline `NAME.large` from 20 points on, if there is one. `ui/mac/metal_mac.m` asks it instead of `outline_named`, with the size. `outline_scale` in `ui/outline_scale.h` makes an outline larger or smaller for `SYMBOL_LARGE` and `SYMBOL_SMALL`, and its strokes lighter or heavier, as AppKit does with its symbols. Linux takes the same numbers.
- `View.image_between` is ours: a picture between four corners, turned or in perspective. `IMAGE_CORNERS` says so in `ImageInst.flags`, and `uv` then holds the corners (`ImageInst.with_corners` in `ui/gpu/abi.blood`), so the record keeps its size. `between_corners` in both shaders lays it. It can have round corners, which stay round in perspective: their size is in `tint`, whose last number is still the opacity. `ui.Keep` draws only the part up to a line across it, for something that folds there, and is the third number of `tint`.
- `InputEvent.text_source` is ours. It says whether text comes from a key, from one that is still down, or from an input method, for what has to hold a key down as long as the person does.
- `transcript` has a row of ours, `RowKind.Delivery`: a few words under the right end of a person's message that say where it is. `State.is_writing` and `State.finish_writing` in `transcript/sync.blood` are ours too, for a stop button that stays until the last words are there.
- `UiOutline.at_tenths` and `step_tenths` hold the points of an outline in half the room, for a whole set of icons.
- `ui/mac/tint_mac.inc` is ours. It gives a dark window the tint that macOS mixes into it from the desktop, which Metal can't see. It puts the tinted backgrounds into the system's colors that `look_mac.inc` hands over, and the one of a sidebar after them (`SystemColors.pane`).
- `glass_shine` in both shaders has no gain, and stops at white. Miso gives the light along the rim the gain of 1.2 that the layers of `NSGlassEffectView` have: 1.0954, its square root, and up to 1.0864 of white (#218 there). Over the dark title bar of the Swift app on macOS 27.0 the rim has 99 of 255. Ours has 100, and had 110 with the gain. In light mode the pixel inside it has 247 in both, and had 253. `lens_shine` is Miso's.

## Tests

`./b test packages/blood/ui packages/blood/abi --all` runs upstream's tests with ours. Those that use files, programs or windows of macOS have our `@tag("live")`. Some build small Mac programs with Apple's compiler, those in `mac_tests` with host files that `mac_tests/host-objects.sh` compiles once; `b` starts them with `MISO_BACKGROUND=1`, so they open behind everything and never take the keyboard. `packages/blood/ui/mac/smoke_mac.m` draws into a texture and reads its pixels.

Where we differ on purpose, the test checks what we do and says why. When one fails after a merge, first ask whether upstream found a bug of ours.

What we left out of Miso: #252, which takes the panes of other apps out of the engine. We use two things that went with them, the share sheet and Quick Look (`panels_mac.inc`) and the shortcuts that a window answers itself (`Window.set_own_keys`). The next merge reports these files as gone. Keep them, or take the panes out here too and keep those two.

What we left out of v0.0.28:

- `overscroll_*`: we have no stretch (see below).
- How upstream eases a mouse wheel (`motion.WheelEase`, `WheelCurve` with the distances of Chromium, `Ephemera.wheel_kind`, `scroll_wheel_notch`) with `wheel_ease_tests`. Ours moves as far as `NSScrollView` does, 10 points a line, and glides there in 110 ms (`Roll` in `motion/roll.blood`, `on_notch` in `routing/scroll_input.blood`), because the owner wants the wheel of the Mac. `Input.Wheel` has no `notch` and `page` therefore, and the host doesn’t send `UI_WHEEL_NOTCH` and `UI_WHEEL_PAGE`: a step is what isn’t `precise`, and a Mac sends no pages.
- What only Android needs: marks with further descriptions (radio buttons, images, ranges), the insets, scroll position and swipe of a field, stretched layers, `scale_xy`, group opacity and the cards it is drawn in (`CardSlot`), the tint of a focused control, languages in text runs, bands of content that is kept free, hints about the frame rate, and text that snaps to where it would be without its scale.
- Glyphs that go straight into an atlas in shared memory, and atlases that start at 256 KiB: `uploads_mac.inc` has our way.
- Alerts of macOS as an event with a number (`Window.show_alert`, `EV_ALERT`), and what the shell does while one is open: `menu_host.blood` has ours.
- What measures the letters of fields that nobody measured, and keeps that (`FieldStopCache`): declaring a field measures it here.
- The table of Kitty's placeholders in `packages/blood/ui/tokens`, for images in upstream's terminal.
- `TextField.layout` with its tests: a field is measured where it is declared (see “Input” below). `TextField.pointer_event` and `TextField.describe` are gone too, and `TextField.preedit` has no `start` and `end`: the clause that is being converted is drawn from the ephemera (`slab/field.blood`).
- The materials of a style behind the window (`Style.vibrancy`), and the width of a native sidebar that upstream sends with each frame.
- `Scene.shift_list`, upstream's `FlingState` (`motion/roll.blood` has ours), and what a window does when its system says that it is hidden (`EV_HIDDEN`), which the Mac shell never sends.
- `routing/projection_tests` whole. It tests some things that we do hold, such as what a dialog covers.
- How upstream turns a layer (`Style.rotation`): it draws it as one of the cards above. `rotation_boundary` in `gpu/encode.blood` and `rotation_from` and `rotation_end` in `Shown` are how an earlier release did it. Nothing here sets `rotation_supported`, so they never run, and taking upstream's way needs the cards.
- Everything for Linux, Windows, Android, iOS, the web and terminals, and the parts of shared tests that read those sources.
- The tests of `ui.kit`, `ui.app`, the examples, the live export, the inbox and the desktop package, which we don't hold. `kit_fixture_tests.blood` has the few controls of `ui.kit` that engine tests need.

## Files that only we have

Blood has none of these, so its releases never touch them. “We” is Miso from here on. Tests beside them, and the programs in `mac_tests` that they build, are left out here.

Blood, in `packages/blood/ui`:

| File | What it does |
| --- | --- |
| `anchor.blood` | keeps a panel beside a control while that moves, and tells it of a press elsewhere |
| `drop.blood` | files and pictures that are dropped on a node, pasted, or dragged out |
| `file_drop.blood` | files that a browser of files takes by their paths, and lends |
| `glass.blood` | glass and materials, declared as views |
| `look.blood` | how the Mac looks now: appearance, accent, accessibility options, system colors |
| `menu_host.blood` | the menu bar, context menus, alerts, file panels and the photo picker as data |
| `menu_drawn.blood` | the menus and alerts that the window draws by itself where the system has none: what it shows, and its answer |
| `menu_kept.blood` | the menus, alerts, file panels and photo pickers of a window without a screen, for a tool to answer |
| `picture.blood` | pictures by name, which the renderer paints, keeps and lets fade in when they come late |
| `regions.blood` | regions of a window that the keyboard goes to as one. Each remembers its control, and none is lost when what has the keyboard goes away (`View.focus_region`, `View.main_stop`, `Cmds.focus_in`) |
| `stops.blood` | where Tab and the arrow keys take the keyboard, also to what is scrolled away (`View.arrow_keys`) |
| `touch.blood` | which control is pressed, held and for how long, dragged or focused, for `draw` |
| `walk.blood` | a row of buttons that is one stop for Tab, with the arrow keys inside it |
| `window/surface_cover.blood` | whether the window draws something over a native surface, and where it has the pointer there (`SurfacePlacement.covered`, `parts`) |
| `window/surface_views.blood` | native views in the places of surfaces: where the shell puts them, and which one has the keyboard (`MacViewHost`) |
| `field/area.blood` | the editor of many lines |
| `field/enter.blood` | what a field of one line selects when it gets the keyboard |
| `field/leave.blood` | keeps the unfinished text of an input method when its field is left |
| `field/line_spots.blood` | where the letters of a field of one line are, for input methods and assistive apps |
| `field/line_press.blood` | the mouse in fields of one line |
| `field/press.blood` | what a held press selects, for both kinds of editor |
| `field/text_input.blood` | tells input methods and the clipboard about an editor that the app draws itself |
| `key_layout.blood` | where the shortcuts are on keyboards that type other signs than an American one (`ui.KeyLayout`, `Look.keys`) |
| `field/typing.blood` | takes letters that are typed on a button to an editor with `AreaLook.takes_typing`, and the keyboard with them |
| `field/selected.blood` | what was selected last, and the middle button that pastes it on Linux |
| `host/app.blood` | the app beside its windows: the Dock, its item in the menu bar, and one copy at a time (`AppHost`) |
| `inspect/access_lint.blood` | finds controls that a screen reader can't name |
| `inspect/outline.blood` | what a screen reader finds, as data for tools |
| `motion/roll.blood` | how scrolled content moves by itself, with AppKit's numbers |
| `routing/cursor.blood` | which cursor the pointer has, from what lies under it (`View.cursor`, `View.cursor_in`) |
| `routing/first_press.blood` | the press that brings a window forward, which presses nothing but scrollers and the edges of panes |
| `routing/scroll_input.blood` | wheels, trackpads and keys on scroll views |
| `routing/scrollers.blood` | scrollers: their size, fade, and drags on them |
| `routing/scroll_hold.blood` | keeps the reading position when a scroll view changes its size |
| `slab/fold.blood` | rows that open and close on one spring with the rows around them |
| `slab/lift.blood` | boxes that rise above their neighbours, with a shadow, on the way to a new place |
| `text/commands.blood` | the text commands that a person can put on a key: select a word, a line or a paragraph, change the case |
| `text/key_style.blood` | whose habits the keys follow: a Mac’s, Linux’ or Windows’ |
| `text/flow.blood` | wrapped text for editors: every line's start and every letter's place |
| `text/rich.blood`, `rich_order.blood` | paragraphs that mix fonts, and the order of their lines with Hebrew or Arabic in them |
| `window/probe.blood` | times every frame, for the HUD, benches and replays |
| `window/runner.blood` | the loop over all windows of the app |

C, in `packages/blood/ui/mac`. An `.inc` is a part of `shell_mac.m`, `metal_mac.m`, `a11y_mac.m` or another file, which includes it:

| File | What it does |
| --- | --- |
| `a11y_parts_mac.h`, `a11y_actions_mac.inc`, `a11y_table_mac.inc`, `a11y_text_mac.inc` | what `a11y_mac.m` tells VoiceOver beyond upstream: actions and rotors, tables, and the text of fields |
| `access_probe_mac.m` | a program that prints what VoiceOver is told, for `mac_access_tests.blood` |
| `app_mac.inc` | the app itself as a host without a window, for `host/app.blood` |
| `caret_mac.inc` | blinks the caret of a window at rest |
| `host_numbers_mac.h` | the numbers of drags, menus and panels that the shell and `mac_tests` share |
| `pane_wire_mac.h` | the messages between a window and an app that draws into a pane of it |
| `share_mac.inc` | frames in memory that the GPU reads from two processes |
| `guest_mac.inc` | the app's end: its first window is the pane |
| `panes_mac.inc` | the window's end: events, pictures, menus and focus of its panes |
| `pane_menus_mac.inc` | the menu bar for the pane with the keyboard: Miso Blocks’ menus around those of its app |
| `pane_drops_mac.inc`, `pane_blob_mac.h` | drags over panes and out of them, and more bytes for an app in a pane than a message holds |
| `panels_mac.inc` | the share sheet and Quick Look for files, also for the apps in panes |
| `photos_mac.inc` | the photo picker, which macOS runs beside the app, and the copies of what was chosen |
| `pane_access_mac.inc` | what VoiceOver knows of the apps in panes: the window has a copy of their trees |
| `cursor_mac.inc` | the one place that sets the cursor of the Mac |
| `cover_mac.inc` | leaves out the frames of a window that nobody can see |
| `drag_mac.inc` | the clipboard and drags, for `drop.blood` |
| `file_drags_mac.inc` | drags of files by their paths, for `file_drop.blood` |
| `glass_mac.inc` | splits a frame where glass needs what is under it, and keeps the blurs |
| `keys_mac.inc` | what a key press means: a shortcut, text, or a command of the person's own key bindings |
| `look_mac.inc` | reads the system for `look.blood` |
| `menu_mac.inc` | AppKit's menus, alerts and panels, for `menu_host.blood` |
| `offers_mac.inc`, `offers_mac.h` | tables that packages bring along, such as symbols and painters, found without code that runs at the start |
| `outlines_mac.inc`, `ui_outlines.h` | symbols that a package brings along as outlines, in one or more layers that can have colors or a lighter tone of their own; `packages/blood/codevisor_icons` and `brand_logos` do. Colors can fade along a line or in rings, also into nothing. Linux and Windows lay them on with `ui/outline_colors.h`, and Windows keeps such icons in an atlas of their own |
| `pictures_mac.inc`, `ui_pictures.h` | paints and keeps the pictures of `picture.blood`; programs offer painters |
| `picture_sources_mac.inc` | the pictures that a program makes in its own time, such as thumbnails |
| `place_mac.inc` | puts a window where the last one of its kind was |
| `probe_mac.h`, `probe_mac.m` | the frame records behind `window/probe.blood` |
| `probe_shell_mac.inc` | what a capture needs to know about a window |
| `quit_mac.inc` | answers another program that asks the app to quit, such as the Dock or a logout, with yes or no, and takes SIGTERM for the same question |
| `stacks_mac.c`, `stacks_mac.h` | the second stack that AppKit's menus run on, for `menu_mac.inc` |
| `symbols_mac.inc` | puts SF Symbols in the exact middle of their box: AppKit draws them up to a pixel off, so they are drawn larger and made smaller |
| `surface_views_mac.inc` | the boxes of native views over the Metal view, moved in the transaction of the frame and hidden while something is drawn over them |
| `build-metallib.sh` | builds the shaders. Upstream does it with a command of its own tools since v0.0.27 |
| `uploads_mac.inc` | draws new glyphs and icons into the atlases, which takes less memory than copying |

## States that are ours

Our rule that a state is one enum ([STRUCTURE](STRUCTURE.md)) goes before staying close to upstream. In a merge keep our side of these types, and bring upstream's change into it. `presses_tests.blood` beside each says what a press and a drag has to do after that.

| Type | Upstream | Here |
| --- | --- | --- |
| `kit.navigation.State` | `drag`, `is_drag_cancelled`, `DragState` with `Hand` and a `generation` | `Drag`: `None`, `Held`, `LetGo` while the card fades, `Escaped` |
| `kit.reorder.DragSession` | `item`, `is_dropped`, `cancelled_id`, `last_scroll_ns` | `Hand`: `Empty`, `Holds`, `Dropped` for one frame, `Escaped` |
| `kit.markdown.State` | `pressed`, `is_dragging` | `PressState`: `Up`, `Down`, `Drags` |
| `kit.TooltipState` | `hovered_id`, `text`, `is_due`, `pointer`, `is_hidden` | `Tip`: `None`, `Waits`, `Shows`, `Hidden` |
| `kit.MenuState` | `is_press_drag`, `first_x`, `first_y`, `moved` | `MenuPress`: `Up`, `Opens`, `Rests`, `Drags` |
| `kit.terminal.SelectionDrag` | `pressed`, `has_moved`, `overshoot`, `generation` | `Press`: `Up`, `Down`, `Drags` |
| `kit.video.Player` | `duration`, `early_seek`, `is_seeking`, `frame_rounds` | `Length`: `Unknown`, `Known`, and `Look`: `Rests`, `Seeks`, `Arrives` |
| `kit.DatePicker`, `kit.ColorPicker` | `draft`, `is_invalid` | `Draft`: `None`, `Typed`, `Refused` |
| `transcript.State` | `pressed_at`, `drag`, `has_dragged`, `drag_overshoot`, `thumb_drag` | `Hand`: `Free`, `Pressed`, `Selects`, `Thumb` |
| `ui.tokens.PositionedRun` | `is_atom`, `is_ellipsis`, `atom_id` | `RunKind`: `Text`, `Atom`, `Ellipsis`. The atom is the item at `item_ix`, which has its id |

## What we do differently

What macOS does decides. We keep our side of a conflict in these places.

**Scrolling**
- Past an end, content follows the hand and comes back like in `NSScrollView` (`motion/roll.blood`, `routing/scroll_input.blood`). Upstream's `Overscroll.Stretch`, `Style.overscroll`, `Shown.scales_y` and `Ephemera.pixel_scale` are not here, so `Shown.scale_y_at` is `scale_at`. `LOCK_WAY` and `UNLOCK_NS` are public, because `kit.scroll.HorizontalAreas` picks the way of a gesture by them too. `InputEvent.is_swipe_locked` tells a handler under the pointer that a scroll view has the gesture, so code in a page of the engine lets a swipe down the page go by.
- A step of a mouse wheel eases, unless motion is off. Steps that follow at once stay with the view that the first one moved. They pass to the one around it only after a pause.
- A scroll view that has only a scroller along its bottom doesn't give up or down (`only_goes_sideways`).
- Scrollers are ours (`routing/scrollers.blood`). They end before a round corner of the window. For those that a list draws itself, `Place.edges` says which edges of the window it reaches.
- A line of a mouse wheel is 10 points, as in `NSScrollView`. Upstream moves 40.
- A wheel or pinch passes over controls that are gone but still on the screen (`Scene.pick_wheel`). It asks one `on_input` after the other from the front to the back, also while content moves by itself. Upstream asks only those around the one that let it pass, so the thing behind the edge of a pane never heard of it.
- A scroll view has the wheel in all of its visible rectangle, also over a divider, a gap or a padding where nothing is drawn. An `on_input` behind it isn’t asked as long as the view can scroll that way (`is_behind_scroll_view` in `routing/scroll_input.blood`, tried in `routing/scroll_behind_tests.blood`). One around it still is. Upstream asks both, so what lies under a bar took the wheel between its tabs.
- Content that gets shorter while it is scrolled to its end stops at the new end (`Roll.shortened`). Upstream jumps there.
- `Style.stays_in_sight` keeps one thing in a scroll view visible when the view gets smaller (`routing/scroll_hold.blood`).
- A scroll view with a scroller along its bottom also moves sideways (`ScrollAt.x`).
- With a sheet open, keys scroll only what is in it. `Routing.prepare_at` therefore stages `top_modal` without shortcuts too.

**Drawing**
- Round corners bend like those of macOS, as `corner_edge` in the shaders measures them, and do so unless `Style.squircle` is off. Upstream has quarter circles, and squarer corners that end at the radius where asked. Pills and circles are plain in both.
- What a squircle clips is cut along the inside of its border (`ClipCorners.bend`, `ClipRect.bend`). The functions that clip therefore take `ClipCorners` where upstream's take four radii. Upstream cuts a round arc, which leaves the ground bare in the corners, and has a lint rule against it (`SquircleClip`) that we took out.
- What scrolls sideways fades out at its ends by getting transparent (`ClipCorners.fade`, `ClipRect.fade`), so any ground shows through. `side_fade` in `routing/scrollers.blood` takes the widths from the boxes that `kit.scroll` declares, and with one at `EDGE_CLEAR_KEY` leaves the outer part of a fade empty for an arrow.
- Targets hold encoded sRGB and blend it as it is, as Core Animation does. Upstream blends linear light and corrects its text for that; we don't need its correction.
- A picture is never empty or fades in again because its box changes its size. While the box changes, `View.picture` keeps the size that was painted, and asks for a new one once the box rests or outgrows the picture (`PaintedSize`). Until that is there, the renderer stretches the largest other picture of the same thing (`UiPictureLine`). What no frame shows any more is not painted. `kit.testing.PicturesMock` does the same in tests.
- The renderer says when it could not draw a picture, and whether its file is gone or can't be read (`EV_PICTURE`, `picture_failure` in `pictures_mac.inc`), and the scene keeps that for `View.picture_failure`. Linux and Windows don't say it yet, and stretch a picture that `Picture.fits` asks to show whole. Nothing of ours uses either. A file is tried again when its picture comes back into sight or is asked for in another size, and never while it stays. So a view that shows something else in its place goes on asking for the picture.
- `Picture.fits` shows an image whose size nobody knows whole in its box (`picture_fit`). All others are stretched over theirs, which has their shape.
- Images, icons and thumbnails keep the colors of Display P3. Their texels stay 8 bits a color and are marked as P3 (`TEXELS_P3`, `AtlasEntry.p3`), and the shaders turn them into sRGB with values below 0 and above 1. Only a frame that shows one goes to a target of 16-bit floats (`UiLastFrame.wide`), which takes twice the memory; the layer changes with it. Captures are always sRGB. An outline's mesh is always P3. The colors of styles are still sRGB, and so are the light and blur of glass. Upstream shows everything in sRGB.
- Images, icons and thumbnails keep the colors of Display P3. Their texels stay 8 bits a color and are marked as P3 (`TEXELS_P3`, `AtlasEntry.p3`), and the shaders turn them into sRGB with values below 0 and above 1. Only a frame that shows one goes to a target of 16-bit floats (`UiLastFrame.wide`), which takes twice the memory; the layer and the surfaces of panes change with it. Captures are always sRGB. A painter gets a P3 bitmap from `ui_picture_context_for`, and an outline's mesh is always P3. The colors of styles are still sRGB, and so are the light and blur of glass. Upstream shows everything in sRGB.
- Text has CoreGraphics' weight for its color, so light text is heavier, and each weight has its own glyphs in the atlas. Ascent and descent are whole points.
- Text moves as a shift from where it rests. Icons are up to 256 pixels.
- System colors come from `Look`: labels, selection, and a 3 point focus ring directly around the control (`FOCUS_OUTSET`). `ui.Theme` has our colors.
- There are raised rows with a shadow, and dotted surfaces.
- A shadow is drawn as far as it can be seen (`shadow_reach`), and has no line where a round corner begins. The noise against banding is half a step of the encoded color.
- What clips a line of text leaves half a point under it and goes to whole pixels, because descents are rounded and lines rest on whole pixels. Upstream cuts at the box of the line, which takes the bottom off a “g”.
- Wrapped text gets a point more of height (`UI_FRAME_SLACK`), because Core Text drops a last line that misses its box by a rounding error.
- A symbol with a size of its own is drawn at that size, without upstream's margin of 8 %. The atlas of icons starts at 1024 pixels (`ICON_ATLAS_INIT_SIZE`).
- A box can move its drawn sides on a spring (`Style.resize`), enter later than others (`enter_after`), and drop at once what leaves it (`swap_children`). One that fills the width is at its new place at once when that width changes, as beside a divider.
- A moving canvas that is scrolled away, hidden or faded out doesn't keep the window awake, and a window that only waits for a timer rests until it is due (`RunDriver.rest_ms`).
- The clock of a scene catches up before a message or a draw that no event carries (`Scene.catch_up`, `Scene.woken_ns`), as it does for an event. Upstream leaves it at the last frame, so after a rest what a worker's message starts, a spring, an animation or a timeout, is over at once.
- After a frame, events wait for the next refresh of the display, so that a trackpad doesn't queue up frames that nobody can see (`link_lingers`).
- A spring ends a hundredth of a point before its target (`eps_of`), but content that comes back from past an end a quarter (`BOUNCE_DONE`). Upstream ends it a quarter of a point before, as Android does, which is a jump of half a pixel here.
- A frosted box (`Style.frost`) says in `Style.veil` how it blurs what is under it, and `fs_edge` does it step by step as AppKit's layers do on macOS 27.2. A scroll edge (`Veil.Bar`) is a narrow blur that gets narrower towards the end of the bar, with some of a wide one. Each box sees only what is inside it, as in AppKit, so each has a place of its own on a sheet with nothing around it (`FilmSheet` in `mac/glass_mac.inc`), and is blurred again only when something under it changes. The texels of a bar's sheet are 1 point: with wider ones, or with few samples far apart, words under a bar turn into a grid that jumps while they scroll.
- Materials are those of `NSVisualEffectView`, one a line in the table in `glass.blood`, with the numbers of AppKit's own layers. `View.material_within` shows what the window drew under it: a Gaussian of 29 points, more color, a fill, and a lightest or darkest tone. In a window that isn't active, and with Reduce Transparency, it is a plain color. `View.material` is for what lies directly on the window. It is always plain, because Metal can't see the desktop behind the window. For the same reason materials lack the tint of about 5 % that macOS takes from the desktop picture.
- `mac_tests/native.m` draws every bar and material with AppKit and with our shaders over the same pictures, and fails when they differ by more than 1 of 255 on average or by more than 14 anywhere. Glass is judged with `legible` off, on displays with one and with two pixels for each point. On an even ground its rim may differ by 24, and in a window that isn't active glass may differ by 2 on average. It can print the numbers, as the head of the file says. After an update of macOS they say what Apple changed. It has AppKit's layers drawn into a texture by `CARenderer`; the apps don't, because the layers inside are private.
- Glass and materials are ours (`glass.blood`, `mac/glass_mac.inc`). Glass shows what the same frame drew under it, blurred and bent at the rim. Its optics began as a port of ZeroKit's (`THIRD_PARTY_NOTICES.md`) and are now fitted to pictures of `NSGlassEffectView` on macOS 27.2. For each stop of the frame, `glass_near` draws what is under the glass with a texel for each point, and `glass_blur` makes six blurred levels of that, redrawn whole when something that glass can see changes. The rim is as wide and bends as much as half the height of the glass says, up to a limit (`glass_body`), as do how far large glass looks past its edge and how far the colors around it reach in: the formulas are those of AppKit's own layers. The dark line around it is a point wide on every display. It has the shadow of AppKit's glass by itself: next to none up to a shorter side of 64 points, and from 160 on the one that a lift of 0.5 gives (`natural_lift`). Give glass a `lift` only when it floats higher than that. Words and symbols on it can have vibrant ink (`Color.vibrant`), which adds light to the glass or takes it away in the pass that is open anyway. How frosted it is goes from the Mac's clear glass to its regular one (`GlassLook.frost`), and a theme chooses (`Metrics.glass_frost`). A held thumb is a lens (`GlassLook.lens`), which makes what is under it smaller and parts its colors along the rim, as AppKit's switch does. The thumb of a slider is another one (`Lens.Clear`), that only bends at its rim, with the numbers of an NSSlider. The chosen one of tabs is `Lens.Sharp`: the tone of regular glass without its blur, as in an NSSegmentedControl of the role tabs. A lens reads a copy of every pixel under it (`glass_sharp`), because it doesn't blur, and a stop of the frame that has only lenses makes no blur. A press can send a ripple through glass (`GlassLook.ripple`). In a window that isn't active, glass is flat, as AppKit's is (`LIQUID_FLAT`): it has other tones, no light along its rim, no shadow, and nothing of what lies around it. Clear glass is blurred there. AppKit's flat glass blurs only what lies inside its edge and ours also what is next to it, which shows a little in small pieces. A thumb that is held stays a lens. The shader for Linux and Windows does the same.
- Some things about glass are our choice and not Apple's behaviour, so that words on it can be read. Small pieces, such as a toolbar's buttons, turn to the light or the dark look by what lies under them (`kit.adaptive_glass`, `Metrics.glass_adapts` switches it off); Apple's keep the window's look. The GPU measures the brightness when it blurs (`fs_look`), nobody waits for it, and an event tells the app only when it has clearly changed. And dark glass is dimmed further over bright things (`glass_dim`), and light glass with less frost gets lighter over dark ones, so that labels keep a contrast of 4.5 and secondary text one of 3 over any color. The last two are off in the Mac theme, whose glass looks as Apple's does, unless Increase Contrast is on: `GlassLook.legible` and `Metrics.has_legible_glass`.
- Without a GPU of Apple's, clear glass shows a slightly blurred copy instead of what is under it. The window has one Metal layer, and none of macOS's glass or vibrancy, so a see-through sidebar is a solid tone. Upstream's `set_glass`, `set_overlay_hits` and overlay layer are gone. A native view that the app puts where a surface is (`View.surface`, `MacViewHost`) lies over the Metal layer, in a box that the shell cuts to the part of the surface on screen. It moves in the transaction of the frame that has it there (`WindowHost.place_surfaces`, called by `Window.present` just before it presents), and is hidden while the frame draws something over it: whatever paints after the surface or in the overlay layer (`SurfacePlacement.covered`). The app draws a picture of it under the surface, which shows then. Linux has no native views: what a program of its own draws for a surface, a guest, is a picture in the frame, so it stays live under a menu (`linux/guests.h`). There the pointer is the guest's except where the app has it (`SurfacePlacement.parts`). Upstream has neither the fields nor the call.
- The caret of a window at rest blinks by drawing the last frame again with the caret lighter or darker (`mac/caret_mac.inc`, `QUAD_CARET`). Nothing is laid out for that. Upstream's `FieldBlink` and `FieldFocus` are gone.
- A window that nobody can see draws nothing, and its motion ticks slowly until it shows again, once a second if it never ends (`mac/cover_mac.inc`). So does one whose display is gone, and each window draws once when displays wake or change. `MISO_BACKGROUND=1` turns that off for captures.
- After five seconds, a window at rest keeps only the picture it shows: not its other drawables, nor its blurs. A blinking caret needs them, so a window with one keeps them.

**Menus without a system's**
- On Linux a drag has no files that are still to come. A picture without one is written into a folder that only this person can read, once the other app asks for its address, and the folder goes when the app ends. What the person holds says how files are taken, as in file managers there: Ctrl copies, Shift moves, and both together make a link. Wayland's compositors see those keys alone and have no links.
- `CAP_DRAWN_MENUS` and `CAP_DRAWN_ALERTS` say that a host has no menus or no alerts. Linux has neither, and Windows has no alerts. The app asks as on the Mac (`cmds.context_menu`, `cmds.pop_up`, `cmds.alert`), `View.native_ask` says what is open, `kit.native_layer` draws it, and `cmds.answer_native` answers. The same path answers for `./b drive`, so a tool sees the menu that a person sees. A window that never draws the layer gets no menus there, and a question in it would wait for ever. So every window of an app needs one, on every page that it can show.
- An alert can have one box to tick (`Alert.box`), for “Do not ask me again”. Its message comes before the one of the button, and only if that button sends one: who goes back has answered nothing.
- The commands that macOS handles by itself (`MenuCommand.Cut`, `.SelectAll` and so on) become ordinary rows of such a menu, and the ones with no meaning outside macOS are left out.

**Input**
- `Look.window_buttons` tells an app whether the window's three buttons lie over its content: not in full screen, and not in a pane of another window.
- A press on the title bar moves the window only where nothing takes the mouse (`press_is_free`, then `WindowHost.move_window`). A control that is off takes it too. `View.moves_window` is for what covers content that scrolled under the bar.
- A press on an empty part of the window leaves the keyboard, and its ring, where they are. So does one on a control with `keep_focus`, also when its `on_input` takes the press.
- The click that brings a window forward presses nothing, except a scroller or the edge of a pane (`routing/first_press.blood`). With Command held it leaves the window behind, on glass too.
- Keys go through the person's own key bindings, and an input method is offered every key without Command while an editor has the caret, and hears the modifier keys (`mac/keys_mac.inc`). The menu bar is offered shortcuts without Command too, and Cmd+` stays with macOS. The shell tells an input method when the caret moved, and where each letter is, marked ones too (`View.text_spot`), so its candidates stay beside them.
- Declaring a field of one line measures it with the host, through the cache that `View.text_flow` uses. Upstream leaves that to the app, with `TextField.layout`, and otherwise gives every letter the same width.
- Control on a PC is `ui.Mods.cmd`, so `cmd+n` is ⌘N on a Mac and Ctrl+N there, and the key with the logo is `ui.Mods.ctrl`, which the desktop keeps. Both shells say what is held and nothing else. What needs Control itself asks `ui.control_key`, and what has other keys there asks `ui.key_style` (`text/key_style.blood`): an editor for Home, End and Ctrl with an arrow (`keys_of_mac`), and a terminal for its clipboard, since its program gets Ctrl+C (`View.text_terminal`, `terminal_clipboard_key`).
- `View.key_first` hears a key before what has the keyboard, and `View.any_key` every key, for sequences such as Ctrl-B then %. While there is an `any_key`, keys skip the menu bar and input methods (`IME_HOLDS_KEYS`).
- An editor whose letters are commands says so with `View.text_commands` (`IME_COMMANDS`). Keys then skip input methods but not the menu bar, Option types the letter of the layout, and an accent doesn’t wait for a letter.
- What is a word, for a double-click and for Option with an arrow, follows TextKit 1 (`EditClass` in `text/edit_core.blood`). Upstream has only words, spaces and symbols. Here the scripts of Japanese and Korean are apart, a sign such as `×` or `™` is a word by itself, and a double-click takes one symbol and not a row of them. Of upstream we have that punctuation of every script ends a word, and the signs that stand before digits.
- `View.text_input` is our editor (`field/area.blood`). With the focus in one, the clipboard is read at once. An app can read it too, when a person asks for that (`Cmds.read_clipboard`).
- On Linux selected text can be pasted with the middle button in any app, without copying it (`CAP_SELECTED_TEXT`, `field/selected.blood`). Fields and editors with `View.text_input` take part on their own. What selects text in another way calls `Cmds.select_text` once the selection has settled. The middle button goes to what is under it first, so a program in a terminal keeps it. Over other text that can be changed it is a press with the left button and then `Input.Paste`, and a terminal gets the text at its own cursor. The window does this itself, so nothing has to handle the middle button for it, and where the desktop has it switched off nothing happens.
- The menu bar comes from the app (`mac/menu_mac.inc`). Context menus carry symbols, headers, destructive items and standard commands (wire version 2). A submenu can be filled when it opens (`Menu.later`, `Cmds.fill_menu`): AppKit tracks a menu on a stack of its own, so the app goes on and its answer changes the open menu. `Cmds.menu_over` opens one with an item on the words of its control. A menu opens at the control whose press or click sent the message (`Scene.popup_place`), also when the app asks for it a little later, and one that pulls down is where an `NSPopUpButton` has it: `mac_tests/menu_place.m` compares them. An `NSMenuItem` has one key: in a menu that opens at a place and has a longer shortcut, all shortcuts are part of the titles, behind a tab that ends in one column (`align_shortcuts`). In an alert Return presses the first button that isn't destructive, also a cancel button, which keeps Escape (`set_default_button`). macOS 27 hides the images of menu items, except those with a color of their own, which we ask it to show. Undo and Redo are on only when they would do something, and Hide and Quit name the app. While the window has a sheet, one of macOS or one it draws (`has_sheet`), its items are off, except those marked `Menu.app_wide`, and so are Close and Full Screen.
- While a pane has the keyboard, the menu bar is Miso Blocks’ menu, one with the name of its app, the app's other menus and the rest of Miso Blocks’ (`mac/pane_menus_mac.inc`). Menus with the same title become one. Of two items with the same shortcut Miso Blocks’ keeps it, and Close Window of the app closes its pane.
- Files and pictures come from the clipboard and from drags (`drop.blood`, `mac/drag_mac.inc`). Every text field takes dropped text and links, and selected text can be dragged to move or copy it. Over a pane its app takes the drag, and one that begins there is the window's, which macOS asks for (`mac/pane_drops_mac.inc`).
- A field with a selection shows no caret, as on a Mac. A right click in a field of one line opens its menu, and selects the word under it first (`menu_in_field`).
- A shortcut arrives as it is written for an American keyboard, whatever the person's keys type (`as_written` in `window/core.blood`, `Look.keys`). Menus get the key that is printed there (`menu_on`). The hosts only tell what each key types (`blood_ui_key_layout`), and a change of it is a change of the look. Upstream has the character of the key, so `[` can't be pressed on many keyboards.
- An editor with `AreaLook.takes_typing` gets what is typed or pasted while a button has the keyboard (`field/typing.blood`): the nearest by the regions around both, and then the one used last. Keys of the window come first. The Mac's input method hears of the editor already on the button (`IME_ELSEWHERE`) and gets only letters there, so a composition goes on when the keyboard moves. Upstream loses these letters.
- A window can have regions (`regions.blood`). `Cmds.focus_in` gives one the keyboard, and it passes it on to what had it there last, or to its main control. When what has the keyboard goes away, the region keeps it. Upstream loses it then. A window without regions is as upstream's.
- Of two containers that bind the same key, the one closest around the keyboard hears it (`nearness`). Upstream takes the first that is declared.
- `Cmds.focus` waits up to half a second for a control that can't be seen yet (`FocusWait`), and selects the text of a field of one line. The last fields keep their selection for `Cmds.focus_back`.
- A pointer that stays within 4 points still clicks a control that slid away from under it (`CLICK_SLOP`).
- After `Cmds.revoke` a held press goes on without its control, and what lies under the pointer hears the button come up.
- Tab also gets to controls that a scroll view has scrolled away, and scrolls to the one it reaches (`stops.blood`). Upstream goes around those in sight. Control-Tab leaves an editor that types tabs. A control pressed by a key looks pressed for a moment (`TAP_NS`).
- A window can answer shortcuts itself that the menu bar has too (`Window.set_own_keys`). Each is one number, the key with its modifiers from bit 24 on, and not a record: the host compares it whole, and an app in a pane sends the same number to its window. Another form needs a new `PANE_VERSION`. Command-Option with Left or Right passes a field by. The Menu key of a PC keyboard arrives as Shift-F10.
- A move of the mouse says when no button is down (`UI_MOVE_FREE`), because a menu or a drag can keep the release. The pointer hides while a person types, until it moves.
- A full queue of events keeps menu choices and drops too (`ui_inbox.h`).
- The cursor belongs to what lies under the pointer (`routing/cursor.blood`). A node has one by its role, with `View.cursor`, or in places with `View.cursor_in`; what can be pressed has the arrow. Each frame asks the nodes on screen, also when nothing is drawn, and a press keeps its cursor until the button is up. Upstream's `View.cursor` field is gone. On the Mac only `mac/cursor_mac.inc` sets the cursor, again after each event of the mouse if something else changed it, and there are no cursor rects. It leaves the edges of the window, menus, sheets and drags to AppKit. Dividers have macOS 15's cursors for columns and rows, with one arrow where they only go one way.
- The button under a mouse's wheel arrives as `Middle`. Further buttons do nothing.
- Clicks count up within the time that the person set for a double-click (`Look.double_click_ns`).
- A gesture that ends over a view that takes the wheel still lets go of stretched content.
- The owner doesn't want spelling, autocorrect, Writing Tools, Look Up or Services. Don't take upstream's work on them.

**Accessibility**
- A box without a name isn't in the tree; what is in it counts as its parent's. There are more roles (their numbers are below), text ranges, help, heading levels and "open the shortcut menu". `inspect/access_lint.blood` finds controls without a name.
- A list whose numbered rows can be chosen is a table with rows, cells and one column, as `NSTableView` has it. VoiceOver says what is in a cell and never the cell's own name, so the words of a row are a text in its cell, and its buttons are actions of the row. The index of a row counts the drawn rows, which are the only ones that VoiceOver gets; a longer list says the place itself.
- A list to read, such as a chat, is a group of its texts and buttons, which VoiceOver walks one by one. Its cursor sets the focus on whatever it reaches, and the list scrolls by that (`window/reader_scroll.blood`). What isn't in the tree doesn't exist for a screen reader, so there always has to be a next element beyond the window: `View.reader_in` says that the cursor of a screen reader is in a list, and then the chat draws one more window of rows on each side, with one row more however tall they are. Who only comes to the list begins with what shows (`View.reader_at`). VoiceOver asks dozens of things for each step: `ui_mac_a11y_answer` gives who asks up to 8 ms more in each frame, and after a step the app has its turn before the answer (`on_a11y_action` in `mac/shell_mac.m`), so that VoiceOver's frame is where the list went. `View.on_reader` tells a node what the cursor came to, so that it can go there by itself, as the chat does for headings that are far away; any other list gets the turn of a wheel. A test walks a list to its end with `TestWindow.walk_reader` (`kit/testing/reader.blood`).
- VoiceOver keeps quiet about a row that the arrows choose while a text field has the keyboard, and about a dialog inside the window. The host announces both. None of this shows in a tree: listen to it when you change it.
- Each control offers only the actions and states it has. The words of a control aren't said again by the text inside it. Search and secret fields have roles of their own, and only what opens says whether it is open.
- An app in a pane sends its tree to the window, which shows it to VoiceOver inside a group with the app's name. An action there goes back as an event and gives the pane the keyboard. Only the pane with the keyboard has a focus and makes announcements (`mac/pane_access_mac.inc`).
- Bit 16 of a node's flags is `COLLAPSED` here, and `HAS_MENU` and `MENU_BUTTON` take the bits that upstream has free (`sem.blood`). Upstream's `SELECTABLE`, which has bit 16, is gone, because the role says it. Merged code that sets the number instead of the name would call a row collapsed.
- **The numbers of the roles differ from 12 on** (`UI_A11Y_ROLE_*` in `ui_host_abi.h`). 12 is a check box here and a radio button upstream; 13 is a radio button here and an image upstream; an image is 22 here. Merged code has to use the names, and a new role of upstream's needs a free number.
- VoiceOver's increment and decrement move a slider, and widen the pane on either side of a divider.
- On Linux we speak AT-SPI ourselves (`linux/a11y*.c`), without ATK or GTK. The app sends the same tree as on the Mac, and the host keeps it, but says nothing and answers nobody until a screen reader runs. What has the keyboard and where the caret is are told once the app rests (`a11y_settle`), when the window shows what the reader then asks about.
- AT-SPI counts letters, and the app UTF-16 (`a11y_text.c`). Where a line wraps, `View.text_spot` has the same place twice: as the end of one line, and then as the start of the next.
- A divider is a split pane there, because Orca doesn't say where a separator is. A switch is a toggle button, because its own role is newer than the readers people have. Wayland tells no window where it is, so positions count from the corner of the window there.

**Host functions**
- We have more of them, and `ui_host_abi_gen.h` declares those of `ui.WindowHost`. The ones for captures and tests are declared where they are used, in `window/probe.blood` and `drop.blood`. After a change to one, or to a struct that C or Metal shares, `./b headers` writes that file, `mac/ui_types.h` and `mac/ui_types.metal.inc` from the Blood. Tests in `window_host_tests.blood` and `gpu_abi_tests.blood` fail when one is old.
- The messages about drags are structs in front of their texts: `LentFile` (`file_drop.blood`), `ParcelHead`, `CarriedHead` and `DraggedLine` (`drop.blood`), which C reads with `wire_struct`. They go to apps in panes as they are, so another layout needs a new `PANE_VERSION`. A test in `drop_host_tests.blood` has their bytes.

**Windows**
- A window that closed and opens again has the keyboard where it was, with the same text selected, unless the app gives it to something else (`Runner.return_focus`).
- The host remembers where the windows of each `WindowSpec.kind` were (`mac/place_mac.inc`, `linux/desktop.c`), for the copies of `./b dev` by the worktree in their Info.plist. On the Mac there is a place for each set of displays, with the display, the size and whether the window filled the screen. So a window that had to move when a display was unplugged is back where it was once that returns. Without a place for these displays the newest one counts, made to fit. `WindowSpec.former_kind` is the name under which AppKit kept the frame for the Swift app, for the first start after the update.
- With `MISO_OPEN_WITHOUT_FOCUS` the first window shows without taking the keyboard from another app (`mac/shell_mac.m`).
- When another program or a logout asks the app to quit, it closes its windows and then says yes (`mac/quit_mac.inc`). With `Shell.on_quit` the app is asked first and can say no, which stops a logout. SIGTERM asks the same way, also on Linux, where a session says no more than that when the person logs out. The screen going away there counts as the same.
- The first window of a kind stands in the middle, no larger than its display has room for. When macOS makes a window smaller than the app asked, the app gets the real size.
- Captures and replays can stop the clock of the app, hide time from it, and let pictures come late (`window/probe.blood`). `RunMarks` holds when each part of a turn began, for the frame records.
- `ui.app.Runner` (`window/runner.blood`) runs all windows of an app as equals. It is smaller than upstream's.
- **An app can live without a window** (`Shell.lives`): in the Dock, or with an item in the menu bar. Then it is in the Dock only while it has a window. It is a host like a window (`blood_ui_app_open`), with an inbox and a scene but nothing to draw on, so quitting, alerts, menus, timers and the clipboard work there as they do in a window. The Runner answers what belongs to no window in the window in front, and in the app's own scene when there is none. Only then does an alert stand alone. What happens outside all windows, such as news from a server, reaches the state with `ui.app.send_alone`.
- `ui.claim_app` lets one copy of an app run. It locks the file that the Swift app locks, so the two keep each other out as well. A second copy wakes the first and ends. A link that the second was started with goes to the first, where `ui.opened_link` gives it to the app, like every link that the system opens with the app.
- Windows have a role (`WindowRole`): main, auxiliary like Settings, or floating over all apps. A floating one moves by any place that is free and opens where it was. Only main windows fill the screen. `Shell.on_key` says which window has the keyboard. Without a screen that is the one that came to the front last.
- **On another system** `AppHost` is four functions. `open` is needed, since the Runner waits on it without windows; `windows/app.inc` and `linux/host.c` have it. `show_in_dock` is 0 where there is no Dock. `set_item` is an icon in the tray, and with 0 an app in the menu bar ends with its last window, because nobody could reach it. On Windows the icon still belongs to a window and goes with it (`windows/tray.inc`), so `set_item` has to take it over there. On Linux it is a StatusNotifierItem that the tray finds over D-Bus (`linux/tray.c`), and the app goes on also where there is no tray, as another start of it brings its window. `claim` is 0 until it can tell, and the app starts then. On Linux it locks the file too, and the second copy asks the first over D-Bus to come to the front, with the desktop's token for the click (`linux/copies.c`). `CAP_DOCK_ICON` says whether an app can wait in the Dock.

**Tests that Blood can cache**
- `Scene.headless` opens a window for a test that takes nothing from the process, so `blood test` can keep its verdict (see “Tests” in [STRUCTURE.md](STRUCTURE.md)). A view counts the tokens of its groups itself, from its id (`view_gen` in `view.blood`); upstream asks `std.sync.next_unique_id` for each. `Backend.image_stamp` says when images were last live, for `FakeShell` always the same.
- Where the engine puts text together it doesn't reserve room for it, because `std.text.reserve` has the same effect on a verdict. A splice allocates once more for that.

**What apps can also ask for**

Small additions in upstream's files, which apps or our own files use:

- `Font.tabular_digits` works on the Mac too, in measuring and in drawing (`FACE_TABULAR` in `mac/metal_mac.m`). Upstream has it only on Android.
- Text has italic faces (`FACE_ITALIC`, `FACE_MEDIUM_ITALIC`, `FACE_BOLD_ITALIC`), and `Window.font` takes a face with its weight (`WindowFace`). Symbols have nine weights and AppKit's three scales (`SYMBOL_*`).
- A place in a line knows both edges of its letter (`GlyphStop.lo` and `hi`), for text of two directions.
- Double-clicks and Option with an arrow go by the words of the Mac: kana, Kanji and Hangul apart, and `main.rs` as one (`EditClass`).
- A spring can be held by a hand (`View.spring_held`), have two tokens at once (`View.spring_lanes`), say its speed (`View.spring_speed`) and all of its state (`View.spring_state`), set out from somewhere when it is new or its room changes (`start` of `View.spring_held`), and go along with the room it is laid out in (`room` of `View.spring`).
- `Cmds.focus_back`, `Cmds.focus_caret` and `Cmds.scroll` move the focus and scroll views. What `Cmds.scope` runs may change the caller's variables, so its result isn't said to come `from { body }`. A drag says how far it strayed and what it began with (`DragEvent.strayed`, `View.drag_from`).
- The trackpad's pinch is an event (`EV_PINCH`), and an assistive app can select text (`EV_SELECT`).
- **Event numbers from 1024 on are ours:** `EV_LOOK`, `EV_SELECT`, `EV_DROP`, `EV_PINCH`, `EV_GLASS`, `EV_ACTIVE` and `EV_PICTURE`, which is 1029 in Miso and 1031 here. Upstream's desktop hosts count up from 1 and its phones from 256, where it has an `EV_SELECT` and an `EV_PINCH` of its own. A new event of ours takes the next free number here, in `ui_host_abi.h` and in the Blood, and `window_host_tests.blood` checks that both agree.
- A color in vibrant ink (`Color.vibrant`) keeps that mark in `a`, which is then 2 or more. **Merged code that reads `c.a` as the opacity is wrong here:** it has to call `Color.alpha`, and `Color.is_vibrant` tells the two apart.
- A stroke can empty itself or fade like the spoke of a spinner (`Drift.Drain`, `Drift.Fade`). A turn of `Drift.Spin` takes whole microseconds, so that it is where it was after any number of them.
- A text command that a person put on a key of their own arrives as `KeyIn.Command`, while an editor has the caret. `on_input` also gets the phases of a wheel, pastes, drops and selections.
- An app can copy and cut text itself (`Cmds.copy_text`, `Cmds.cut_text`), and ask what time the frame has (`Cmds.now`).
- A menu can have a row of symbols (`Menu.row`) and the icon of a file or an app (`Menu.icon_of`), and its labels keep emoji that are joined from several.
- `View.describe_role`, `describe_name`, `describe_help`, `describe_place` and `describe_stop` tell a screen reader what a node is, and `View.describe_heading` how deep a heading is.
- A field that nobody measured shows its text without a caret, and `Scene.step` fails for it in tests. It also fails for something that is painted too late to show (`lost_paints`). `Scene.show` steps like a window, and `Scene.spoken` reads what a screen reader finds.
- Arrow keys go to the nearest control on that side in a container with `View.arrow_keys`, unless what has the keyboard uses them itself.
- Tab passes a control by with `View.skip_tab`, and stops at one with `View.always_tab` also without Keyboard Navigation.
- `View.vw` and `vh` can only be read in `packages/blood/ui`. An app asks with `View.width` and `View.height`, which have it drawn again when the window has another size. Upstream lets it read the fields, and a resize then only lays out again what was declared for the old size.
- A draw can tell the app something that has to be answered before the frame shows (`View.tell_first`). The step then starts over, at most `MOST_FIRST` times a frame.
- A binding can hear a key before what has the keyboard (`View.key_first`, `View.any_key`), or keep every key in the window (`View.hold_keys`). `KeyTurn` says which.
- A window can be one without minimizing and tabs, as for Settings (`WINDOW_AUXILIARY`).
- Of the boxes with the same `Style.exit_group`, one that left goes at once while another is here, so that a menu doesn't fade over the next one.
- Only what left by itself fades out (`departure` in `slab/motion.blood`). When a node's parent went too, the topmost node that left decides for all that was in it: with `fade_exit` everything fades along with it, without it everything goes in the same frame. An overlay leaves as a layer of its own, and what is in a box that hands on its shared tag rides along as before. A ghost goes at once when the node it was in does (`Shown.ghost_owner`). Upstream fades every node with `fade_exit`, also those of a page that another one replaced, which left the words of its fields over the new page. `fade_enter` already worked so: a node fades in only under a parent that was there. A node that comes back while it fades goes on from the opacity of the last frame and never gets darker first, and `View.place_of` still has the `rect` of one that fades, with nothing of it `seen`.
- What is under a pointer that rests is looked up again in every frame that lays content out, not only after a scroll or a slide, so that `View.hover_within` is right in the frame after a page changed under it. `Scene.exiting_count` says how many nodes still fade out, for tests.
- `Style.raised` draws a box over the rest of its layer, as one in the air is, without its shadow: what fades out is drawn after everything that is there, and would lie on neighbors that move into its place.
- `View.drop_memos` forgets every row that `col_rev` and `row_rev` kept.
- Scrolling past the end gives way as `NSScrollView` does for a trackpad (`RUBBER` is 0.075), not as UIKit does for a finger.

**Limits**
- Menus go 32 deep and hold 4096 items (`MAX_MENU_DEPTH`, `MAX_MENU_NODES`).
- An accessibility tree is at most 512 deep (`A11Y_MAX_DEPTH`), since it can come from another process.
- A frame can measure more text (`MAX_MEASURE_ENTRIES`, `MAX_MEASURE_BYTES` and `MAX_MEASURE_PENDING`). `ui.Style` is larger, and tests that hold its size have ours.

## Our changes inside upstream's Mac files

These are the edits in `shell_mac.m`, `metal_mac.m` and `a11y_mac.m` themselves, which a merge can conflict with. "Dev" is upstream's `dev` branch, read on 26 December 2026.

| What | Why | Dev |
| --- | --- | --- |
| Quitting asks the app, and answers yes or no | a logout must stop when a person cancels | has another way: it always answers that the app quits, so keep ours |
| Display P3 in images and icons | photos look as in other Mac apps | no |
| Encoded sRGB targets, CoreGraphics' weight of text, whole ascents | text and colors as in other Mac apps | no |
| Glass, edges and pictures in the middle of a frame | see "Drawing" above | no |
| Frames that nobody sees are left out, and drawables given back | battery and memory | no |
| The person's key bindings, secure input, places of letters | typing as in other Mac apps | no |
| Input methods and assistive apps can replace a part of the text, all of it or nothing | dictation corrects words, and a full queue must not make it hit others | no: it ignores the part they name |
| The app's own menu bar, menus, panels and alerts | upstream has a fixed menu bar | no |
| Drags of files, pictures and text | see "Input" above | no |
| Windows remember their place, and move by free parts of the title bar | as in other Mac apps | no |
| A zoom begins in the poll after the double click, and the app draws in every step of a resize (`windowDidResize:`) | the animation of a zoom never waits, so the window showed an empty part until it ended | no |
| More roles, actions, tables, rotors and text for VoiceOver | see "Accessibility" above | no |

Sizes of text and symbols are in 64ths of a point (`size_milli`). Those of symbols have our three flags in the top bits, so a symbol is at most 128 points large, and `IconRun.size_pt` leaves the flags out.
