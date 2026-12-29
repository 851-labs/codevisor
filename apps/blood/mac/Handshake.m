#import <AppKit/AppKit.h>
#include <errno.h>
#include <stdint.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

int BloodReaderReady(void);

NSInteger BloodPollPacket(int fd, uint8_t *buffer, size_t capacity, size_t *count, uint64_t now, uint64_t deadline) {
    if (now >= deadline) return -1;
    while (*count < capacity) {
        uint8_t *next = buffer + *count;
        ssize_t n = recv(fd, next, capacity - *count, MSG_DONTWAIT);
        if (n < 0 && (errno == EAGAIN || errno == EINTR)) return 0;
        if (n <= 0) return -1;
        *count += n;
        uint8_t *newline = memchr(next, '\n', (size_t)n);
        if (newline) return (*count > 1 && newline == next + n - 1) ? 1 : -1;
    }
    return -1;
}

uint64_t codevisor_read_launch(uint8_t *data, uint64_t capacity) {
    @autoreleasepool {
        if (!NSThread.isMainThread || !data || !capacity) return 0;
        uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
        uint64_t deadline = now + 45000000000ULL;
        __block size_t count = 0;
        __block NSInteger status = BloodPollPacket(STDIN_FILENO, data, capacity, &count, now, deadline);
        if (!status) {
            NSAlert *panel = [NSAlert new];
            panel.messageText = @"Opening local workspaces…";
            panel.informativeText = @"Connecting to Codevisor on this Mac.";
            NSButton *cancel = [panel addButtonWithTitle:@"Cancel"];
            cancel.keyEquivalent = @"\033";
            cancel.keyEquivalentModifierMask = 0;
            NSProgressIndicator *progress = [[NSProgressIndicator alloc] initWithFrame:NSMakeRect(0, 0, 240, 16)];
            progress.indeterminate = YES;
            panel.accessoryView = progress;
            [progress startAnimation:nil];
            NSTimer *timer = [NSTimer timerWithTimeInterval:1.0 / 60.0 repeats:YES block:^(NSTimer *tick) {
                uint64_t current = clock_gettime_nsec_np(CLOCK_MONOTONIC);
                status = BloodPollPacket(STDIN_FILENO, data, capacity, &count, current, deadline);
                if (status != 0) {
                    [tick invalidate];
                    [NSApp stopModalWithCode:NSModalResponseOK];
                }
            }];
            [NSRunLoop.mainRunLoop addTimer:timer forMode:NSModalPanelRunLoopMode];
            NSModalResponse response = [panel runModal];
            [timer invalidate];
            [progress stopAnimation:nil];
            [panel.window orderOut:nil];
            if (response != NSModalResponseOK) return 0;
        }
        if (status != 1 || !BloodReaderReady()) return capacity + 1;
        return count;
    }
}
