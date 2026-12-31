// See offers_mac.h. Included by outlines_mac.inc.
#include "offers_mac.h"
#include <dlfcn.h>
#include <mach-o/getsect.h>
#include <mach-o/loader.h>

const void *ui_offers(const char *kind, size_t size, size_t *count) {
    *count = 0;
    Dl_info here;
    if (dladdr((const void *)ui_offers, &here) == 0) return NULL;
    unsigned long bytes = 0;
    const void *offers = getsectiondata((const struct mach_header_64 *)here.dli_fbase, "__DATA", kind, &bytes);
    if (offers) *count = bytes / size;
    return offers;
}
