# How it is drawn, and the rules of its design

## Layers

Everything is drawn in one Metal layer, glass and materials too. What a view declares later lies over what came before, and everything with `overlay: true` lies over the rest.

- `kit.Palette.sidebar_background` and the other materials are solid tones from the tokens, because Metal can't see the desktop behind the window. Over something that the window itself drew, use `View.material_within` with the material that AppKit has there.
- `v.glass_panel(…)` and `v.glass` show what the same frame drew under them, blurred, with a bent rim. The frame stops once for each level of glass and goes on with it (`packages/blood/ui/mac/glass_mac.inc`). A blur is kept until something under it changes, so glass over content that rests costs almost nothing.

## Rules

- Look like a Mac app at rest: its metrics, colors, type and wording. Be bolder in motion.
- Every animation is a spring that can be interrupted and keeps its velocity. Reduce Motion replaces movement with a fade.
- Colors, sizes and springs come from `packages/blood/kit`. A view never invents a number that a token has. A corner is one of `p.metrics.radii`, or its own size through `p.clamped_radius`, so that a theme can make it square. A length that equals no token and is used in one place may be a number there; one that repeats gets a name. A heading in a panel over a list starts at `kit.list.TEXT_INSET`, where the words of its rows do. In rows and labels `kit.LABEL_GAP` lies between a mark and its words; controls have the gaps of their AppKit models.
- An idle window draws nothing. A blinking caret only sends the last frame again, and nothing is laid out for it.
- One selection at a time, in lists as in text. A switch to another workspace or chat changes everything at once, without a fade.
- What scrolls under a toolbar gets the soft edge of `kit.scroll`, and what is on the toolbar is on the overlay.
- What belongs to the trailing edge is measured from there, so it doesn't lag when a pane moves.
- Every control works by keyboard (Tab follows Keyboard Navigation in System Settings, as in AppKit), has a name for VoiceOver, and shows focus only for the keyboard. [KEYBOARD.md](../../../apps/client/docs/KEYBOARD.md) has the whole model.
- Native means menus, dialogs, cursors, input methods and the frame of the window. Never embed an AppKit control.

- Icons come from `apps/client/icons`, by what they mean.

## The window

- It opens with 1280 by 820 points. The sidebar and the inspector are beside the page while there is room: the inspector until the window is narrower than 960, the sidebar until 720. Then each is a drawer over the page, one at a time. They come back at 1000 and 760, so that a window dragged around these widths doesn't flicker.
- Every command is in the menu bar with its key, in the palette, and in the tooltip of its button. They read one list.

`./b pictures` compares what the window draws with the approved pictures. [TOOLS.md](TOOLS.md) has the rest.
