#import "notification_sounds.h"
#import "notice_feedback.h"
#import "sound_catalog.h"
#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>
#include <stdint.h>
#include <string.h>

enum {
    NoticeUnavailable = 0,
    NoticeNotDetermined = 1,
    NoticeDenied = 2,
    NoticeAllowed = 3,
    NoticeQuerying = 4
};

enum { MaxKeyBytes = 1024, MaxTitleBytes = 4096, MaxClicks = 64 };
static BloodNoticeFeedback feedback;
static const NSTimeInterval SettingsLifetime = 2;
static NSString *const ChatCategory = @"CODEVISOR_CHAT_ATTENTION";

@interface BloodChatNotice : NSObject
@property(nonatomic, copy) NSString *key;
@property(nonatomic, copy) NSString *title;
@property(nonatomic) BOOL actionRequired;
@property(nonatomic) uint64_t sound;
@end

@implementation BloodChatNotice
@end

@interface BloodNoticeCenter : NSObject <UNUserNotificationCenterDelegate>
- (uint64_t)status;
- (void)authorize;
- (void)post:(BloodChatNotice *)notice;
- (void)clear:(NSString *)key;
- (uint64_t)readClick:(uint8_t *)dst capacity:(uint64_t)capacity;
@end

static BloodNoticeCenter *noticeCenter(void);
static BOOL bloodBundle(void);
static NSString *noticeKey(const uint8_t *bytes, uint64_t length);
static NSString *chatTitle(const uint8_t *bytes, uint64_t length);
static BOOL playSound(uint64_t sound);

uint64_t codevisor_notice_sounds(uint64_t operation, uint64_t index, uint8_t *out, uint64_t length) {
    @autoreleasepool {
        if (!bloodBundle()) return 0;
        if (operation == 5 && out) {
            NSArray *installed = BloodInstalledSounds();
            if (!installed) return 0;
            NSData *data = [NSJSONSerialization dataWithJSONObject:installed options:0 error:NULL];
            if (!data.length || data.length > length) return 0;
            [data getBytes:out length:data.length];
            return data.length;
        }
        return BloodSoundPanel(operation, index, out, length);
    }
}

static BOOL installedSound(uint64_t sound) {
    return sound >= 1000000000000000ULL && sound <= 1999999999999999ULL;
}

static BOOL soundIndex(uint64_t sound) {
    return sound <= 14 || installedSound(sound) || (sound >= 100000000000000ULL && sound <= 999999999999999ULL);
}

uint64_t codevisor_notice_status(void) {
    @autoreleasepool {
        return [noticeCenter() status];
    }
}

void codevisor_notice_authorize(void) {
    @autoreleasepool {
        [noticeCenter() authorize];
    }
}

uint64_t codevisor_notice_preview(uint64_t sound) {
    @autoreleasepool {
        if (!NSThread.isMainThread || !NSApp || !soundIndex(sound) || !bloodBundle()) return 0;
        return playSound(sound);
    }
}

uint64_t codevisor_notice_post(const uint8_t *key, uint64_t key_len,
                               const uint8_t *title, uint64_t title_len,
                               uint64_t actionRequired, uint64_t sound) {
    @autoreleasepool {
        if (actionRequired > 1 || !soundIndex(sound)) return 0;
        NSString *route = noticeKey(key, key_len);
        NSString *name = chatTitle(title, title_len);
        if (!route || !name) return 0;

        BloodNoticeCenter *center = noticeCenter();
        if (!center) return 0;
        BloodChatNotice *notice = [BloodChatNotice new];
        notice.key = route;
        notice.title = name;
        notice.actionRequired = actionRequired != 0;
        notice.sound = sound;
        [center post:notice];
        return 1;
    }
}

void codevisor_notice_clear(const uint8_t *key, uint64_t key_len) {
    @autoreleasepool {
        NSString *route = noticeKey(key, key_len);
        if (route) [noticeCenter() clear:route];
    }
}

uint64_t codevisor_notice_click(uint8_t *dst, uint64_t capacity) {
    @autoreleasepool {
        return [noticeCenter() readClick:dst capacity:capacity];
    }
}

