// An app in a pane that lies, floods or hangs does no harm to the window or to the other panes.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#include "shell_mac.m"
#include "panes.h"

static uint32_t port_count(void) {
    mach_port_name_array_t names = NULL;
    mach_port_type_array_t types = NULL;
    mach_msg_type_number_t n = 0, m = 0;
    CHECK(mach_port_names(mach_task_self(), &names, &n, &types, &m) == KERN_SUCCESS);
    (void)vm_deallocate(mach_task_self(), (vm_address_t)names, n * sizeof *names);
    (void)vm_deallocate(mach_task_self(), (vm_address_t)types, m * sizeof *types);
    return n;
}

// ---- The apps

static mach_port_t new_right(void) {
    mach_port_t port = MACH_PORT_NULL;
    CHECK(mach_port_allocate(mach_task_self(), MACH_PORT_RIGHT_RECEIVE, &port) == KERN_SUCCESS);
    CHECK(mach_port_insert_right(mach_task_self(), port, port, MACH_MSG_TYPE_MAKE_SEND) == KERN_SUCCESS);
    return port;
}

static void send_raw(void *m, size_t size) {
    mach_msg_header_t *h = m;
    h->msgh_size = (mach_msg_size_t)size;
    h->msgh_remote_port = g_guest.to_window;
    (void)mach_msg(h, MACH_SEND_MSG | MACH_SEND_TIMEOUT, h->msgh_size, 0, MACH_PORT_NULL, 5000, MACH_PORT_NULL);
}

static PaneHead head_of(PaneSays says) {
    return (PaneHead){
        .mach = { .msgh_bits = MACH_MSGH_BITS_SET(MACH_MSG_TYPE_COPY_SEND, 0, 0, MACH_MSGH_BITS_COMPLEX), .msgh_id = PANE_VERSION },
        .body = { .msgh_descriptor_count = 1 },
        .port = { .disposition = MACH_MSG_TYPE_COPY_SEND, .type = MACH_MSG_PORT_DESCRIPTOR },
        .says = says,
    };
}

static void send_title(const char *title) { (void)guest_say((PaneSays){ .kind = PANE_TITLE }, title, strlen(title)); }

// Menus in menus in menus, titles that are no text, and a new bar over and over.
static void send_menus(uint8_t *big) {
    size_t n = 0;
    while (n + 5 <= PANE_BYTES) { big[n] = 3; memset(big + n + 1, 0, 4); n += 5; }
    (void)guest_say((PaneSays){ .kind = PANE_ASK, .a = UI_ASK_BAR, .b = 900 }, big, n);
    float at[4] = { 1, 1, 10, 10 };
    memmove(big + sizeof at, big, n - 20);
    memcpy(big, at, sizeof at);
    (void)guest_say((PaneSays){ .kind = PANE_POPUP, .a = 901 }, big, n - 20);
    const uint8_t no_text[] = { 3, 2, 0, 0xFF, 0xFE, 1, 0, 0xC0, 1, 1, 7, 0, 0, 0, 3, 0, 0xED, 0xA0, 0x80, 4 };
    (void)guest_say((PaneSays){ .kind = PANE_ASK, .a = UI_ASK_BAR, .b = 902 }, no_text, sizeof no_text);
    // Thousands of items, again and again.
    n = 0;
    big[n++] = 3; big[n++] = 1; big[n++] = 0; big[n++] = 'M'; big[n++] = 0; big[n++] = 0;
    while (n + 10 <= PANE_BYTES) { big[n] = 1; big[n + 1] = 1; memset(big + n + 2, 7, 4); big[n + 6] = 1; big[n + 7] = 0; big[n + 8] = 'x'; n += 9; }
    for (int i = 0; i < 300; i++) (void)guest_say((PaneSays){ .kind = PANE_ASK, .a = UI_ASK_BAR, .b = 1000 + i }, big, n);
    (void)guest_say((PaneSays){ .kind = PANE_OWN_KEYS }, big, PANE_BYTES);
    (void)guest_say((PaneSays){ .kind = PANE_OWN_KEYS }, big, 7);
    memset(big, 0xFF, PANE_BYTES);
}

