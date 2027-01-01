#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#include <fcntl.h>
#include <unistd.h>

uint64_t cv_sound_convert(const uint8_t *input, uint64_t n, const uint8_t *dest, uint64_t m) {
    @autoreleasepool {
        NSString *path = [[NSString alloc] initWithBytes:input length:n encoding:NSUTF8StringEncoding];
        NSString *target = [[NSString alloc] initWithBytes:dest length:m encoding:NSUTF8StringEncoding];
        if (!path.length || !target.length || memchr(input, 0, n) || memchr(dest, 0, m)) return 0;
        AVAudioFile *file = [[AVAudioFile alloc] initForReading:[NSURL fileURLWithPath:path] error:nil];
        if (!file) return 0;
        AVAudioFormat *format = file.processingFormat;
        if (file.length <= 0) return 3;
        if (format.channelCount > 2 || format.sampleRate > 192000 || format.sampleRate <= 0) return 0;
        if (file.length > 5 * format.sampleRate) return 2;
        AVAudioPCMBuffer *pcm = [[AVAudioPCMBuffer alloc] initWithPCMFormat:format frameCapacity:(AVAudioFrameCount)file.length];
        if (!pcm || ![file readIntoBuffer:pcm error:nil] || pcm.frameLength != file.length) return 0;
        int fd = open(target.fileSystemRepresentation, O_WRONLY | O_CREAT | O_EXCL, 0600);
        if (fd < 0) return errno == EEXIST ? 5 : 4;
        close(fd);
        NSDictionary *settings = @{ AVFormatIDKey: @(kAudioFormatLinearPCM), AVSampleRateKey: @(format.sampleRate),
            AVNumberOfChannelsKey: @(format.channelCount), AVLinearPCMBitDepthKey: @16,
            AVLinearPCMIsFloatKey: @NO, AVLinearPCMIsBigEndianKey: @NO };
        NSURL *url = [NSURL fileURLWithPath:target];
        AVAudioFile *copy = [[AVAudioFile alloc] initForWriting:url settings:settings error:nil];
        if (copy && [copy writeFromBuffer:pcm error:nil]) return 1;
        [NSFileManager.defaultManager removeItemAtURL:url error:nil];
        return 4;
    }
}

uint64_t cv_sound_permission(uint64_t action) {
    @autoreleasepool {
        if (!NSBundle.mainBundle.bundleIdentifier.length) return 4;
        if (action == 2) {
            dispatch_async(dispatch_get_main_queue(), ^{
                NSString *panel = @"x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=";
                NSURL *url = [NSURL URLWithString:[panel stringByAppendingString:NSBundle.mainBundle.bundleIdentifier]];
                [NSWorkspace.sharedWorkspace openURL:url];
            });
            return 2;
        }
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block uint64_t value = 0;
        if (action == 1) {
            [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                                  completionHandler:^(BOOL granted, NSError *error) {
                value = error ? 0 : (granted ? 2 : 3);
                dispatch_semaphore_signal(done);
            }];
        } else {
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusNotDetermined: value = 1; break;
                    case UNAuthorizationStatusDenied: value = 3; break;
                    case UNAuthorizationStatusAuthorized:
                    case UNAuthorizationStatusProvisional: value = 2; break;
                    default: value = 0; break;
                }
                dispatch_semaphore_signal(done);
            }];
        }
        if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (action ? 30 : 2) * NSEC_PER_SEC))) return 0;
        return value;
    }
}

void cv_sound_removed(const uint8_t *input, uint64_t n) {
    @autoreleasepool {
        NSString *path = [[NSString alloc] initWithBytes:input length:n encoding:NSUTF8StringEncoding];
        NSString *base = path.lastPathComponent.stringByDeletingPathExtension;
        if (!base.length) return;
        base = [base stringByReplacingOccurrencesOfString:@"[^A-Za-z0-9_-]" withString:@"-"
                                                  options:NSRegularExpressionSearch range:NSMakeRange(0, base.length)];
        NSFileManager *fm = NSFileManager.defaultManager;
        NSURL *library = [fm URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject;
        NSURL *folder = [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
        if (folder) [fm removeItemAtURL:[folder URLByAppendingPathComponent:
            [NSString stringWithFormat:@"Codevisor-%@.caf", base]] error:nil];
    }
}