static BOOL bloodBundle(void) {
    NSBundle *bundle = NSBundle.mainBundle;
    if (![bundle.bundlePath.pathExtension isEqualToString:@"app"]) return NO;
    NSString *identifier = bundle.bundleIdentifier;
    if ([identifier isEqualToString:@"com.851labs.Codevisor.Blood"]) return YES;

    NSString *prefix = @"com.851labs.Codevisor.Blood.Development.";
    if (![identifier hasPrefix:prefix] || identifier.length != prefix.length + 12) return NO;
    NSString *suffix = [identifier substringFromIndex:prefix.length];
    NSCharacterSet *hex = [NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"];
    return [suffix rangeOfCharacterFromSet:hex.invertedSet].location == NSNotFound;
}

static BloodNoticeCenter *noticeCenter(void) {
    static BloodNoticeCenter *shared;
    if (!NSThread.isMainThread || !NSApp) return nil;
    if (!shared && bloodBundle()) shared = [BloodNoticeCenter new];
    return shared;
}

static NSString *decodeText(const uint8_t *bytes, uint64_t length) {
    if (!bytes || !length || memchr(bytes, 0, length)) return nil;
    NSString *text = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    if ([text lengthOfBytesUsingEncoding:NSUTF8StringEncoding] != length) return nil;
    return text;
}

static NSString *noticeKey(const uint8_t *bytes, uint64_t length) {
    if (length > MaxKeyBytes) return nil;
    NSString *key = decodeText(bytes, length);
    if (!key) return nil;
    if ([key rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return nil;
    return key;
}

static NSString *chatTitle(const uint8_t *bytes, uint64_t length) {
    if (!length) return @"Chat";
    if (length > MaxTitleBytes) return nil;
    NSString *text = decodeText(bytes, length);
    if (!text) return nil;
    NSString *first = [text componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet].firstObject;
    NSString *title = [first stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceCharacterSet];
    return title.length ? title : @"Chat";
}

static NSString *soundFile(uint64_t sound) {
    switch (sound) {
        case 1: return @"Glass.aiff";
        case 2: return @"Ping.aiff";
        case 3: return @"Pop.aiff";
        case 4: return @"Hero.aiff";
        case 5: return @"Basso.aiff";
        case 6: return @"Blow.aiff";
        case 7: return @"Bottle.aiff";
        case 8: return @"Frog.aiff";
        case 9: return @"Funk.aiff";
        case 10: return @"Morse.aiff";
        case 11: return @"Purr.aiff";
        case 12: return @"Sosumi.aiff";
        case 13: return @"Submarine.aiff";
        case 14: return @"Tink.aiff";
        default: return nil;
    }
}

static NSURL *systemSound(NSString *file) {
    return [NSURL fileURLWithPath:[@"/System/Library/Sounds" stringByAppendingPathComponent:file]];
}

static BOOL playSound(uint64_t sound) {
    static NSSound *playing;
    [playing stop];
    playing = nil;
    if (!sound) return YES;
    NSString *file = soundFile(sound);
    NSURL *url = file ? systemSound(file) : (installedSound(sound) ? BloodInstalledFile(sound) : [BloodSoundLibrary.current file:sound]);
    if (!url) return NO;
    playing = [[NSSound alloc] initWithContentsOfURL:url byReference:YES];
    if (!playing) NSBeep();
    return [playing play];
}

static UNNotificationSound *notificationSound(uint64_t sound) {
    NSString *file = soundFile(sound);
    if (!file) {
        if (!sound) return nil;
        NSString *name = installedSound(sound) ? BloodInstalledName(sound) : [BloodSoundLibrary.current file:sound].lastPathComponent;
        return name ? [UNNotificationSound soundNamed:name] : UNNotificationSound.defaultSound;
    }
    NSFileManager *manager = NSFileManager.defaultManager;
    NSURL *library = [manager URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject;
    NSURL *folder = [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    NSString *name = [NSString stringWithFormat:@"Codevisor-%@-%@", NSBundle.mainBundle.bundleIdentifier, file];
    NSURL *target = [folder URLByAppendingPathComponent:name];
    if (!target) return UNNotificationSound.defaultSound;
    if (![manager fileExistsAtPath:target.path]) {
        if (![manager createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:NULL])
            return UNNotificationSound.defaultSound;
        if (![manager copyItemAtURL:systemSound(file) toURL:target error:NULL])
            return UNNotificationSound.defaultSound;
    }
    return [UNNotificationSound soundNamed:name];
}

static NSString *identifierForKey(NSString *key) {
    return [@"codevisor.chat." stringByAppendingString:key];
}

static UNNotificationRequest *chatRequest(BloodChatNotice *notice) {
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = notice.actionRequired ? @"Action required" : @"Chat finished";
    if (!notice.actionRequired && [notice.key hasPrefix:@"bot:"]) content.title = @"New bot message";
    content.body = notice.title;
    content.categoryIdentifier = ChatCategory;
    content.threadIdentifier = [@"chat." stringByAppendingString:notice.key];
    content.targetContentIdentifier = notice.key;
    content.interruptionLevel = UNNotificationInterruptionLevelActive;
    content.userInfo = @{@"key": notice.key};
    content.sound = notificationSound(notice.sound);
    return [UNNotificationRequest requestWithIdentifier:identifierForKey(notice.key) content:content trigger:nil];
}

static uint64_t authorization(UNNotificationSettings *settings) {
    if (!settings) return NoticeUnavailable;
    switch (settings.authorizationStatus) {
        case UNAuthorizationStatusNotDetermined: return NoticeNotDetermined;
        case UNAuthorizationStatusDenied: return NoticeDenied;
        case UNAuthorizationStatusAuthorized:
        case UNAuthorizationStatusProvisional: return NoticeAllowed;
        default: return NoticeUnavailable;
    }
}

@implementation BloodNoticeCenter {
    UNUserNotificationCenter *_center;
    dispatch_queue_t _preparation;
    uint64_t _status;
    NSTimeInterval _refreshAfter;
    NSObject *_query;
    BOOL _authorizing;
    NSMutableDictionary<NSString *, BloodChatNotice *> *_pending;
    NSMutableSet<NSString *> *_submitting;
    NSMutableArray<NSData *> *_clicks;
}

- (instancetype)init {
    self = [super init];
    if (!self) return nil;
    _center = UNUserNotificationCenter.currentNotificationCenter;
    if (!_center || _center.delegate) return nil;
    _preparation = dispatch_queue_create("codevisor.blood.notifications", DISPATCH_QUEUE_SERIAL);
    _pending = [NSMutableDictionary dictionary];
    _submitting = [NSMutableSet set];
    _clicks = [NSMutableArray array];
    _center.delegate = self;
    return self;
}

- (void)refresh {
    if (_query || _authorizing) return;
    NSObject *query = [NSObject new];
    _query = query;
    [_center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self->_query != query) return;
            self->_query = nil;
            self->_status = authorization(settings);
            self->_refreshAfter = NSDate.timeIntervalSinceReferenceDate + SettingsLifetime;
            for (NSString *key in self->_pending.allKeys) [self deliver:key];
        });
    }];
}

- (uint64_t)status {
    if (NSDate.timeIntervalSinceReferenceDate >= _refreshAfter) [self refresh];
    if (_authorizing || (_query && !_refreshAfter)) return NoticeQuerying;
    return _status;
}

- (void)authorize {
    if (_authorizing) return;
    _authorizing = YES;
    _query = nil;
    _refreshAfter = 0;
    UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound;
    [_center requestAuthorizationWithOptions:options completionHandler:^(BOOL granted, NSError *error) {
        (void)granted;
        (void)error;
        dispatch_async(dispatch_get_main_queue(), ^{
            self->_authorizing = NO;
            [self refresh];
        });
    }];
}

- (void)removeNotification:(NSString *)key {
    NSArray *identifiers = @[identifierForKey(key)];
    [_center removePendingNotificationRequestsWithIdentifiers:identifiers];
    [_center removeDeliveredNotificationsWithIdentifiers:identifiers];
}

- (void)clear:(NSString *)key {
    [_pending removeObjectForKey:key];
    [self removeNotification:key];
}

- (void)post:(BloodChatNotice *)notice {
    [self clear:notice.key];
    if (NSApp.isActive) {
        if (notice.sound) playSound(notice.sound);
        return;
    }
    _pending[notice.key] = notice;
    [self refresh];
}

- (void)finish:(BloodChatNotice *)notice {
    NSString *key = notice.key;
    [_submitting removeObject:key];
    if (_pending[key] == notice) {
        [_pending removeObjectForKey:key];
        return;
    }
    [self removeNotification:key];
    [self deliver:key];
}

- (void)submit:(UNNotificationRequest *)request forNotice:(BloodChatNotice *)notice {
    if (_pending[notice.key] != notice) {
        [self finish:notice];
        return;
    }
    if (NSApp.isActive || _status != NoticeAllowed) {
        if (notice.sound) playSound(notice.sound);
        [self finish:notice];
        return;
    }
    __weak BloodNoticeCenter *target = self;
    [_center addNotificationRequest:request withCompletionHandler:^(NSError *error) {
        dispatch_async(dispatch_get_main_queue(), ^{
            BloodNoticeCenter *owner = target;
            if (!owner) return;
            if (error) {
                owner->_refreshAfter = 0;
                if (owner->_pending[notice.key] == notice) feedback.failed = true;
            }
            [owner finish:notice];
        });
    }];
}

- (void)deliver:(NSString *)key {
    BloodChatNotice *notice = _pending[key];
    if (!notice || _query || _authorizing || [_submitting containsObject:key]) return;
    if (_status != NoticeAllowed || NSApp.isActive) {
        [_pending removeObjectForKey:key];
        if (notice.sound) playSound(notice.sound);
        return;
    }

    [_submitting addObject:key];
    dispatch_async(_preparation, ^{
        UNNotificationRequest *request = chatRequest(notice);
        dispatch_async(dispatch_get_main_queue(), ^{
            [self submit:request forNotice:notice];
        });
    });
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completion {
    dispatch_async(dispatch_get_main_queue(), ^{
        UNNotificationPresentationOptions options = UNNotificationPresentationOptionBanner |
            UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound;
        if (NSApp.isActive && [notification.request.content.categoryIdentifier isEqualToString:ChatCategory])
            options = UNNotificationPresentationOptionNone;
        completion(options);
    });
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completion {
    dispatch_async(dispatch_get_main_queue(), ^{
        if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier])
            [self openChat:response.notification.request];
        completion();
    });
}

- (void)openChat:(UNNotificationRequest *)request {
    if (![request.content.categoryIdentifier isEqualToString:ChatCategory]) return;
    NSString *key = request.content.userInfo[@"key"];
    if (![key isKindOfClass:NSString.class] || key.length > MaxKeyBytes) return;
    NSData *data = [key dataUsingEncoding:NSUTF8StringEncoding];
    if (!noticeKey(data.bytes, data.length)) return;
    if (![request.identifier isEqualToString:identifierForKey(key)]) return;
    if (_clicks.count == MaxClicks) [_clicks removeObjectAtIndex:0];
    [_clicks addObject:data];
}

- (uint64_t)readClick:(uint8_t *)dst capacity:(uint64_t)capacity {
    NSData *data = _clicks.firstObject;
    if (!data || !dst || data.length > capacity) return 0;
    [data getBytes:dst length:data.length];
    [_clicks removeObjectAtIndex:0];
    return data.length;
}

@end

uint64_t codevisor_notice_result(void) {
    @autoreleasepool {
        if (!noticeCenter()) return 0;
        return BloodNoticeResult(&feedback, NSProcessInfo.processInfo.systemUptime);
    }
}

uint64_t codevisor_notice_test(uint64_t sound) {
    @autoreleasepool {
        if (!soundIndex(sound) || [noticeCenter() status] != NoticeAllowed) return 0;
        uint64_t revision = BloodTestStart(&feedback, NSProcessInfo.processInfo.systemUptime);
        if (!revision) return 0;
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = @"Codevisor Blood";
        content.body = @"This is a test notification.";
        content.sound = notificationSound(sound);
        UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:@"codevisor.test"
                                                                             content:content
                                                                             trigger:nil];
        [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request withCompletionHandler:^(NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{
                BloodTestEnd(&feedback, revision, !error);
            });
        }];
        return 1;
    }
}