static void send_tree(AccessHead head, NSData *rest, int64_t len) {
    NSMutableData *all = [NSMutableData dataWithBytes:&head length:sizeof head];
    [all appendData:rest];
    PaneSays says = { .kind = PANE_ACCESS, .c = len ?: (int64_t)all.length };
    (void)pane_send(g_guest.to_window, says, NULL, 0, blob_right(all), 5000u);
}

// Trees whose lengths lie, whose nodes are each other's parents, that grow for ever, and that are junk.
static void send_trees(void) {
    enum { MANY = 20000 };
    NSMutableData *nodes = [NSMutableData dataWithLength:MANY * sizeof(UiA11yNode)];
    UiA11yNode *all = nodes.mutableBytes;
    send_tree((AccessHead){ .nodes = UINT32_MAX, .removed = UINT32_MAX, .text = UINT32_MAX }, nodes, 0);
    send_tree((AccessHead){ .nodes = MANY }, nodes, 100000000);
    send_tree((AccessHead){ .nodes = MANY }, nodes, INT64_MIN);
    send_tree((AccessHead){ .nodes = 1 }, nodes, 0);
    (void)guest_say((PaneSays){ .kind = PANE_ACCESS, .c = 100 }, nodes.bytes, 20);
    // The right to a port, and not to memory.
    (void)pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_ACCESS, .c = 4096 }, NULL, 0, new_right(), 5000u);
    for (uint64_t round = 0; round < 8; round++) {
        for (uint64_t i = 0; i < MANY; i++) {
            all[i].id = round * MANY + i + 1;
            all[i].parent = round * MANY + (i + 1) % MANY + 1;
        }
        send_tree((AccessHead){ .nodes = MANY, .focus = round, .flags = ACCESS_FOCUS }, nodes, 0);
    }
    memset(all, 0xFF, nodes.length);
    send_tree((AccessHead){ .nodes = MANY, .flags = UINT32_MAX }, nodes, 0);
    arc4random_buf(all, nodes.length);
    send_tree((AccessHead){ .nodes = MANY }, nodes, 0);
    for (int i = 0; i < 200; i++) (void)guest_say((PaneSays){ .kind = PANE_ANNOUNCE, .a = 1 }, "\xFF\xFE", 2);
}

// Drags that nobody began, and answers about drags that never were.
static void send_drags(const uint8_t *big) {
    for (int64_t i = -2; i < 100; i++) (void)guest_say((PaneSays){ .kind = PANE_TAKES, .a = i, .b = i }, NULL, 0);
    NSData *junk = [NSData dataWithBytes:big length:PANE_BYTES];
    for (int i = 0; i < 20; i++) {
        (void)blob_send(g_guest.to_window, (PaneSays){ .kind = i % 2 ? PANE_LEND_ONE : PANE_LEND_FILES, .a = i }, junk, 5000u);
        (void)guest_say((PaneSays){ .kind = i % 2 ? PANE_LEND_ONE : PANE_LEND_FILES, .c = -i }, NULL, 0);
    }
}

