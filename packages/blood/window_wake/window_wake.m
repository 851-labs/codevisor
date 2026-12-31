// Wakes the event loop of the app, from any thread. The loop then takes the events of the workers itself.
#import <AppKit/AppKit.h>
#include <stdatomic.h>

static atomic_bool g_is_pending;

void wake_window(void) {
    if (atomic_exchange(&g_is_pending, true)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        atomic_store(&g_is_pending, false);
        if (!NSApp) return;
        NSEvent *event = [NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
                                       modifierFlags:0 timestamp:0 windowNumber:0 context:nil
                                             subtype:0 data1:0 data2:0];
        [NSApp postEvent:event atStart:NO];
    });
}
