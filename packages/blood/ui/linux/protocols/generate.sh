#!/bin/sh
# Makes the C of the Wayland protocols that the host speaks, from the files of wayland-protocols:
# `sh packages/blood/ui/linux/protocols/generate.sh`. It needs wayland-scanner, as in libwayland-dev.
set -eu
cd "$(dirname "$0")"
from=$(pkg-config --variable=pkgdatadir wayland-protocols)
rm -f ./*.h ./*.inc
for path in stable/xdg-shell/xdg-shell stable/viewporter/viewporter stable/tablet/tablet-v2 staging/fractional-scale/fractional-scale-v1 \
    staging/cursor-shape/cursor-shape-v1 staging/xdg-activation/xdg-activation-v1 unstable/xdg-decoration/xdg-decoration-unstable-v1 \
    unstable/xdg-foreign/xdg-foreign-unstable-v2 unstable/xdg-output/xdg-output-unstable-v1 \
    unstable/text-input/text-input-unstable-v3 unstable/primary-selection/primary-selection-unstable-v1 \
    unstable/pointer-gestures/pointer-gestures-unstable-v1; do
    name=$(basename "$path")
    wayland-scanner -s client-header "$from/$path.xml" "$name.h"
    wayland-scanner -s private-code "$from/$path.xml" "$name.inc"
done
