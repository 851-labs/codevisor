// Finds the offers of mac/offers_mac.h in a program for Linux. The linker marks where the section of each kind begins
// and ends, and a kind that nobody offers has neither mark.
#include <string.h>
#include "../mac/offers_mac.h"

#define MARKS(kind) extern const char __start_##kind[] __attribute__((weak)); extern const char __stop_##kind[] __attribute__((weak))
MARKS(ui_outlines);

const void *ui_offers(const char *kind, size_t size, size_t *count) {
    const struct { const char *kind, *from, *to; } all[] = {
        { "ui_outlines", __start_ui_outlines, __stop_ui_outlines },
    };
    *count = 0;
    for (size_t i = 0; i < sizeof all / sizeof all[0]; i++) {
        if (strcmp(all[i].kind, kind) != 0 || !all[i].from) continue;
        *count = (size_t)(all[i].to - all[i].from) / size;
        return *count ? all[i].from : NULL;
    }
    return NULL;
}
