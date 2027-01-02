import { copyFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const art = (name) =>
  fileURLToPath(new URL(`../../../apps/client/samples/art/${name}`, import.meta.url))

const onePage = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj
4 0 obj<</Length 43>>stream
BT /F 36 Tf 72 680 Td (Three plans) Tj ET

endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`

const box = `v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
v 0 0 1
v 1 0 1
v 1 1 1
v 0 1 1
f 4 3 2 1
f 5 6 7 8
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8
`

export const layOutFiles = ({ project, home }) => {
  copyFileSync(art("pricing-a.png"), join(project, "page.png"))
  copyFileSync(art("Northern.mp4"), join(project, "motion.mp4"))
  copyFileSync(art("pricing-b.png"), join(project, "before.png"))
  copyFileSync(art("tones.png"), join(project, "after.png"))
  writeFileSync(join(project, "plan.pdf"), onePage)
  writeFileSync(join(project, "prices.csv"), "plan,price\nfree,0\nteam,20\n")
  writeFileSync(join(project, "box.obj"), box)
  mkdirSync(join(home, "Desktop"), { recursive: true })
  copyFileSync(art("Northern.mp4"), join(home, "Desktop", "Recording of the fix.mp4"))
  copyFileSync(art("fans.png"), join(home, "Desktop", "Fan speeds.png"))
}

export const answerWithFiles = `The page is ready:

![The new page](page.png)

It moves like this, and the prices are in [a table](prices.csv):

![Three plans compared](motion.mp4)`

export const answerWithMoreFiles = (home) => `The plan on one page:

![The plan](plan.pdf)

Both versions beside each other:

| Before | After |
| --- | --- |
| ![Two plans](before.png) | ![Three plans](after.png) |

This one is outside of the project:

![Fan speeds](<${join(home, "Desktop", "Fan speeds.png")}>)

And this one is gone:

![The old page](old.png)`

export const answerWithModel = (home) => `The box in 3D:

![The box](box.obj)

And I recorded the fix:

![Recording of the fix](<${join(home, "Desktop", "Recording of the fix.mp4")}>)`
