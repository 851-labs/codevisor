// Whether macOS opens the app when the person logs in. The numbers are those of `status_of` in login_item.blood.
#import <AppKit/AppKit.h>
#import <ServiceManagement/ServiceManagement.h>
#include <stdbool.h>
#include <stdint.h>

enum { UNAVAILABLE = 0, OFF = 1, ON = 2, NEEDS_APPROVAL = 3 };

// A program outside of an app has no name that macOS could keep.
static bool is_app(void) {
    return NSBundle.mainBundle.bundleIdentifier && [NSBundle.mainBundle.bundlePath.pathExtension isEqualToString:@"app"];
}

uint64_t login_item_status(void) {
    @autoreleasepool {
        if (!is_app()) return UNAVAILABLE;
        switch (SMAppService.mainAppService.status) {
            case SMAppServiceStatusEnabled: return ON;
            case SMAppServiceStatusRequiresApproval: return NEEDS_APPROVAL;
            // It wasn't asked for yet.
            case SMAppServiceStatusNotRegistered: case SMAppServiceStatusNotFound: return OFF;
        }
        return UNAVAILABLE;
    }
}

uint64_t login_item_set(bool on) {
    @autoreleasepool {
        if (!is_app()) return UNAVAILABLE;
        // What it is afterwards says whether that worked.
        if (on) (void)[SMAppService.mainAppService registerAndReturnError:NULL];
        else (void)[SMAppService.mainAppService unregisterAndReturnError:NULL];
        return login_item_status();
    }
}

void login_item_show_settings(void) { [SMAppService openSystemSettingsLoginItems]; }