static void send_junk(void) {
    // Not one of ours: plain, too short, of another version, and far too long.
    mach_msg_header_t plain = { .msgh_bits = MACH_MSGH_BITS_SET(MACH_MSG_TYPE_COPY_SEND, 0, 0, 0) };
    send_raw(&plain, sizeof plain);
    PaneHead m = head_of((PaneSays){ .kind = PANE_TITLE });
    send_raw(&m, offsetof(PaneHead, says));
    m = head_of((PaneSays){ .kind = PANE_TITLE });
    m.mach.msgh_id = 99;
    send_raw(&m, sizeof m);
    uint8_t *big = calloc(1, 200 * 1024);
    m = head_of((PaneSays){ .kind = PANE_TITLE });
    memcpy(big, &m, sizeof m);
    for (int i = 0; i < 100; i++) send_raw(big, 200 * 1024);
    // A length that lies.
    m = head_of((PaneSays){ .kind = PANE_TITLE, .len = UINT32_MAX });
    send_raw(&m, sizeof m);
    m.says.len = 4096;
    send_raw(&m, sizeof m);
    // Memory in place of a right.
    struct { mach_msg_header_t mach; mach_msg_body_t body; mach_msg_ool_descriptor_t ool; PaneSays says; } ool = {
        .mach = { .msgh_bits = MACH_MSGH_BITS_SET(MACH_MSG_TYPE_COPY_SEND, 0, 0, MACH_MSGH_BITS_COMPLEX), .msgh_id = PANE_VERSION },
        .body = { .msgh_descriptor_count = 1 },
        .ool = { .address = big, .size = 200 * 1024, .copy = MACH_MSG_PHYSICAL_COPY, .type = MACH_MSG_OOL_DESCRIPTOR },
    };
    send_raw(&ool, sizeof ool);
    // Rights that nobody asked for, in the message and as the port to answer to.
    for (int i = 0; i < 2000; i++) {
        m = head_of((PaneSays){ .kind = PANE_CURSOR, .a = 2 });
        m.port.name = new_right();
        m.mach.msgh_local_port = i % 2 ? new_right() : MACH_PORT_NULL;
        if (i % 2) m.mach.msgh_bits |= MACH_MSGH_BITS(0, MACH_MSG_TYPE_COPY_SEND);
        send_raw(&m, sizeof m);
        (void)mach_port_mod_refs(mach_task_self(), m.port.name, MACH_PORT_RIGHT_RECEIVE, -1);
        (void)mach_port_deallocate(mach_task_self(), m.port.name);
    }
    // The right kind of message with nonsense in it.
    for (uint32_t kind = 0; kind < 100; kind++) {
        if (kind == PANE_HELLO || kind == PANE_BYE) continue;
        for (int64_t a = -1; a < 3; a++) (void)guest_say((PaneSays){ .kind = kind, .a = a * 0x7FFFFFFFFFLL, .b = -a, .c = a, .f = NAN }, big, kind % 7);
    }
    UiImeCursor caret = { .x = NAN, .y = INFINITY, .w = -1, .h = NAN, .active = UINT32_MAX, .sel_start = UINT32_MAX };
    (void)guest_say((PaneSays){ .kind = PANE_CARET }, &caret, sizeof caret);
    UiTextSpot spots[3] = { { 5, NAN, 0 }, { 1, INFINITY, 0 }, { UINT32_MAX, 0, 0 } };
    (void)guest_say((PaneSays){ .kind = PANE_SPOTS }, spots, sizeof spots);
    float at[5] = { NAN, 0, 1e30f, -1e30f, 0 };
    (void)guest_say((PaneSays){ .kind = PANE_POPUP, .a = 1 }, at, sizeof at);
    memset(big, 0xFF, 1000);
    for (int i = 0; i < 300; i++) (void)guest_say((PaneSays){ .kind = PANE_ASK, .a = i % 6, .b = i }, big, 1000);
    (void)guest_say((PaneSays){ .kind = PANE_WANTS_TICKS, .a = 0 }, NULL, 0);
    (void)guest_say((PaneSays){ .kind = PANE_TITLE }, big, 1000);
    send_menus(big);
    send_trees();
    send_drags(big);
}

static void send_surface(NSDictionary *what, int64_t nth) {
    IOSurfaceRef s = IOSurfaceCreate((__bridge CFDictionaryRef)what);
    if (!s) return;
    (void)pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_FRAME, .a = nth % 4, .b = nth }, NULL, 0, IOSurfaceCreateMachPort(s), 5000u);
    CFRelease(s);
}

static NSDictionary *surface(uint32_t format, size_t w, size_t h, size_t element, size_t row) {
    return @{ (id)kIOSurfaceWidth: @(w), (id)kIOSurfaceHeight: @(h), (id)kIOSurfaceBytesPerElement: @(element),
              (id)kIOSurfaceBytesPerRow: @(row), (id)kIOSurfacePixelFormat: @(format) };
}

