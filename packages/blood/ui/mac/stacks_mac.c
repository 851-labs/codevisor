// Apple's own switch between stacks. It is in C and not in assembly, because Blood keeps no test result for a package
// that links assembly: every test of every app would run again after any change.
//
// It is a file of its own, because ucontext.h changes what the headers after it declare.
#define _XOPEN_SOURCE 700
#define _DARWIN_C_SOURCE
#include "stacks_mac.h"
#include <stdint.h>
#include <sys/mman.h>
#include <ucontext.h>
#include <unistd.h>

// Deprecated since 10.6 in favor of threads, but AppKit runs only on the main one.
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static ucontext_t g_caller, g_second;

bool ui_stack_make(void (*run)(void)) {
    size_t size = 8u << 20, top = 64u << 10;
    uint8_t *base = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANON, -1, 0);
    if (base == MAP_FAILED) return false;
    (void)mprotect(base, (size_t)sysconf(_SC_PAGESIZE), PROT_NONE);
    if (getcontext(&g_second) != 0) { (void)munmap(base, size); return false; }
    // It writes zeros over all that it is told of. The stack grows down from there through the rest, whose memory is
    // only taken when it is used, to the page that nothing may touch.
    g_second.uc_stack.ss_sp = base + size - top;
    g_second.uc_stack.ss_size = top;
    g_second.uc_link = NULL;
    makecontext(&g_second, run, 0);
    return true;
}

void ui_stack_enter(void) { (void)swapcontext(&g_caller, &g_second); }
void ui_stack_leave(void) { (void)swapcontext(&g_second, &g_caller); }
