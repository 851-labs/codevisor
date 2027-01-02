#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
. "$root/packages/blood/scripts/compiler.sh"
node "$root/packages/blood/scripts/linux/pdfium.mjs"
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
"$BLOOD_CC" -std=c23 -O1 -Wall -Wextra -Werror "$here/pdf.c" "$here/pdf_test.c" "$root/packages/blood/ui/linux/raster.c" \
    -lwuffs -lm -ldl -lpthread -o "$folder/draw"
cp "$root/build/libpdfium.so" "$folder/"
fail() { echo "pdf: $1" >&2; exit 1; }
cat >"$folder/two.pdf" <<'PDF'
%PDF-1.4
1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj
2 0 obj <</Type/Pages/Count 2/Kids[3 0 R 4 0 R]>> endobj
3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 100 200]/Contents 5 0 R>> endobj
4 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 100 200]/Rotate 90/Contents 5 0 R>> endobj
5 0 obj <</Length 28>> stream
1 0 0 rg 0 0 100 100 re f  
endstream endobj
trailer <</Root 1 0 R>>
PDF
side() { od -An -tu1 -j"$1" -N4 "$2" | awk '{ print $1 * 16777216 + $2 * 65536 + $3 * 256 + $4 }'; }
[ "$("$folder/draw" "$folder/two.pdf" 1 "$folder/1.png")" = 2 ] || fail "it says how many pages there are"
[ "$(side 16 "$folder/1.png")x$(side 20 "$folder/1.png")" = 1024x2048 ] || fail "the longest side has 2048 pixels"
[ "$("$folder/draw" "$folder/two.pdf" 2 "$folder/2.png")" = 2 ] || fail "the second page is there too"
[ "$(side 16 "$folder/2.png")x$(side 20 "$folder/2.png")" = 2048x1024 ] || fail "a page that is turned is shown turned"
[ "$("$folder/draw" "$folder/two.pdf" 3 "$folder/3.png")" = 0 ] || fail "there is no third page"
[ ! -e "$folder/3.png" ] || fail "and nothing is left of it"
echo "no PDF" >"$folder/words.pdf"
[ "$("$folder/draw" "$folder/words.pdf" 1 "$folder/4.png")" = 0 ] || fail "words are no PDF"
[ "$("$folder/draw" "$folder/two.pdf" 1 "$folder/1.png")" = 0 ] || fail "nothing is replaced"
echo "pdf: ok"
