// What becomes of photos once they are chosen, with made-up ones. No picker opens, and nobody's library is asked.
#define ARRIVAL_SECONDS arrival_seconds
#include <stdint.h>
// A busy Mac can take seconds to convert a photo. Only for one that never comes the test has to wait as long as this.
static int64_t arrival_seconds = 60;
// Clang asks this only of files that others include.
#pragma clang diagnostic ignored "-Wnullability-completeness"
#include "shell_mac.m"
#include "harness.h"

static NSData *image(UTType *type, bool clear) {
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef c = CGBitmapContextCreate(NULL, 40, 20, 8, 0, space, (uint32_t)(clear ? kCGImageAlphaPremultipliedLast : kCGImageAlphaNoneSkipLast));
    CGContextSetRGBFillColor(c, 1, 0, 0, clear ? 0.5 : 1);
    CGContextFillRect(c, CGRectMake(0, 0, 40, 20));
    CGImageRef drawn = CGBitmapContextCreateImage(c);
    NSMutableData *out = [NSMutableData data];
    CGImageDestinationRef to = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out, (__bridge CFStringRef)type.identifier, 1, NULL);
    CHECK(to != NULL);
    // As a phone that was held upright writes it.
    CGImageDestinationAddImage(to, drawn, (__bridge CFDictionaryRef)@{ (id)kCGImagePropertyOrientation : @(clear ? 1 : 6) });
    CHECK(CGImageDestinationFinalize(to));
    CFRelease(to);
    CGImageRelease(drawn);
    CGContextRelease(c);
    CGColorSpaceRelease(space);
    return out;
}

// A photo as the picker hands it over. Without `data` it fails, and with `late` it never comes.
static NSItemProvider *photo(NSString *name, NSArray<UTType *> *types, NSArray<NSData *> *data, bool late) {
    NSItemProvider *one = [[NSItemProvider alloc] init];
    one.suggestedName = name;
    for (NSUInteger i = 0; i < types.count; i++) {
        NSData *bytes = i < data.count ? data[i] : nil;
        [one registerDataRepresentationForTypeIdentifier:types[i].identifier visibility:NSItemProviderRepresentationVisibilityAll
            loadHandler:^NSProgress *(void (^done)(NSData *, NSError *)) {
                if (!late) done(bytes, bytes ? nil : [NSError errorWithDomain:NSCocoaErrorDomain code:NSFileReadUnknownError userInfo:nil]);
                return nil;
            }];
    }
    return one;
}

static NSString *into(void) {
    return [NSTemporaryDirectory() stringByAppendingPathComponent:[@"ui-photos-" stringByAppendingString:NSUUID.UUID.UUIDString]];
}

