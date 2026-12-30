#import <AppKit/AppKit.h>
#include <stdint.h>
#include <stdlib.h>
#undef NDEBUG
#include <assert.h>

NSAlert *BloodConnectAlert(uint64_t issue);
uint64_t BloodConnectResponse(uint64_t issue, NSModalResponse response);

static void ExpectAction(NSAlert *alert, uint64_t issue, NSUInteger index,
                         NSString *label, NSString *key, uint64_t choice) {
    NSButton *button = alert.buttons[index];
    assert(button.enabled);
    assert([button.title containsString:label]);
    assert([button.keyEquivalent isEqualToString:key]);
    if (key.length) assert(button.keyEquivalentModifierMask == 0);

    NSModalResponse response = NSAlertFirstButtonReturn + (NSInteger)index;
    assert(BloodConnectResponse(issue, response) == choice);
}

static void TestLocalChoices(uint64_t issue) {
    NSAlert *alert = BloodConnectAlert(issue);
    assert(alert.buttons.count == 4);
    assert([alert.informativeText containsString:@"server"]);
    assert([alert.informativeText containsString:@"on this Mac"]);
    assert([alert.informativeText containsString:@"Read-Only is the default"]);
    assert([alert.informativeText containsString:@"Save a Copy… to export a separate file"]);
    assert([alert.informativeText containsString:@"Interactive mode can send prompts"]);
    assert([alert.informativeText containsString:@"change local workspaces"]);
    assert([alert.informativeText containsString:@"marks chats and bot conversations as read when you view the latest messages"]);
    assert([alert.informativeText containsString:@"Settings sync to other machines"]);
    assert([alert.informativeText containsString:@"supported text files, choose Save to update the original"]);
    assert([alert.informativeText containsString:@"never autosaves file edits"]);

    ExpectAction(alert, issue, 0, @"Read-Only", @"\r", 1);
    ExpectAction(alert, issue, 1, @"Allow Changes", @"", 2);
    ExpectAction(alert, issue, 2, @"Offline Sample", @"", 3);
    ExpectAction(alert, issue, 3, @"Quit", @"\033", 0);

    if (issue == 0) {
        assert(alert.alertStyle == NSAlertStyleInformational);
        assert([alert.messageText containsString:@"Codevisor Blood"]);
    } else {
        assert(alert.alertStyle == NSAlertStyleWarning);
        assert([alert.messageText containsString:@"local Codevisor server"]);
        assert([alert.buttons[0].title hasPrefix:@"Retry"]);
        assert([alert.buttons[1].title hasPrefix:@"Retry"]);
    }
}

static void TestUnavailableResources(void) {
    NSAlert *alert = BloodConnectAlert(2);
    assert(alert.alertStyle == NSAlertStyleWarning);
    assert([alert.informativeText containsString:@"load the files"]);
    assert(alert.buttons.count == 2);
    ExpectAction(alert, 2, 0, @"Offline Sample", @"\r", 3);
    ExpectAction(alert, 2, 1, @"Quit", @"\033", 0);
    assert(BloodConnectResponse(2, NSAlertThirdButtonReturn) == 0);
}

static void TestCancellation(void) {
    for (uint64_t issue = 0; issue <= 2; issue++) {
        assert(BloodConnectResponse(issue, NSModalResponseCancel) == 0);
        assert(BloodConnectResponse(issue, NSModalResponseAbort) == 0);
        assert(BloodConnectResponse(issue, NSModalResponseStop) == 0);
        assert(BloodConnectResponse(issue, NSModalResponseContinue) == 0);
        assert(BloodConnectResponse(issue, NSModalResponseOK) == 0);
        assert(BloodConnectResponse(issue, NSAlertThirdButtonReturn + 2) == 0);
    }
    assert(BloodConnectAlert(UINT64_MAX) == nil);
    assert(BloodConnectResponse(UINT64_MAX, NSAlertFirstButtonReturn) == 0);
    assert(BloodConnectResponse(UINT64_MAX, NSAlertSecondButtonReturn) == 0);
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        TestLocalChoices(0);
        TestLocalChoices(1);
        TestUnavailableResources();
        TestCancellation();
    }
    return EXIT_SUCCESS;
}
