// Included from menu_mac.inc. All ticket changes run on the main queue.
#import <UserNotifications/UserNotifications.h>

enum { NOTICE_SHOW = 9, NOTICE_CLEAR, NOTICE_OPEN, NOTICE_CLOSED, NOTICE_FAILED, NOTICE_PLAY, NOTICE_SENT };
typedef enum { Preparing, Scheduling, Accepted, Delivered, Clicked, Dismissed, Refused } CvNoticePhase;
@interface CvNotice : NSObject
@property uint64_t host, ticket;
@property(copy) NSString *identifier;
@property CvNoticePhase phase;
@end
@implementation CvNotice
@end

static NSMutableDictionary<NSString *, CvNotice *> *notices;
static void remove_notice(NSString *identifier) {
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center removePendingNotificationRequestsWithIdentifiers:@[identifier]];
    [center removeDeliveredNotificationsWithIdentifiers:@[identifier]];
    [notices removeObjectForKey:identifier];
}
@interface CvNoticeDelegate : NSObject <UNUserNotificationCenterDelegate>
@end
@implementation CvNoticeDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
    done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionSound);
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
    didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))done {
    dispatch_async(dispatch_get_main_queue(), ^{
        CvNotice *entry = notices[response.notification.request.identifier];
        if (entry) {
            entry.phase = [response.actionIdentifier isEqual:UNNotificationDefaultActionIdentifier] ? Clicked : Dismissed;
            if (entry.phase == Clicked) [NSApp activate];
            post_wakeup_event_now();
        }
        done();
    });
}
@end

// Use Swift's prepared file names so removing a sound also removes the notification copy.
static UNNotificationSound *notice_sound(NSString *path) {
    if (!path.length) return nil;
    NSString *ext = path.pathExtension.lowercaseString;
    if (![@[@"aif", @"aiff", @"caf", @"wav"] containsObject:ext]) return UNNotificationSound.defaultSound;
    NSString *base = path.lastPathComponent.stringByDeletingPathExtension;
    base = [base stringByReplacingOccurrencesOfString:@"[^A-Za-z0-9_-]" withString:@"-"
                                              options:NSRegularExpressionSearch range:NSMakeRange(0, base.length)];
    NSString *name = [NSString stringWithFormat:@"Codevisor-%@.%@", base, ext];
    NSFileManager *fm = NSFileManager.defaultManager;
    NSURL *library = [fm URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject;
    NSURL *folder = [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    if (!folder || ![fm createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:nil])
        return UNNotificationSound.defaultSound;
    NSURL *to = [folder URLByAppendingPathComponent:name];
    NSURL *from = [NSURL fileURLWithPath:path];
    if (![fm contentsEqualAtPath:from.path andPath:to.path]) {
        NSURL *temp = [folder URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
        if (![fm copyItemAtURL:from toURL:temp error:nil]) return UNNotificationSound.defaultSound;
        if (![fm replaceItemAtURL:to withItemAtURL:temp backupItemName:nil options:0 resultingItemURL:nil error:nil]
            && ![fm moveItemAtURL:temp toURL:to error:nil]) {
            [fm removeItemAtURL:temp error:nil];
            return UNNotificationSound.defaultSound;
        }
    }
    return [UNNotificationSound soundNamed:name];
}
static void notice_play(NSString *path) {
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        NSSound *sound = [[NSSound alloc] initWithContentsOfFile:path byReference:NO];
        dispatch_async(dispatch_get_main_queue(), ^{
            static NSSound *playing;
            [playing stop];
            playing = sound;
            if (![playing play]) NSBeep();
        });
    });
}
static void schedule_notice(CvNotice *entry, UNMutableNotificationContent *content, NSString *path) {
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        if (settings.authorizationStatus == UNAuthorizationStatusDenied ||
            settings.authorizationStatus == UNAuthorizationStatusNotDetermined) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (!notices[entry.identifier]) return;
                if (path.length) notice_play(path);
                entry.phase = Refused;
                post_wakeup_event_now();
            });
            return;
        }
        content.sound = notice_sound(path);
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!notices[entry.identifier]) return;
            entry.phase = Scheduling;
            UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:entry.identifier content:content trigger:nil];
            [center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (!notices[entry.identifier]) remove_notice(entry.identifier);
                    else if (entry.phase == Scheduling) entry.phase = error ? Refused : Accepted;
                    post_wakeup_event_now();
                });
            }];
        });
    }];
}
static uint64_t notice_request(uint64_t host, uint64_t kind, uint64_t ticket, const uint8_t *bytes, uint64_t len) {
    if (kind == NOTICE_PLAY) {
        if (!len || !bytes) return 0;
        NSString *path = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
        if (!path.length) return 0;
        notice_play(path);
        return 1;
    }
    if (kind == NOTICE_SHOW) {
        if (!NSBundle.mainBundle.bundleIdentifier || !ticket || !bytes || !len || notices.count >= 128) return 0;
        Wire wire = { .at = bytes, .end = bytes + len };
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.categoryIdentifier = @"Codevisor.chat";
        content.title = wire_text(&wire, 4);
        content.body = wire_text(&wire, 4);
        NSString *path = wire_text(&wire, 4);
        if (wire.bad || wire.at != wire.end || !content.title.length) return 0;
        if (!notices) {
            notices = [NSMutableDictionary dictionary];
            static CvNoticeDelegate *delegate;
            delegate = [CvNoticeDelegate new];
            UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
            center.delegate = delegate;
            UNNotificationCategory *category = [UNNotificationCategory categoryWithIdentifier:@"Codevisor.chat"
                actions:@[] intentIdentifiers:@[] options:UNNotificationCategoryOptionCustomDismissAction];
            [center getNotificationCategoriesWithCompletionHandler:^(NSSet<UNNotificationCategory *> *categories) {
                [center setNotificationCategories:[categories setByAddingObject:category]];
            }];
        }
        CvNotice *entry = [CvNotice new];
        entry.host = host;
        entry.ticket = ticket;
        entry.identifier = NSUUID.UUID.UUIDString;
        entry.phase = Preparing;
        notices[entry.identifier] = entry;
        schedule_notice(entry, content, path);
        return 1;
    }
    for (CvNotice *entry in notices.allValues) {
        if (entry.host != host) continue;
        if (kind == NOTICE_CLEAR && entry.ticket == ticket) { remove_notice(entry.identifier); return 1; }
        if (kind == NOTICE_SENT && entry.phase == Accepted) { entry.phase = Delivered; return entry.ticket; }
        if ((kind == NOTICE_OPEN && entry.phase == Clicked) || (kind == NOTICE_CLOSED && entry.phase == Dismissed) ||
            (kind == NOTICE_FAILED && entry.phase == Refused)) {
            remove_notice(entry.identifier);
            return entry.ticket;
        }
    }
    return 0;
}
