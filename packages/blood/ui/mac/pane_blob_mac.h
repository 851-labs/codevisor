// More bytes than a message between a window and an app in a pane holds: pages of memory, which a message has the right to.
#pragma once
#include <mach/mach_vm.h>
#include "pane_wire_mac.h"

enum { PANE_BLOB_BYTES = 128 * 1024 * 1024 };

// The right to a copy of `data`, for pane_send, or none.
static mach_port_t blob_right(NSData *data) {
    mach_vm_address_t at = 0;
    memory_object_size_t size = mach_vm_round_page(data.length);
    mach_port_t right = MACH_PORT_NULL;
    if (data.length == 0 || data.length > PANE_BLOB_BYTES) return MACH_PORT_NULL;
    if (mach_vm_allocate(mach_task_self(), &at, size, VM_FLAGS_ANYWHERE) != KERN_SUCCESS) return MACH_PORT_NULL;
    memcpy((void *)at, data.bytes, data.length);
    if (mach_make_memory_entry_64(mach_task_self(), &size, at, VM_PROT_READ, &right, MACH_PORT_NULL) != KERN_SUCCESS) right = MACH_PORT_NULL;
    (void)mach_vm_deallocate(mach_task_self(), at, mach_vm_round_page(data.length));
    return right;
}

// `says.c` is the length.
static bool blob_send(mach_port_t to, PaneSays says, NSData *data, uint32_t wait_ms) {
    says.c = (int64_t)data.length;
    mach_port_t right = blob_right(data);
    return (data.length == 0 || right != MACH_PORT_NULL) && pane_send(to, says, NULL, 0, right, wait_ms);
}

// What came, or nil. It is read once and by the kernel: whoever sent it may still write to it, or it may be a file that is
// shorter by now.
static NSData *blob_read(const PaneSays *says, mach_port_t right) {
    if (says->c == 0) return [NSData data];
    if (right == MACH_PORT_NULL || says->c < 0 || says->c > PANE_BLOB_BYTES) return nil;
    mach_vm_address_t at = 0;
    mach_vm_size_t size = mach_vm_round_page((mach_vm_size_t)says->c), got = 0;
    if (mach_vm_map(mach_task_self(), &at, size, 0, VM_FLAGS_ANYWHERE, right, 0, true, VM_PROT_READ, VM_PROT_READ, VM_INHERIT_NONE) != KERN_SUCCESS) return nil;
    NSMutableData *data = [NSMutableData dataWithLength:(NSUInteger)says->c];
    kern_return_t kr = data ? mach_vm_read_overwrite(mach_task_self(), at, data.length, (mach_vm_address_t)data.mutableBytes, &got) : KERN_NO_SPACE;
    (void)mach_vm_deallocate(mach_task_self(), at, size);
    return kr == KERN_SUCCESS && got == data.length ? data : nil;
}