static NSArray<NSString *> *copies(NSArray<NSItemProvider *> *photos, NSString *folder) {
    __block NSArray<NSString *> *got = nil;
    __block int times = 0;
    copy_photos(photos, folder, ^(NSArray<NSString *> *paths) { got = paths.copy; times++; });
    NSDate *until = [NSDate dateWithTimeIntervalSinceNow:arrival_seconds + 10];
    while (!got && until.timeIntervalSinceNow > 0) [NSRunLoop.mainRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    CHECK(got && times == 1);
    return got;
}

static Parcel seen(NSString *path) { return look_at_file([NSURL fileURLWithPath:path], true); }

int main(void) {
    @autoreleasepool {
        NSString *folder = into();
        NSData *jpeg = image(UTTypeJPEG, false), *heic = image(UTTypeHEIC, false), *clear = image(UTTypeTIFF, true);
        NSArray<NSString *> *paths = copies(@[
            photo(@"IMG_1", @[ UTTypeHEIC ], @[ heic ], false),
            // The JPEG that macOS offers beside it is taken as it is.
            photo(@"IMG_1", @[ UTTypeHEIC, UTTypeJPEG ], @[ heic, jpeg ], false),
            photo(@"../a/b:c.png", @[ UTTypeTIFF ], @[ clear ], false),
            photo(nil, @[ UTTypePNG ], @[], false),
            photo(@"film", @[ UTTypeMovie ], @[ jpeg ], false),
        ], folder);
        CHECK(paths.count == 5);
        NSArray<NSString *> *names = [paths valueForKey:@"lastPathComponent"];
        CHECK([names isEqual:(@[ @"IMG_1.jpeg", @"IMG_1.jpeg", @"-a-b-c.png", @"Photo.png", @"film.jpeg" ])], "%s", names.description.UTF8String);
        for (NSString *path in paths) CHECK([path hasPrefix:[folder stringByAppendingString:@"/"]] && ![path containsString:@".."]);
        for (int i = 0; i < 2; i++) {
            Parcel p = seen(paths[(NSUInteger)i]);
            // Upright, as the person sees it.
            CHECK(p.kind == UI_PARCEL_IMAGE && p.state == UI_PARCEL_READY && p.width == 20 && p.height == 40, "%d: %ux%u", i, p.width, p.height);
        }
        const uint8_t *head = [NSData dataWithContentsOfFile:paths[0]].bytes;
        CHECK(head[0] == 0xff && head[1] == 0xd8, "a HEIC became no JPEG");
        CHECK([[NSData dataWithContentsOfFile:paths[1]] isEqual:jpeg]);
        CHECK(seen(paths[2]).state == UI_PARCEL_READY);
        CHECK(seen(paths[3]).state == UI_PARCEL_UNREADABLE && seen(paths[4]).state == UI_PARCEL_UNREADABLE);
        NSDictionary *about = [NSFileManager.defaultManager attributesOfItemAtPath:folder error:NULL];
        CHECK(about.filePosixPermissions == 0700, "others can open the folder");

        // One that never comes doesn't keep the others.
        arrival_seconds = 2;
        paths = copies(@[ photo(@"cloud", @[ UTTypeJPEG ], @[ jpeg ], true), photo(@"here", @[ UTTypeJPEG ], @[ jpeg ], false) ], folder);
        CHECK(paths.count == 2 && seen(paths[0]).state == UI_PARCEL_UNREADABLE && seen(paths[1]).state == UI_PARCEL_READY);
        CHECK(copies(@[], folder).count == 0);
        [NSFileManager.defaultManager removeItemAtPath:folder error:NULL];
        arrival_seconds = 60;

        // The app hears of them as of the files of a panel, and of a cancel too.
        start();
        CHECK(NSClassFromString(@"PHPickerViewController") == nil, "the framework came before any picker");
        folder = into();
        sheet_opens(g_host);
        photos_chosen(g_host, 7u, @[ photo(@"one", @[ UTTypeJPEG ], @[ jpeg ], false) ], folder);
        CHECK(!sheet_must_wait(g_host), "the next dialog waits for the copies");
        HostEvent some[64];
        bool heard = false;
        for (int i = 0; i < 200 && !heard; i++) {
            uint64_t n = blood_ui_poll(g_host, 10u, some, 64u);
            for (uint64_t k = 0; k < n; k++) heard = heard || (some[k].kind == UI_INBOX_EV_MENU && some[k].mods == UI_ANSWER_DIALOG && some[k].a == 1 && some[k].b == 7);
        }
        CHECK(heard);
        uint8_t wire[2048];
        uint64_t n = blood_ui_answers(g_host, 7u, wire, sizeof wire);
        CHECK(n > 0u && blood_ui_look_at(wire, n, NULL, 0u) > 0u);
        uint8_t parcels[4096];
        uint64_t size = blood_ui_look_at(wire, n, parcels, sizeof parcels);
        CHECK(size > 20u && parcels[0] == UI_PARCEL_IMAGE && parcels[4] == UI_PARCEL_READY && parcels[8] == 20 && parcels[12] == 40);
        [NSFileManager.defaultManager removeItemAtPath:folder error:NULL];
        photos_chosen(g_host, 8u, @[], folder);
        heard = false;
        for (int i = 0; i < 50 && !heard; i++) {
            n = blood_ui_poll(g_host, 10u, some, 64u);
            for (uint64_t k = 0; k < n; k++) heard = heard || (some[k].kind == UI_INBOX_EV_MENU && some[k].a == 0 && some[k].b == 8);
        }
        CHECK(heard && ![NSFileManager.defaultManager fileExistsAtPath:folder]);

        // The classes and options that the picker needs are there. Nothing of it is shown.
        CHECK(photos_class(@"PHPickerConfiguration") && photos_class(@"PHPickerViewController"));
        CHECK([photos_class(@"PHPickerFilter") respondsToSelector:@selector(imagesFilter)]);
        puts("ok");
    }
    return 0;
}
