#import "page.h"
#import <ImageIO/ImageIO.h>
#import <CoreVideo/CoreVideo.h>

// The event adapter has to exist before the first NSApplication. Chromium itself starts
// when the first CVChromiumView is attached. Every call below is on the main thread.
static NSMutableDictionary<NSNumber *, CVChromiumView *> *pages;
static NSMutableDictionary<NSNumber *, NSData *> *updates;

static void wake(void) {
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
        modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
}

static CVPixelBufferRef decode(NSData *data) {
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
    if (!source) return NULL;
    CGImageRef image = CGImageSourceCreateImageAtIndex(source, 0, NULL);
    CFRelease(source);
    if (!image) return NULL;
    size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
    CVPixelBufferRef buffer = NULL;
    NSDictionary *options = @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}, (id)kCVPixelBufferMetalCompatibilityKey: @YES};
    CVPixelBufferCreate(NULL, w, h, kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)options, &buffer);
    if (!buffer) { CGImageRelease(image); return NULL; }
    CVPixelBufferLockBaseAddress(buffer, 0);
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(CVPixelBufferGetBaseAddress(buffer), w, h, 8, CVPixelBufferGetBytesPerRow(buffer), rgb,
        (CGBitmapInfo)kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaPremultipliedFirst);
    CGColorSpaceRelease(rgb);
    if (ctx) {
        CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
        CGContextRelease(ctx);
    }
    CGImageRelease(image);
    CVPixelBufferUnlockBaseAddress(buffer, 0);
    if (!ctx) { CVPixelBufferRelease(buffer); return NULL; }
    return buffer;
}

@interface PagePicture : NSObject
@property(nonatomic, weak) CVChromiumView *page;
@property(nonatomic) NSUInteger generation;
@property(nonatomic) CVPixelBufferRef frame;
@end

@implementation PagePicture
- (void)frameChanged:(NSNotification *)note { [self capture]; }
- (void)dealloc {
    if (_frame) CVPixelBufferRelease(_frame);
}
- (void)capture {
    NSUInteger request = ++self.generation;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 150*NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (request != self.generation || !self.page.browserIsReady || !self.page.window) return;
        BloodPageSnapshot(self.page, ^(NSData *data) {
            if (!data.length || request != self.generation) return;
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                CVPixelBufferRef buffer = decode(data);
                if (!buffer) return;
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (request != self.generation || !self.page.window) { CVPixelBufferRelease(buffer); return; }
                    if (self.frame) CVPixelBufferRelease(self.frame);
                    self.frame = buffer;
                    wake();
                });
            });
        });
    });
}
@end

static NSMutableDictionary<NSNumber *, PagePicture *> *pictures;

static void publish(NSNumber *key, NSString *address, NSString *title, BOOL loading,
                    BOOL back, BOOL forward, NSString *error) {
    if (!pages[key]) return;
    NSDictionary *change = @{
        @"id": key, @"address": address ?: @"", @"title": title ?: @"", @"loading": @(loading),
        @"back": @(back), @"forward": @(forward), @"error": error ?: @""
    };
    NSData *bytes = [NSJSONSerialization dataWithJSONObject:change options:0 error:nil];
    if (!bytes || bytes.length > 1048576) return;
    updates[key] = bytes;
    wake();
}

static BOOL openPage(NSNumber *key, NSData *data) {
    NSDictionary *start = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    NSURL *proxy = [NSURL URLWithString:start[@"endpoint"]];
    BOOL tls = [proxy.scheme isEqual:@"https"];
    if (!proxy.host.length || !(tls || [proxy.scheme isEqual:@"http"])) return NO;
    NSDictionary *session = start[@"session"];
    CVChromiumView *page = BloodBrowserPage(start[@"machine"], start[@"address"], proxy.host,
        proxy.port ? proxy.port.integerValue : (tls ? 443 : 80), tls, session[@"username"], session[@"password"]);
    if (!page) return NO;
    pages[key] = page;
    PagePicture *picture = [PagePicture new];
    picture.page = page;
    pictures[key] = picture;
    page.postsFrameChangedNotifications = YES;
    [NSNotificationCenter.defaultCenter addObserver:picture selector:@selector(frameChanged:)
        name:NSViewFrameDidChangeNotification object:page];
    page.stateChanged = ^(NSString *url, NSString *title, BOOL loading, BOOL back, BOOL forward) {
        publish(key, url, title, loading, back, forward, nil);
        if (!loading) [picture capture];
    };
    page.loadFailed = ^(NSInteger code, NSString *why, NSString *url) {
        if (code != -3) publish(key, url, nil, NO, NO, NO, why);
    };
    return YES;
}

static void closePage(NSNumber *key) {
    CVChromiumView *page = pages[key];
    PagePicture *picture = pictures[key];
    if (picture) [NSNotificationCenter.defaultCenter removeObserver:picture];
    [pictures removeObjectForKey:key];
    [pages removeObjectForKey:key];
    [updates removeObjectForKey:key];
    [page closeBrowser];
    [page removeFromSuperview];
}

extern "C" uint64_t cv_web_v1(uint64_t op, uint64_t number, const uint8_t *input, uint64_t count,
                              uint8_t *output, uint64_t capacity) {
    @autoreleasepool {
        if (![NSThread isMainThread]) return 0;
        NSNumber *key = @(number);
        CVChromiumView *page = pages[key];
        switch (op) {
            case 0: {
                if (NSApp || !NSBundle.mainBundle.bundleIdentifier.length) return 0;
                CVRegisterChromiumMallocZone();
                CVPrepareChromiumApplication();
                if (count) {
                    NSString *profile = [[NSString alloc] initWithBytes:input length:count encoding:NSUTF8StringEncoding];
                    if (!profile.length) return 0;
                    CVChromiumView.profilesRoot = [profile stringByAppendingPathComponent:@"Chromium-v2"];
                }
                pictures = [NSMutableDictionary dictionary];
                pages = [NSMutableDictionary dictionary];
                updates = [NSMutableDictionary dictionary];
                return 1;
            }
            case 1: return pages && !page && openPage(key, [NSData dataWithBytes:input length:count]);
            case 2: {
                NSNumber *first = updates.keyEnumerator.nextObject;
                if (!first) return 0;
                NSData *bytes = updates[first];
                if (capacity >= bytes.length) {
                    memcpy(output, bytes.bytes, bytes.length);
                    [updates removeObjectForKey:first];
                }
                return bytes.length;
            }
            case 3: [page navigate:[[NSString alloc] initWithBytes:input length:count encoding:NSUTF8StringEncoding]]; break;
            case 4: [page goBack]; break;
            case 5: [page goForward]; break;
            case 6: [page reload]; break;
            case 7: [page reloadIgnoringCache]; break;
            case 8: [page stop]; break;
            case 9: [page focusPage]; break;
            case 10: return (uint64_t)(__bridge void *)page;
            case 11: closePage(key); break;
            case 12: {
                for (NSNumber *k in pages.allKeys) closePage(k);
                __block BOOL done = NO;
                CVShutdownChromium(^{ done = YES; });
                NSDate *until = [NSDate dateWithTimeIntervalSinceNow:10];
                while (!done && until.timeIntervalSinceNow > 0) @autoreleasepool {
                    [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
                }
                return done;
            }
            case 13: {
                PagePicture *picture = pictures[key];
                CVPixelBufferRef buffer = picture.frame;
                picture.frame = NULL;
                return (uint64_t)buffer;
            }
            case 14: [pictures[key] capture]; break;
            default: return 0;
        }
        return 1;
    }
}
