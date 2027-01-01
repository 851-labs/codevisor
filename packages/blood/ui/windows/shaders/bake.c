// Build tool only. Use the renderer's own pipeline descriptions so Naga
// sees exactly the bindings, shader stages and entry points used at runtime.
#include "../../renderer/renderer.c"

int main(void) {
    WGPUSurface surface = NULL;
    Gpu *g = open_gpu(NULL, &surface);
    if (!g) return 1;
    g->show_format = TARGET_FORMAT;
    for (Pipe p = 0; p < PIPE_COUNT; ++p) {
        if (!pipe(g, p) || g->failed) return 1;
    }
    leave_gpu(g);
    return 0;
}
