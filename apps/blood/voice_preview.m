#import <AppKit/AppKit.h>
#include <stdint.h>

uint64_t codevisor_voice_preview(uint64_t command, const uint8_t *bytes, uint64_t length) {
    static NSSound *sample;
    @autoreleasepool {
        if (!NSThread.isMainThread || !NSApp) return 0;
        if (command == 0) {
            if (sample.isPlaying) return 1;
            sample = nil;
            return 0;
        }
        [sample stop];
        sample = nil;
        if (command != 1 || !bytes || !length || length > 960060) return 0;
        NSData *encoded = [NSData dataWithBytes:bytes length:length];
        NSData *wav = [[NSData alloc] initWithBase64EncodedData:encoded options:0];
        if (!wav || wav.length <= 44 || wav.length > 720044) return 0;
        sample = [[NSSound alloc] initWithData:wav];
        return [sample play];
    }
}
