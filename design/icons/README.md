# Codevisor icons

One source for the icons of every Codevisor client.

## Design rules

- **Shoulders and feet.** Bodies are round at the top and firm at the bottom, as in the Codevisor mark and the mascot. Round means a radius of about 2.4 on a window, never a pillow. Small tiles in a group have four equal corners.
- **One eye.** The part that is alive is a solid dot: the hub of the gear, the commit where you are, the light of a server, the eye of a bot.
- **Channels.** When filled, a shape falls into tiles with one unit between them, as the mark does.
- **Soft square ends.** Strokes are cut straight with a small radius, like the letters beside them.
- **The weight of the text.** Strokes are as wide as the upright strokes of the letters: 1.1, 1.36 and 1.58 units for Regular, Medium and Semibold.
- **Equal weight.** No icon in a column may look darker, bigger or emptier than its neighbors. Change the size and the detail inside first. Then `symbols/weights.ts` can make all strokes of an icon a little wider or finer, between 0.88 and 1.1. The grid of 16 is 16 points at 13 point text, and its middle lies at the middle of the capitals.
- **Real curves for natural shapes.** A leaf, a flame or a face is a line through a few points with a direction in each (`source/curve.ts`), not a polygon with round corners.
- **No more detail than 11 points can show.** The room between two strokes is at least one unit where both run side by side.

Every shape is drawn from its own geometry. Other sets are only for comparing quality. The only ones that aren't ours are the logos of harnesses and sandboxes and the signs of file types, because nobody recognizes those by something that we made up.

## How it works

`symbols/` holds the drawings. A drawing lists lines and polygons whose corners have radii, for a pen of any width. The pen makes outlines that are linear in the weight, so all weights have the same commands. An icon has layers with names. A layer is primary or secondary, and can move on its own.

The pen has six ways to draw:

- `line` and `ring` are strokes. Their places are the middle of the stroke, so they stay when the weight grows.
- `solid` fills a polygon and is as large as the `ring` around it.
- `mass` fills a polygon that already has its outer size at Regular, and grows with the weight as a ring does.
- `plain` fills a polygon that is the same at every weight.
- `dot` is an eye.
- `bead` is a dot in a row of them. Its sides are just straight enough to go onto whole pixels, so that all of a row look the same on a normal screen.

`curve` and `loop` in `source/curve.ts` give the pen a bent line through points: `via` passes smoothly, `tip` ends in a sharp point. Keep the points beside a tip at least one unit away from it.

`cut` turns ink into holes. They must lie inside the ink of their layer and not over one another, because the direction of an outline decides what is a hole. For the same reason, shapes that are cut out are drawn as one outline, such as the arrow in the send button.

## States

Icons that change into each other are drawn together, so that a client can turn one into the other by mixing their points. `turnsFrom` says what an icon turns from. Both drawings have the same layers and the same commands.

Some pairs match as they are, such as `sidebar` and `sidebar-closed`, `add` and `close`, or `play` and `stop`. Others get something on top: a slash, or a badge in a corner. `symbols/states.ts` draws them. The slash cuts a channel out of what lies below, and the badge a corner, so that strokes end square beside it. Both need more points than the icon alone. So such an icon has a second drawing that looks like the icon it turns from and has the points of the state. A client would start there: to turn the microphone off, it mixes `microphone-off.from` with `microphone-off`. The Blood package leaves these drawings out until something moves.

`source/cut.ts` cuts the finished outline. A cut can meet a corner at one weight and miss it at another. `source/align.ts` then adds points without length, so that all weights still have the same commands.

## Large drawings

An icon that has to be calm at 11 points can be too simple when it is large. Then `large` holds a second drawing for 20 points and more. `subagents` has one: the small drawing leaves out the legs of the bot. `reasoning` has one too: its lobes are deeper, and the small brain is closer to an oval. The small `offline` has heavier lines, because it says at the end of a row that a machine can’t be reached.

## Shades

