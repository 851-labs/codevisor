#import "answers.h"

#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <UserNotifications/UserNotifications.h>
#import <arpa/inet.h>
#import <fcntl.h>
#import <netinet/tcp.h>
#import <sys/socket.h>
#import <unistd.h>

int64_t standin_accessibility(void) {
    if (!AXIsProcessTrusted()) return StandinRefused;
    NSRunningApplication *finder =
        [NSRunningApplication runningApplicationsWithBundleIdentifier:@"com.apple.finder"].firstObject;
    if (!finder) return StandinMissing;
    AXUIElementRef element = AXUIElementCreateApplication(finder.processIdentifier);
    CFTypeRef role = NULL;
    AXError error = AXUIElementCopyAttributeValue(element, kAXRoleAttribute, &role);
    if (role) CFRelease(role);
    CFRelease(element);
    return error == kAXErrorSuccess ? StandinWorks : error;
}

int64_t standin_screen_recording(void) {
    if (!CGPreflightScreenCaptureAccess()) return StandinRefused;
    return StandinWait(^(void (^finish)(int64_t)) {
        [SCShareableContent getShareableContentWithCompletionHandler:^(SCShareableContent *content, NSError *error) {
            if (!content.displays.count) return finish(error ? error.code : StandinMissing);
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:content.displays[0] excludingWindows:@[]];
            SCStreamConfiguration *settings = [SCStreamConfiguration new];
            [SCScreenshotManager captureImageWithFilter:filter
                                          configuration:settings
                                      completionHandler:^(CGImageRef image, NSError *failure) {
                                          finish(image ? StandinWorks : failure.code);
                                      }];
        }];
    });
}

int64_t standin_open(const uint8_t *bytes, size_t length) {
    NSString *path = StandinText(bytes, length).stringByExpandingTildeInPath;
    int file = open(path.fileSystemRepresentation, O_RDONLY);
    if (file >= 0) {
        close(file);
        return StandinWorks;
    }
    if (errno == ENOENT) return StandinMissing;
    return errno == EPERM || errno == EACCES ? StandinRefused : -errno;
}

int64_t standin_microphone(void) {
    switch ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]) {
        case AVAuthorizationStatusAuthorized: return StandinWorks;
        case AVAuthorizationStatusNotDetermined: return StandinNotAsked;
        default: return StandinRefused;
    }
}

int64_t standin_notifications(void) {
    return StandinWait(^(void (^finish)(int64_t)) {
        [UNUserNotificationCenter.currentNotificationCenter
            getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                switch (settings.authorizationStatus) {
                    case UNAuthorizationStatusAuthorized: return finish(StandinWorks);
                    case UNAuthorizationStatusNotDetermined: return finish(StandinNotAsked);
                    default: return finish(StandinRefused);
                }
            }];
    });
}

int64_t standin_local_network(const uint8_t *bytes, size_t length, uint16_t port) {
    struct sockaddr_in address = {.sin_len = sizeof(address), .sin_family = AF_INET, .sin_port = htons(port)};
    if (inet_pton(AF_INET, StandinText(bytes, length).UTF8String, &address.sin_addr) != 1) return StandinMissing;
    int connection = socket(AF_INET, SOCK_STREAM, 0);
    int patience = 3;
    setsockopt(connection, IPPROTO_TCP, TCP_CONNECTIONTIMEOUT, &patience, sizeof patience);
    int status = connect(connection, (struct sockaddr *)&address, sizeof(address));
    int reason = errno;
    close(connection);
    if (status == 0 || reason == ECONNREFUSED) return StandinWorks;
    return reason == EHOSTUNREACH ? StandinRefused : -reason;
}
