#pragma once

// An .inc is one of the files that Blood looks at to decide whether to compile the C again.
static const char ui_shaders_wgsl[] = {
#embed "shaders.wgsl.inc" suffix(,)
    0
};
