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

static pid_t askingProcess(void) {
    CGWindowListOption shown = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(shown, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        if (![window[(id)kCGWindowOwnerName] isEqual:@"universalAccessAuthWarn"]) continue;
        return [window[(id)kCGWindowOwnerPID] intValue];
    }
    return 0;
}

static void ask(Permission permission) {
    NSRunningApplication *question = [NSRunningApplication runningApplicationWithProcessIdentifier:askingProcess()];
    if (question) {
        [NSApp yieldActivationToApplication:question];
        [question activateWithOptions:0];
        return;
    }
    if (permission == Accessibility) {
        NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
        AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
    } else {
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ CGRequestScreenCaptureAccess(); });
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (!allowed(permission) && !askingProcess()) openPane(permission);
    });
}

static bool startAgain(void) {
    NSProcessInfo *info = NSProcessInfo.processInfo;
    NSBundle *bundle = NSBundle.mainBundle;
    if (!bundle.executablePath || !info.arguments.count) return false;
    NSArray *given = [info.arguments subarrayWithRange:NSMakeRange(1, info.arguments.count - 1)];
    NSMutableArray *command = [NSMutableArray new];
    if ([bundle.bundlePath.pathExtension isEqual:@"app"]) {
        [command addObject:@"/usr/bin/open"];
        [info.environment enumerateKeysAndObjectsUsingBlock:^(NSString *name, NSString *value, BOOL *stop) {
            (void)stop;
            if (![name hasPrefix:@"CODEVISOR_"]) return;
            [command addObjectsFromArray:@[@"--env", [NSString stringWithFormat:@"%@=%@", name, value]]];
        }];
        [command addObject:bundle.bundlePath];
        if (given.count) [command addObject:@"--args"];
    } else {
        [command addObject:bundle.executablePath];
    }
    [command addObjectsFromArray:given];
    NSTask *helper = [NSTask new];
    helper.executableURL = [NSURL fileURLWithPath:@"/bin/sh"];
    NSString *script =
        @"owner=$1; program=$2; shift 2\n"
        @"while /bin/kill -0 \"$owner\" 2>/dev/null; do /bin/sleep 0.1; done\n"
        @"[ \"$1\" = /usr/bin/open ] || exec \"$@\"\n"
        @"for pause in 0.5 1 2 4; do\n"
        @"  \"$@\"; /bin/sleep $pause\n"
        @"  /usr/bin/pgrep -qf \"^$program\" && exit\n"
        @"done";
    NSArray *wait = @[
        @"-c", script, @"start-again", @(info.processIdentifier).stringValue, bundle.executablePath
    ];
    helper.arguments = [wait arrayByAddingObjectsFromArray:command];
    return [helper launchAndReturnError:nil];
}

uint64_t cv_computer_permission(uint64_t permission, uint64_t action) {
    @autoreleasepool {
        if (action == Restart) return startAgain() ? Requested : Unavailable;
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
            if (action == Settings) return openPane(permission) ? Requested : Unavailable;
            if (action != Request) return Unavailable;
            if (granted) return Requested;
            decisions[permission] = Denied;
        }
        dispatch_async(dispatch_get_main_queue(), ^{ ask(permission); });
        return Requested;
    }
}
