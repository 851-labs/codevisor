#import <AppKit/AppKit.h>
#include <fcntl.h>
#include <libproc.h>
#include <signal.h>
#include <stdatomic.h>
#include <sys/file.h>

static NSString *const Identity = @"com.851labs.HerdMan";
static const NSTimeInterval LongestHandOver = 5;
static const useconds_t LookEvery = 50 * 1000;

static NSString *textOf(const uint8_t *bytes, size_t length) {
    return [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
}

int64_t installed_build(void) {
    NSBundle *app = NSBundle.mainBundle;
    if (![app.bundleIdentifier isEqualToString:Identity]) return 0;
    return [[app objectForInfoDictionaryKey:@"CFBundleVersion"] integerValue];
}

static bool lockWithin(int file, NSTimeInterval limit) {
    NSTimeInterval end = NSProcessInfo.processInfo.systemUptime + limit;
    while (flock(file, LOCK_EX | LOCK_NB) != 0) {
        if (errno != EWOULDBLOCK || NSProcessInfo.processInfo.systemUptime >= end) return false;
        usleep(LookEvery);
    }
    return true;
}

static bool showOther(void) {
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:Identity]) {
        if (app.processIdentifier == getpid() || app.terminated) continue;
        [app activateWithOptions:NSApplicationActivateAllWindows];
        return true;
    }
    return false;
}

int64_t installed_claim(const uint8_t *path, size_t length) {
    int file = open(textOf(path, length).fileSystemRepresentation, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (file < 0) return 0;
    if (lockWithin(file, 0)) return 1;
    if (!showOther() && lockWithin(file, LongestHandOver)) return 1;
    close(file);
    return 0;
}

int64_t installed_has_own_server(const uint8_t *data, size_t length) {
    (void)data;
    (void)length;
    return [NSUserDefaults.standardUserDefaults boolForKey:@"CodevisorUsesStandaloneServer"];
}

int64_t installed_is_own(int64_t process) {
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (process <= 1 || proc_pidpath((pid_t)process, path, sizeof path) <= 0) return 0;
    return [@(path) hasPrefix:[NSBundle.mainBundle.bundlePath stringByAppendingString:@"/"]];
}

int64_t installed_has_window(void) {
    static atomic_bool isAsked, isThere;
    if (!atomic_exchange(&isAsked, true)) {
        dispatch_async(dispatch_get_main_queue(), ^{
            atomic_store(&isThere, NSApp.windows.count > 0);
            atomic_store(&isAsked, false);
        });
    }
    return atomic_load(&isThere);
}

void installed_quit_without_asking(void) { signal(SIGTERM, SIG_DFL); }
