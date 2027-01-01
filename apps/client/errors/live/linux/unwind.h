#pragma once
#include <dlfcn.h>

#if defined(__x86_64__)
typedef struct { uintptr_t opaque[127]; } linux_cursor;
enum { UNW_X86_64_RIP = 16, UNW_INIT_SIGNAL_FRAME = 1 };
static int (*begin_trace)(linux_cursor *, ucontext_t *, int);
static int (*read_register)(linux_cursor *, int, uintptr_t *);
static int (*next_frame)(linux_cursor *);

static void prepare_unwind(void) {
    static void *library;
    if (library) return;
    library = dlopen("libunwind.so.8", RTLD_LOCAL | RTLD_NOW);
    if (!library) return;
    begin_trace = dlsym(library, "_ULx86_64_init_local2");
    read_register = dlsym(library, "_ULx86_64_get_reg");
    next_frame = dlsym(library, "_ULx86_64_step");
}
static unsigned unwind_local(ucontext_t *context, uint32_t *frames) {
    linux_cursor cursor;
    if (!begin_trace || !read_register || !next_frame ||
        begin_trace(&cursor, context, UNW_INIT_SIGNAL_FRAME) < 0) return 0;
    unsigned count = 0;
    for (int i = 0; i < 64; i++) {
        uintptr_t pc;
        if (read_register(&cursor, UNW_X86_64_RIP, &pc) < 0 || !pc) break;
        if (i) pc--;
        if (pc >= first && pc < last && pc - base <= UINT32_MAX) frames[count++] = pc - base;
        if (next_frame(&cursor) <= 0) break;
    }
    return count;
}
#else
static void prepare_unwind(void) {}
static unsigned unwind_local(ucontext_t *context, uint32_t *frames) {
    (void)context;
    (void)frames;
    return 0;
}
#endif
