#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#import <WebKit/WebKit.h>
#import "CloudIdentity.h"
#include <unistd.h>
#import "../notification_sounds.h"

BOOL BloodResetFiles(NSString *home, BOOL menuBar, BOOL erase);

static NSString *const AppID = @"com.851labs.Codevisor.Blood";
static NSString *ClientHome;
static BOOL Requested;
static BOOL KeepMenuBar;
static BOOL Confirming;

static BOOL OnlyClient(void) {
    if (![NSBundle.mainBundle.bundleIdentifier isEqualToString:AppID]) return NO;
    pid_t current = NSProcessInfo.processInfo.processIdentifier;
    for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:AppID]) {
        if (!app.terminated && app.processIdentifier != current) return NO;
    }
    return YES;
}

void BloodEnableDeviceReset(const char *home) {
    ClientHome = home ? [NSString stringWithUTF8String:home] : nil;
}

NSAlert *BloodDeviceWarning(BOOL menuBar) {
    NSAlert *prompt = [NSAlert new];
    prompt.alertStyle = NSAlertStyleWarning;
    prompt.messageText = @"Delete Blood data on this Mac?";
    prompt.informativeText = [@"Blood will sign out and restart. This removes its local drafts, attachment copies, "
                               "plugin website data, custom sounds and preferences.\n\n"
                               "Your projects, files, server chats and Cloud account will stay intact."
                               stringByAppendingString:menuBar ? @" Menu bar mode will stay on." : @""];
    NSButton *cancel = [prompt addButtonWithTitle:@"Cancel"];
    NSButton *remove = [prompt addButtonWithTitle:@"Delete and Restart"];
    cancel.keyEquivalent = @"\r";
    remove.keyEquivalent = @"";
    remove.hasDestructiveAction = YES;
    prompt.window.defaultButtonCell = cancel.cell;
    return prompt;
}

static void Report(NSString *title, NSString *detail) {
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = NSAlertStyleWarning;
    alert.messageText = title;
    alert.informativeText = detail;
    [alert runModal];
}

uint64_t codevisor_device_reset(uint64_t choice) {
    @autoreleasepool {
        if (!NSThread.isMainThread || !ClientHome || Requested || Confirming || choice > 2 ||
            ![NSBundle.mainBundle.bundleIdentifier isEqualToString:AppID]) return 0;
        if (choice == 0) return 1;
        if (NSApp.modalWindow) return 0;
        Confirming = YES;
        NSAlert *alert = BloodDeviceWarning(choice == 2);
        if ([alert runModal] == NSAlertSecondButtonReturn) {
            if (!OnlyClient() || !BloodResetFiles(ClientHome, NO, NO)) {
                Report(@"Couldn’t delete Blood data",
                       @"Close any other copies of Codevisor Blood and check the permissions on its local data.");
            } else {
                Requested = YES;
                KeepMenuBar = choice == 2;
            }
        }
        Confirming = NO;
        return Requested ? 1 : 0;
    }
}

static BOOL WaitForResult(void (^begin)(void (^)(BOOL))) {
    __block BOOL finished = NO;
    __block BOOL result = NO;
    begin(^(BOOL ok) {
        result = ok;
        finished = YES;
    });
    NSTimeInterval limit = NSProcessInfo.processInfo.systemUptime + 20;
    while (!finished && NSProcessInfo.processInfo.systemUptime < limit) {
        @autoreleasepool {
            [NSRunLoop.mainRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.025]];
        }
    }
    return finished && result;
}

static BOOL RemoveWebsiteData(void) {
    return WaitForResult(^(void (^done)(BOOL)) {
        [WKWebsiteDataStore fetchAllDataStoreIdentifiers:^(NSArray<NSUUID *> *stores) {
            __block NSUInteger pending = stores.count;
            if (!pending) {
                done(YES);
                return;
            }
            __block BOOL success = YES;
            for (NSUUID *identifier in stores) {
                [WKWebsiteDataStore removeDataStoreForIdentifier:identifier completionHandler:^(NSError *error) {
                    if (error) success = NO;
                    if (!--pending) done(success);
                }];
            }
        }];
    });
}

BOOL BloodEraseDeviceData(NSString *home, BOOL menuBar, BloodCloudIdentity *identity,
                          BloodSoundLibrary *sounds, BOOL (^clearWeb)(void)) {
    if (!BloodResetFiles(home, NO, NO) || ![identity clear:NULL]) return NO;
    if (!clearWeb()) return NO;
    for (NSDictionary *entry in sounds.sounds) {
        if (![sounds remove:[entry[@"index"] unsignedLongLongValue]]) return NO;
    }
    return BloodResetFiles(home, menuBar, YES);
}

static BOOL Restart(void) {
    NSURL *url = NSBundle.mainBundle.bundleURL;
    if (!url.isFileURL || !OnlyClient()) return NO;
    NSWorkspaceOpenConfiguration *options = NSWorkspaceOpenConfiguration.configuration;
    options.createsNewApplicationInstance = YES;
    return WaitForResult(^(void (^done)(BOOL)) {
        [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:options
            completionHandler:^(NSRunningApplication *app, NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    done(!error && app && app.processIdentifier != getpid());
                });
            }];
    });
}

void BloodFinishDeviceReset(BOOL clean) {
    if (!Requested) return;
    Requested = NO;
    NSString *home = ClientHome;
    ClientHome = nil;
    if (!home || !clean || !OnlyClient()) {
        Report(@"Couldn’t delete Blood data", @"The reader or another copy of Blood was still active. Reopen Blood and try again.");
        return;
    }
    if (!BloodEraseDeviceData(home, KeepMenuBar, [BloodCloudIdentity new], BloodSoundLibrary.current,
                              ^{ return RemoveWebsiteData(); })) {
        Report(@"Couldn’t finish deleting Blood data",
               @"Some data may have been removed. Reopen Blood and check your local settings before trying again.");
        return;
    }
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center removeAllPendingNotificationRequests];
    [center removeAllDeliveredNotifications];
    [NSUserDefaults.standardUserDefaults removePersistentDomainForName:AppID];
    [NSURLCache.sharedURLCache removeAllCachedResponses];
    if (!Restart()) Report(@"Blood data deleted", @"Reopen Codevisor Blood to get started.");
}
