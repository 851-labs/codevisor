#import <AppKit/AppKit.h>
#import <Network/Network.h>
#include <stdatomic.h>

static atomic_uint_fast64_t generation;

uint64_t client_path_generation(void) {
    static dispatch_once_t once;
    static nw_path_monitor_t monitor;
    dispatch_once(&once, ^{
        dispatch_async(dispatch_get_main_queue(), ^{
            [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:NSWorkspaceDidWakeNotification
                object:nil queue:nil usingBlock:^(NSNotification *note) { atomic_fetch_add(&generation, 1); }];
        });
        monitor = nw_path_monitor_create();
        nw_path_monitor_set_queue(monitor, dispatch_get_global_queue(QOS_CLASS_UTILITY, 0));
        nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
            if (nw_path_get_status(path) == nw_path_status_satisfied) atomic_fetch_add(&generation, 1);
        });
        nw_path_monitor_start(monitor);
    });
    return atomic_load(&generation);
}