A computer can have a weaker fill in its screen, as the Swift app has it where the icon tells which machine something is on. `shade` says what is filled and with how much of the ink, in percent. The Blood package then has the outlined icon once more with that layer below it, such as `codevisor.laptop.shaded`. The fill lies under the strokes up to their middle, so that no light shows between them.

## Weigh them

`node design/icons/tools/weigh.ts` measures how dark each icon looks from a distance and how much ink it has, and names those outside the band. The band is a hint and not a test: a dot, an ant or a dashed circle may lie outside it. So also look at rows of mixed icons, blurred.

## What it writes

`node design/icons/build.ts` writes the Blood package `packages/blood/codevisor_icons`, which is committed:

- `codevisor_icons.c`: outlines for the renderer, by names such as `codevisor.archive`, `codevisor.archive.fill`, `codevisor.subagents.large` and `codevisor.laptop.shaded`.
- `catalog.blood`: an enum with every icon.

It also writes `packages/blood/brand_logos`: the logo of each harness and of those who run sandboxes, by names such as `harness.codex` and `sandbox.modal`. `logos/brands.ts` reads them from the symbols of the Swift app and puts them on our grid. So a new logo goes there, as the README beside `packages/swift/CodevisorUI/Symbols` says. Then run `build.ts`.

And it writes `packages/blood/file_icons`: the signs of file types, such as `file.typescript`, in their own colors, and which file has which. `logos/files.ts` reads both from `packages/swift/CodevisorUI/Sources/CodevisorUI/Resources`, which `scripts/vendor-file-icons.mjs` fills. Some have a second drawing for a light background, `file.js.light`. The engine fills shapes with a color or a fade, and knows no strokes, clips, filters or blend modes. So `logos/picture.ts` turns each SVG into such shapes. What it can't turn is drawn again by hand in `logos/redrawn`. The blue folder in `logos/own` is ours. After an update, look at all of them beside the originals.

The rest goes to `design/icons/generated`, which Git ignores:

- `CodevisorIcons.ttf`: a variable font from weight 400 to 600, with `CodevisorIcons.json`, which says the code of each name.
- `CodevisorIcons.xcassets`: symbol sets for the iPhone app. Xcode mixes three drawings of each symbol in steps of its own. Their strokes in `symbolset.ts` come from measuring what it draws, so that Regular, Medium and Semibold get the strokes above. Heavier and lighter weights work, but nobody has drawn for them.
- `svg/`: one file for each icon, variant and weight.

`source/fit.ts` fits a finished outline to the pixels of a normal screen at 11 to 16 points. The pictures below show it. `packages/blood/ui/outline_fit.h` does the same in the Blood client.

## Names

An icon has the name of what it means, not of what it looks like: `delete`, not `trash`. A state has the name of its icon and an ending:

| Ending                      | Meaning                           | Drawn as                   |
| --------------------------- | --------------------------------- | -------------------------- |
| `-closed`, `-open`, `-exit` | the other side of a pair          | a change of the shape      |
| `-off`                      | does not work, or is switched off | a slash                    |
| `-new`                      | makes a new one                   | a plus in the corner       |
| `-unread`                   | something new is inside           | a dot in the corner        |
| `-alert`                    | needs attention                   | an exclamation mark        |
| `-missing`                  | could not be found                | a question mark or a cross |

`symbols/sf-symbols.ts` says which icon takes the place of each SF Symbol in the apps, so that a client can switch by that table. The apps use a few symbols for two things. `OTHER_MEANINGS` lists them, with the icon for the second one and where it is used.

## Look at them

On a Mac, `node design/icons/tools/sheet.ts` draws all icons in light and dark, large, at 12 points and on a normal screen, and then a window that uses them. Give it names to draw only those. The pictures go to `design/icons/generated/pictures`.

With `--beside-sf-symbols` it draws them next to the SF Symbols they replace. Apple doesn't allow those to be shared, so that picture stays on your computer: Git ignores the folder, and nothing in it may be committed.