static void send_surfaces(void) {
    int64_t n = 0;
    send_surface(surface('BGRA', 400, 400, 1, 400), ++n);       // Rows that are too short.
    send_surface(surface('BGRA', 101, 40, 4, 404), ++n);        // Rows that the GPU can't read.
    send_surface(surface('BGRA', 20000, 2, 4, 80000), ++n);
    send_surface(surface('BGRA', 1, 1, 4, 16), ++n);
    send_surface(surface('RGBA', 64, 64, 4, 256), ++n);
    send_surface(surface('RGhA', 64, 64, 8, 512), ++n);
    send_surface(surface('L008', 64, 64, 1, 64), ++n);
    send_surface(surface(0, 64, 64, 4, 256), ++n);
    send_surface(@{ (id)kIOSurfaceWidth: @64, (id)kIOSurfaceHeight: @64, (id)kIOSurfacePixelFormat: @((uint32_t)'420v'),
                    (id)kIOSurfacePlaneInfo: @[ @{ (id)kIOSurfacePlaneWidth: @64, (id)kIOSurfacePlaneHeight: @64, (id)kIOSurfacePlaneBytesPerElement: @1 },
                                                @{ (id)kIOSurfacePlaneWidth: @32, (id)kIOSurfacePlaneHeight: @32, (id)kIOSurfacePlaneBytesPerElement: @2 } ] }, ++n);
    for (int i = 0; i < 20; i++) (void)pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_FRAME, .b = ++n }, NULL, 0, new_right(), 5000u);
    send_surface(surface('BGRA', 48, 32, 4, 256), ++n);
    // Older than the last, so it is passed over.
    send_surface(surface('BGRA', 96, 96, 4, 384), 3);
}

static int rogue(const char *role) {
    if (strcmp(role, "wordless") == 0) { sleep(600); return 0; }
    CHECK(guest_waits());
    if (strcmp(role, "mirror") == 0) {
        // The window writes to itself.
        (void)pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_HELLO }, NULL, 0, g_guest.to_window, 1000u);
        g_guest.to_window = MACH_PORT_NULL;
        sleep(600);
        return 0;
    }
    (void)pane_send(g_guest.to_window, (PaneSays){ .kind = PANE_HELLO }, NULL, 0, new_right(), 1000u);
    if (strcmp(role, "junk") == 0) { send_junk(); send_title("done"); }
    if (strcmp(role, "surfaces") == 0) { send_surfaces(); send_title("done"); }
    if (strcmp(role, "flood") == 0) {
        static uint8_t zeros[PANE_BYTES];
        for (int64_t n = 1;; n++) {
            (void)guest_say((PaneSays){ .kind = PANE_TITLE }, "flood", 5);
            (void)guest_say((PaneSays){ .kind = PANE_SPOTS }, zeros, sizeof zeros / 12 * 12);
            send_surface(surface('BGRA', 200, 200, 4, 832), n);
            (void)guest_say((PaneSays){ .kind = PANE_WANTS_TICKS, .a = n % 2 }, NULL, 0);
        }
    }
    sleep(600);
    return 0;
}

// ---- The window

