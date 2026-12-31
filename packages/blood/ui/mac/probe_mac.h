// Measures frames for the HUD and the bench. Off by default; then each hook is one untaken branch.
#pragma once
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include "../ui_host_abi_gen.h"

// One frame handed to the GPU, which `window/probe.blood` declares.
typedef FrameReceipt UiProbeFrame;

extern bool     g_ui_probe_on;
extern uint64_t g_ui_probe_draws;
extern uint64_t g_ui_probe_wait_ns;
// Time that a capture took, hidden from the app so that motion goes on where it stopped.
extern _Atomic uint64_t g_ui_clock_skew_ns;
// Where blood_ui_stop_clock stopped the clocks, or 0.
extern _Atomic uint64_t g_ui_clock_stopped_ns;
// Windows without a screen don't wait for pictures, as those with one never do. Otherwise each of their frames is
// complete, for a capture.
extern atomic_bool g_ui_pictures_late;

uint64_t ui_probe_clock(void);
static inline void ui_probe_draw(void) { if (__builtin_expect(g_ui_probe_on, 0)) g_ui_probe_draws++; }
static inline void ui_probe_begin(void) { if (__builtin_expect(g_ui_probe_on, 0)) { g_ui_probe_draws = 0; g_ui_probe_wait_ns = 0; } }
static inline uint64_t ui_probe_wait_begin(void) { return __builtin_expect(g_ui_probe_on, 0) ? ui_probe_clock() : 0; }
static inline void ui_probe_wait_end(uint64_t since) { if (since) g_ui_probe_wait_ns += ui_probe_clock() - since; }

#ifdef __OBJC__
#import <Metal/Metal.h>
// Call right before the command buffer is committed or the drawable presented.
void ui_probe_frame(id<MTLCommandBuffer> cb, id<MTLDrawable> drawable);
// The CPU waited since `since` for the picture of that frame.
void ui_probe_waited(uint64_t since);
#endif
