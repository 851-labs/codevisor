# Codevisor icons

One source for the icons of every Codevisor client.

## Design rules

- **Shoulders and feet.** Bodies are round at the top and firm at the bottom, as in the Codevisor mark and the mascot.
- **One eye.** The part that is alive is a solid dot: the hub of the gear, the commit where you are, the light of a server, the eye of a bot.
- **Channels.** When filled, a shape falls into tiles with one unit between them, as the mark does.
- **Soft square ends.** Strokes are cut straight with a small radius, like the letters beside them.
- **The weight of the text.** Strokes are as wide as the upright strokes of the letters: 1.1, 1.36 and 1.58 units for Regular, Medium and Semibold.
- **Equal size.** On the grid of 16, a circle is 13.1 wide, a square 11.9, a wide shape 14.9 × 11.3 and a tall one 10.9 × 13.7. The grid is 16 points at 13 point text, and its middle lies at the middle of the capitals.
- **No more detail than 11 points can show.** The room between two strokes is at least one unit where both run side by side.

Every shape is drawn from its own geometry. Other sets are only for comparing quality.

## How it works

`symbols/` holds the drawings. A drawing lists lines and polygons whose corners have radii, for a pen of any width. The pen makes outlines that are linear in the weight, so all weights have the same commands. An icon has layers with names. A layer is primary or secondary, for a quiet tone, and can move on its own.

The pen has five ways to draw:

- `line` and `ring` are strokes. Their places are the middle of the stroke, so they stay when the weight grows.
- `solid` fills a polygon and is as large as the `ring` around it.
- `mass` fills a polygon that already has its outer size at Regular, and grows with the weight as a ring does.
- `plain` fills a polygon that is the same at every weight.
- `dot` is an eye.

`cut` turns ink into holes. They must lie inside the ink of their layer and not over one another, because the direction of an outline decides what is a hole. For the same reason, shapes that are cut out are drawn as one outline, such as the arrow in the send button.

`node design/icons/build.ts` writes to `design/icons/generated`:

- `codevisor_icons.c`: outlines for the Blood renderer, by names such as `codevisor.archive`, `codevisor.archive.fill` and `codevisor.archive.quiet`.
- `CodevisorIcons.ttf`: a variable font from weight 400 to 600. From U+E000 come all outlined icons in the order of `symbols/index.ts`, then the filled ones.
- `CodevisorIcons.xcassets`: symbol sets for the iPhone app. Xcode mixes three drawings of each symbol in steps of its own. Their strokes in `symbolset.ts` come from measuring what it draws, so that Regular, Medium and Semibold get the strokes above. Heavier and lighter weights work, but nobody has drawn for them.
- `svg/`: one file for each icon, variant and weight.

`source/fit.ts` fits an icon to the pixels of a normal screen at 11 to 16 points. The pictures below show it. No client uses it yet: a renderer would run it when it draws at a scale of 1.

## Names

An icon has the name of what it means, not of what it looks like: `delete`, not `trash`. `symbols/sf-symbols.ts` says which icon takes the place of each SF Symbol in the apps, so that a client can switch by that table.

## Look at them

On a Mac, `node design/icons/tools/sheet.ts` draws all icons in light and dark, large, at 12 points and on a normal screen, and then a window that uses them. Give it names to draw only those. The pictures go to `design/icons/generated/pictures`.

With `--beside-sf-symbols` it draws them next to the SF Symbols they replace. Apple doesn't allow those to be shared, so that picture stays on your computer: Git ignores the folder, and nothing in it may be committed.
