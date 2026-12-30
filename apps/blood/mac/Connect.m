#import <AppKit/AppKit.h>
#include <stdint.h>

enum {
    ConnectStart = 0,
    ConnectServerUnavailable = 1,
    ConnectResourcesUnavailable = 2
};

enum {
    ConnectQuit = 0,
    ConnectReadOnly = 1,
    ConnectInteractive = 2,
    ConnectOfflineSample = 3
};

__attribute__((visibility("hidden"))) NSAlert *BloodConnectAlert(uint64_t issue);
__attribute__((visibility("hidden"))) uint64_t BloodConnectResponse(uint64_t issue, NSModalResponse response);

__attribute__((visibility("default")))
uint64_t codevisor_connect_choice(uint64_t issue) {
    @autoreleasepool {
        if (!NSThread.isMainThread || issue > ConnectResourcesUnavailable) return ConnectQuit;
        if (NSApplication.sharedApplication.modalWindow) return ConnectQuit;

        NSAlert *alert = BloodConnectAlert(issue);
        if (!alert) return ConnectQuit;
        return BloodConnectResponse(issue, [alert runModal]);
    }
}

static void AddLocalChoices(NSAlert *alert, BOOL retry) {
    alert.messageText = retry ? @"Can’t reach the local Codevisor server" : @"How would you like to use Codevisor Blood?";
    NSString *instruction = retry
        ? @"Make sure the Codevisor server is running on this Mac, then try again."
        : @"To open your workspaces, the Codevisor server must be running on this Mac.";
    alert.informativeText = [instruction stringByAppendingString:
        @"\n\nRead-Only is the default. In either mode, you can browse and use Save a Copy… to export a separate file."
         "\n\nInteractive mode can send prompts and change local workspaces. It marks chats and bot conversations as read when you view the latest messages. Some changes in Settings sync to other machines. "
         "For supported text files, choose Save to update the original. Blood never autosaves file edits."];

    [alert addButtonWithTitle:retry ? @"Retry Read-Only" : @"Connect Read-Only"];
    [alert addButtonWithTitle:retry ? @"Retry and Allow Changes" : @"Connect and Allow Changes"];
}

NSAlert *BloodConnectAlert(uint64_t issue) {
    if (issue > ConnectResourcesUnavailable) return nil;
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = issue == ConnectStart ? NSAlertStyleInformational : NSAlertStyleWarning;
    if (issue == ConnectResourcesUnavailable) {
        alert.messageText = @"Local workspaces are unavailable";
        alert.informativeText = @"Codevisor Blood couldn’t load the files it needs to connect. "
                                 "You can still explore a sample workspace offline.";
    } else {
        AddLocalChoices(alert, issue == ConnectServerUnavailable);
    }

    [alert addButtonWithTitle:@"Open Offline Sample"];
    NSButton *quit = [alert addButtonWithTitle:@"Quit"];
    quit.keyEquivalent = @"\033";
    quit.keyEquivalentModifierMask = 0;

    NSButton *defaultButton = alert.buttons.firstObject;
    defaultButton.keyEquivalent = @"\r";
    defaultButton.keyEquivalentModifierMask = 0;
    return alert;
}

uint64_t BloodConnectResponse(uint64_t issue, NSModalResponse response) {
    if (issue == ConnectResourcesUnavailable) {
        return response == NSAlertFirstButtonReturn ? ConnectOfflineSample : ConnectQuit;
    }
    if (issue != ConnectStart && issue != ConnectServerUnavailable) return ConnectQuit;
    if (response == NSAlertFirstButtonReturn) return ConnectReadOnly;
    if (response == NSAlertSecondButtonReturn) return ConnectInteractive;
    if (response == NSAlertThirdButtonReturn) return ConnectOfflineSample;
    return ConnectQuit;
}
