// Chromium and macOS walk the call path on AppKit's own stack, and read the frame above the first one too.
#include "harness.h"
#include <execinfo.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include "stacks_mac.h"

static uintptr_t g_end;
static int g_frames;

static void on_second(void) {
    // The first frame says where the one above it would be.
    g_end = *(uintptr_t *)__builtin_frame_address(0);
    void *path[64];
    g_frames = backtrace(path, 64);
    for (;;) ui_stack_leave();
}

int main(void) {
    CHECK(ui_stack_make(on_second));
    ui_stack_enter();
    CHECK(g_frames > 0);
    // It belongs to the stack, so it isn't luck that somebody can read there, and ends the walk.
    mach_vm_address_t at = g_end - 1u;
    mach_vm_size_t size = 0u;
    vm_region_basic_info_data_64_t info;
    mach_msg_type_number_t count = VM_REGION_BASIC_INFO_COUNT_64;
    mach_port_t object = MACH_PORT_NULL;
    CHECK(mach_vm_region(mach_task_self(), &at, &size, VM_REGION_BASIC_INFO_64, (vm_region_info_t)&info, &count, &object) == 0);
    CHECK(at + size >= g_end, "the stack ends before %lx", g_end);
    uintptr_t above[2] = { 1u, 1u };
    mach_vm_size_t got = 0u;
    CHECK(mach_vm_read_overwrite(mach_task_self(), g_end, sizeof above, (mach_vm_address_t)above, &got) == 0, "nothing lies behind the stack");
    CHECK(above[0] == 0u && above[1] == 0u, "the walk would go on at %lx", above[0]);
    puts("ok");
    return 0;
}
