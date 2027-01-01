#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>

typedef enum { Accessibility = 1, Recording = 2, LocalNetwork = 3 } Permission;
typedef enum { Read, Request, Settings, Restart } Action;
typedef enum { Unknown, NotAsked, Denied, Granted, AfterRestart, Unavailable, Requested } Decision;

static bool allowed(Permission permission) {
    return permission == Accessibility ? AXIsProcessTrusted() : CGPreflightScreenCaptureAccess();
}

static bool openPane(Permission permission) {
    NSDictionary *panes = @{
        @(Accessibility): @"Accessibility", @(Recording): @"ScreenCapture", @(LocalNetwork): @"LocalNetwork"
    };
    NSString *prefix = @"x-apple.systempreferences:com.apple.preference.security?Privacy_";
    NSURL *url = [NSURL URLWithString:[prefix stringByAppendingString:panes[@(permission)]]];
    return [[NSWorkspace sharedWorkspace] openURL:url];
}

static bool relaunch(void) {
    NSProcessInfo *info = NSProcessInfo.processInfo;
    NSURL *executable = NSBundle.mainBundle.executableURL;
    if (!executable || !info.arguments.count) return false;
    NSTask *helper = [NSTask new];
    helper.executableURL = [NSURL fileURLWithPath:@"/bin/sh"];
    NSMutableArray *arguments = [@[
        @"-c", @"owner=$1; shift; while /bin/kill -0 \"$owner\" 2>/dev/null; do /bin/sleep 0.1; done; exec \"$@\"",
        @"relaunch", @(info.processIdentifier).stringValue, executable.path
    ] mutableCopy];
    [arguments addObjectsFromArray:[info.arguments subarrayWithRange:NSMakeRange(1, info.arguments.count - 1)]];
    helper.arguments = arguments;
    if (![helper launchAndReturnError:nil]) return false;
    dispatch_async(dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
    return true;
}

uint64_t cv_computer_permission(uint64_t permission, uint64_t action) {
    @autoreleasepool {
        if (action == Restart) return relaunch() ? Requested : Unavailable;
        if (permission == LocalNetwork && action == Settings) return openPane(permission) ? Requested : Unavailable;
        if (permission != Accessibility && permission != Recording) return Unavailable;
        static Decision decisions[3];
        @synchronized ([NSWorkspace class]) {
            Decision prior = decisions[permission];
            bool granted = allowed(permission);
            if (granted && permission == Recording && prior != Unknown && prior != Granted) {
                decisions[permission] = AfterRestart;
            } else if (granted) {
                decisions[permission] = Granted;
            } else {
                decisions[permission] = prior == Unknown || prior == NotAsked ? NotAsked : Denied;
            }
            if (action == Read) return decisions[permission];
            if (action == Settings || (!granted && prior == Denied)) {
                return openPane(permission) ? Requested : Unavailable;
            }
            if (action != Request) return Unavailable;
            if (granted) return Requested;
            decisions[permission] = Denied;
        }
        if (permission == Accessibility) {
            NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
            AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
        } else {
            CGRequestScreenCaptureAccess();
        }
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            if (!allowed(permission)) openPane(permission);
        });
        return Requested;
    }
}
