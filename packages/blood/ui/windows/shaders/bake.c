// Build tool only. Use the renderer's own pipeline descriptions so Naga
// sees exactly the bindings, shader stages and entry points used at runtime.
#include "../../renderer/renderer.c"

int main(void) {
    WGPUSurface surface = NULL;
    Gpu *g = open_gpu(NULL, &surface);
    if (!g || strcmp(g->info.backend, "Direct3D 12") != 0) {
        fprintf(stderr, "Windows shader build requires Direct3D 12 WARP and d3dcompiler_47.dll (FXC). "
                        "Selected backend: %s.\n", g ? g->info.backend : "none");
        return 1;
    }
    g->show_format = TARGET_FORMAT;
    for (Pipe p = 0; p < PIPE_COUNT; ++p) {
        if (!pipe(g, p) || g->failed) {
            fprintf(stderr, "Windows shader build: FXC pipeline %d failed on %s.\n", (int)p, g->info.name);
            return 1;
        }
    }
    leave_gpu(g);
    return 0;
}