static pid_t pid_of(uint64_t pane) { return pane_of(pane)->pid; }
static bool gone(pid_t pid) { return kill(pid, 0) != 0 && errno == ESRCH; }

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc > 1) return strcmp(argv[1], "echo") == 0 ? echo_app() : rogue(argv[1]);
        start();
        uint64_t friend = start_sized(g_host, 1u, 200u, 200u, "echo");
        blood_mac_pane_place(friend, 0, 0, 200u, 200u, 1u);
        expect_title(friend, @"-");
        CHECK(wait_for(^{ return (bool)(blood_mac_pane_picture(friend) != 0u); }, 10.0));
        uint32_t ports = port_count();

        uint64_t pane = start_sized(g_host, 2u, 200u, 200u, "junk");
        blood_mac_pane_place(pane, 200, 0, 200u, 200u, 1u);
        blood_mac_pane_focus(g_host, pane);
        expect_title(pane, @"done");
        CHECK(blood_mac_pane_over(pane) == 0u && blood_mac_pane_picture(pane) == 0u);
        pid_t first = pid_of(pane);
        CHECK(blood_mac_pane_drop(pane) == 1u);
        CHECK(blood_mac_pane_over(pane) == 1u && blood_mac_pane_drop(pane) == 0u);
        kill(first, SIGKILL);
        CHECK(wait_for(^{ return gone(first); }, 5.0), "a zombie is left");

        pane = start_sized(g_host, 2u, 200u, 200u, "surfaces");
        blood_mac_pane_place(pane, 200, 0, 200u, 200u, 1u);
        for (int i = 0; i < 200 && ![title_of(pane) isEqualToString:@"done"]; i++) {
            HostEvent some[64];
            draw_panes(2u);
            (void)blood_ui_poll(g_host, 5u, some, 64u);
        }
        expect_title(pane, @"done");
        CHECK(wait_for(^{ return (bool)(blood_mac_pane_picture(pane) == ((uint64_t)48 << 32 | 32u)); }, 5.0), "%llx", blood_mac_pane_picture(pane));
        draw_panes(2u);
        pid_t second = pid_of(pane);
        blood_mac_pane_drop(pane);
        kill(second, SIGKILL);

        // The window and the other pane go on beside a flood.
        pane = start_sized(g_host, 2u, 200u, 200u, "flood");
        blood_mac_pane_place(pane, 200, 0, 200u, 200u, 1u);
        expect_title(pane, @"flood");
        blood_mac_pane_focus(g_host, friend);
        int turns = 0;
        double began = NSProcessInfo.processInfo.systemUptime, longest = 0, last = began;
        HostEvent some[64];
        while (last < began + 2.0) {
            if (turns == 5) [NSApp postEvent:key_event(NSEventTypeKeyDown, @"\r", kVK_Return, 0u) atStart:NO];
            draw_panes(2u);
            @autoreleasepool { (void)blood_ui_poll(g_host, 5u, some, 64u); }
            turns++;
            double now = NSProcessInfo.processInfo.systemUptime;
            longest = MAX(longest, now - last);
            last = now;
        }
        CHECK(turns > 60, "%d turns in 2 s, the longest took %.0f ms", turns, longest * 1000);
        CHECK([title_of(friend) hasSuffix:@" kd"] || [title_of(friend) hasSuffix:@" k0:d"], "%s", title_of(friend).UTF8String);
        pid_t third = pid_of(pane);
        blood_mac_pane_drop(pane);
        kill(third, SIGKILL);
        CHECK(wait_for(^{ return gone(third); }, 5.0));

        // One that says nothing, and one that has the window write to itself.
        for (int i = 0; i < 2; i++) {
            pane = start_sized(g_host, 2u, 200u, 200u, i ? "mirror" : "wordless");
            blood_mac_pane_place(pane, 200, 0, 200u, 200u, 1u);
            blood_mac_pane_focus(g_host, pane);
            for (int k = 0; k < 50; k++) press(@"\r", kVK_Return, 0u);
            CHECK(blood_mac_pane_over(pane) == 0u);
            pid_t pid = pid_of(pane);
            kill(pid, SIGKILL);
            CHECK(wait_for(^{ return (bool)(blood_mac_pane_over(pane) == 2u); }, 5.0));
            blood_mac_pane_drop(pane);
        }
        CHECK(start_sized(g_host, 2u, 0u, 200u, "echo") == 0u && start_sized(77u, 2u, 200u, 200u, "echo") == 0u);
        CHECK(blood_mac_pane_start(g_host, 2u, 9u, 9u, (const uint8_t *)"/none", 5u, NULL, 0u) == 0u);
        (void)wait_for(^{ return false; }, 0.3);
        uint32_t after = port_count();
        CHECK(after < ports + 60u, "%u ports, and %u before", after, ports);
        fprintf(stderr, "flood: %d turns in 2 s, longest %.1f ms; ports %u then %u\n", turns, longest * 1000, ports, after);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}
