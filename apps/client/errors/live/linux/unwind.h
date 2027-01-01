#pragma once
#include <dlfcn.h>

#if defined(__x86_64__)
#define LOCAL_UNWIND "_ULx86_64_"
enum { CURSOR_WORDS = 127, IP_REGISTER = 16 };
#elif defined(__aarch64__)
#define LOCAL_UNWIND "_ULaarch64_"
enum { CURSOR_WORDS = 250, AARCH64_X30 = 30, IP_REGISTER = AARCH64_X30 };
#endif
typedef struct { uintptr_t opaque[CURSOR_WORDS]; } linux_cursor;
enum { UNW_INIT_SIGNAL_FRAME = 1 };
static int (*begin_trace)(linux_cursor *, ucontext_t *, int);
static int (*read_register)(linux_cursor *, int, uintptr_t *);
static int (*next_frame)(linux_cursor *);

static void prepare_unwind(void) {
    static void *library;
    if (library) return;
    library = dlopen("libunwind.so.8", RTLD_LOCAL | RTLD_NOW);
    if (!library) return;
    begin_trace = dlsym(library, LOCAL_UNWIND "init_local2");
    read_register = dlsym(library, LOCAL_UNWIND "get_reg");
    next_frame = dlsym(library, LOCAL_UNWIND "step");
}
static unsigned unwind_local(ucontext_t *context, uint32_t *frames) {
    linux_cursor cursor;
    if (!begin_trace || !read_register || !next_frame ||
        begin_trace(&cursor, context, UNW_INIT_SIGNAL_FRAME) < 0) return 0;
    unsigned count = 0;
    for (int i = 0; i < 64; i++) {
        uintptr_t pc;
        if (read_register(&cursor, IP_REGISTER, &pc) < 0 || !pc) break;
        if (i) pc--;
        if (pc >= first && pc < last && pc - base <= UINT32_MAX) frames[count++] = pc - base;
        if (next_frame(&cursor) <= 0) break;
    }
    return count;
}
