#pragma once
#include <dlfcn.h>
#include <unwind.h>

static _Unwind_Reason_Code (*walk)(_Unwind_Trace_Fn, void *);
static _Unwind_Ptr (*address_of)(struct _Unwind_Context *, int *);
static _Unwind_Word (*stack_of)(struct _Unwind_Context *);

static void prepare_unwind(void) {
    static void *library;
    if (library) return;
    library = dlopen("libgcc_s.so.1", RTLD_LOCAL | RTLD_NOW);
    if (!library) return;
    walk = dlsym(library, "_Unwind_Backtrace");
    address_of = dlsym(library, "_Unwind_GetIPInfo");
    stack_of = dlsym(library, "_Unwind_GetCFA");
}

struct linux_walk { uintptr_t stack; uint32_t *frames; unsigned count, steps; bool is_outside; };

static _Unwind_Reason_Code note_frame(struct _Unwind_Context *context, void *opaque) {
    struct linux_walk *at = opaque;
    int is_interrupted = 0;
    uintptr_t pc = address_of(context, &is_interrupted);
    at->is_outside |= is_interrupted || stack_of(context) >= at->stack;
    if (!at->is_outside) return _URC_NO_REASON;
    if (!is_interrupted) pc--;
    if (pc >= first && pc < last && pc - base <= UINT32_MAX) at->frames[at->count++] = pc - base;
    return ++at->steps < 64 ? _URC_NO_REASON : _URC_END_OF_STACK;
}

static unsigned unwind_local(ucontext_t *context, uint32_t *frames) {
    if (!walk || !address_of || !stack_of) return 0;
#if defined(__x86_64__)
    struct linux_walk at = { .stack = context->uc_mcontext.gregs[REG_RSP], .frames = frames };
#elif defined(__aarch64__)
    struct linux_walk at = { .stack = context->uc_mcontext.sp, .frames = frames };
#endif
    walk(note_frame, &at);
    return at.count;
}
