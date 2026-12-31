// The photo picker, for menu_host.blood. Included by shell_mac.m, after drag_mac.inc.
//
// It runs in a process of macOS and hands over only what the person chose, so the app needs no permission for the
// library. The copies are written beside the main thread, and may take a while: a photo can be only in iCloud.
#import <PhotosUI/PhotosUI.h>

// Few people ever choose a photo, and the framework is large, so it comes with the first picker.
static Class photos_class(NSString *name) {
    static NSBundle *photos;
    if (!photos) photos = [NSBundle bundleWithPath:@"/System/Library/Frameworks/PhotosUI.framework"];
    return [photos load] ? NSClassFromString(name) : nil;
}

// What every harness and browser reads. The rest is converted.
static bool is_common_image(NSString *type) {
    return [@[ UTTypePNG.identifier, UTTypeJPEG.identifier, UTTypeGIF.identifier, UTTypeWebP.identifier ] containsObject:type];
}

// The kind of image to ask for: one that can stay as it is, or else the first.
static NSString *photo_type(NSArray<NSString *> *types) {
    NSString *first = nil;
    for (NSString *name in types) {
        if (is_common_image(name)) return name;
        if (!first && [[UTType typeWithIdentifier:name] conformsToType:UTTypeImage]) first = name;
    }
    return first;
}

// Writes the image at `from` upright as a JPEG, or as a PNG if it lets something through. Gives the file.
static NSURL *convert_photo(NSURL *from, NSURL *stem) {
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)from, NULL);
    Parcel p = { 0 };
    if (!measure_image(source, &p)) { if (source) CFRelease(source); return nil; }
    NSDictionary *how = @{ (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES, (id)kCGImageSourceCreateThumbnailWithTransform : @YES,
        (id)kCGImageSourceThumbnailMaxPixelSize : @(MIN(MAX(p.width, p.height), CARRIED_SIDE)) };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)how);
    // A decoded image has room for it even when the photo has none.
    NSDictionary *about = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    bool clear = [about[(id)kCGImagePropertyHasAlpha] boolValue];
    CFRelease(source);
    if (!image) return nil;
    UTType *type = clear ? UTTypePNG : UTTypeJPEG;
    NSURL *to = [stem URLByAppendingPathExtension:type.preferredFilenameExtension];
    CGImageDestinationRef out = CGImageDestinationCreateWithURL((__bridge CFURLRef)to, (__bridge CFStringRef)type.identifier, 1, NULL);
    if (out) CGImageDestinationAddImage(out, image, (__bridge CFDictionaryRef)@{ (id)kCGImageDestinationLossyCompressionQuality : @0.9 });
    bool written = out && CGImageDestinationFinalize(out);
    if (out) CFRelease(out);
    CGImageRelease(image);
    return written ? to : nil;
}

// Copies the photos into folders of their own in `into`, and calls `done` once, on the main thread, with their paths in
// the order they were chosen. One that didn't come has a path where nothing is, which says its name.
static void copy_photos(NSArray<NSItemProvider *> *photos, NSString *into, void (^done)(NSArray<NSString *> *paths)) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *folder = [[NSURL fileURLWithPath:into isDirectory:YES] URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
    NSMutableArray<NSString *> *paths = [NSMutableArray array];
    __block NSUInteger waits = photos.count;
    __block bool over = false;
    void (^finish)(void) = ^{
        if (over) return;
        over = true;
        done(paths);
    };
    for (NSUInteger i = 0; i < photos.count; i++) {
        NSItemProvider *photo = photos[i];
        NSString *type = photo_type(photo.registeredTypeIdentifiers);
        NSURL *own = [folder URLByAppendingPathComponent:[NSString stringWithFormat:@"%lu", (unsigned long)i] isDirectory:YES];
        NSString *name = image_stem(photo.suggestedName, @"Photo");
        // A file's name has room for 255 bytes.
        if (name.length > 60) name = [name substringToIndex:[name rangeOfComposedCharacterSequenceAtIndex:60].location];
        NSURL *stem = [own URLByAppendingPathComponent:name];
        NSString *ending = [UTType typeWithIdentifier:is_common_image(type) ? type : UTTypeJPEG.identifier].preferredFilenameExtension;
        NSURL *expected = [stem URLByAppendingPathExtension:ending];
        [paths addObject:expected.path];
        void (^came)(NSURL *) = ^(NSURL *file) {
            dispatch_async(dispatch_get_main_queue(), ^{
                if (file && !over) paths[i] = file.path;
                if (--waits == 0) finish();
            });
        };
        NSDictionary *mine = @{ NSFilePosixPermissions : @0700 };
        if (!type || ![files createDirectoryAtURL:own withIntermediateDirectories:YES attributes:mine error:NULL]) { came(nil); continue; }
        // The file goes away with the end of the block.
        [photo loadFileRepresentationForTypeIdentifier:type completionHandler:^(NSURL *file, NSError *error) {
            @autoreleasepool {
                NSURL *copy = nil;
                if (file && !error) {
                    if (!is_common_image(type)) copy = convert_photo(file, stem);
                    else if ([files copyItemAtURL:file toURL:expected error:NULL]) copy = expected;
                }
                came(copy);
            }
        }];
    }
    if (photos.count == 0) { finish(); return; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, ARRIVAL_SECONDS * (int64_t)NSEC_PER_SEC), dispatch_get_main_queue(), finish);
}

// The end of a picker: its sheet is gone, and the app hears once the photos are there, or at once without any.
static void photos_chosen(uint64_t host, uint32_t token, NSArray<NSItemProvider *> *photos, NSString *into) {
    sheet_ends(host);
    copy_photos(photos, into, ^(NSArray<NSString *> *paths) {
        if (paths.count) keep_answer(host, token, paths_wire(paths));
        push_answer(host, UI_ANSWER_DIALOG, paths.count > 0, token);
        post_wakeup_event();
    });
}

/// The picker in a sheet of the window.
@interface UiPhotoSheet : NSWindow <PHPickerViewControllerDelegate>
@property (copy) NSArray<NSItemProvider *> *photos;
@end
@implementation UiPhotoSheet
- (void)endWith:(NSArray<NSItemProvider *> *)photos {
    if (!self.sheetParent) return;
    self.photos = photos;
    [self.sheetParent endSheet:self returnCode:photos.count ? NSModalResponseOK : NSModalResponseCancel];
}
- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
    (void)picker;
    [self endWith:[results valueForKey:@"itemProvider"]];
}
// Escape, if the picker leaves it to the window.
- (void)cancelOperation:(id)sender {
    (void)sender;
    [self endWith:@[]];
}
@end

static UiPhotoSheet *photo_sheet(NSUInteger most) {
    PHPickerConfiguration *what = [[photos_class(@"PHPickerConfiguration") alloc] init];
    if (!what) return nil;
    what.filter = [photos_class(@"PHPickerFilter") imagesFilter];
    what.selectionLimit = (NSInteger)most;
    what.selection = PHPickerConfigurationSelectionOrdered;
    // macOS makes a JPEG of a HEIC itself, as when a photo is dragged out of Photos.
    what.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCompatible;
    PHPickerViewController *picker = [[photos_class(@"PHPickerViewController") alloc] initWithConfiguration:what];
    if (!picker) return nil;
    UiPhotoSheet *sheet = [UiPhotoSheet windowWithContentViewController:picker];
    sheet.styleMask = NSWindowStyleMaskTitled | NSWindowStyleMaskResizable;
    sheet.releasedWhenClosed = NO;
    sheet.contentMinSize = NSMakeSize(480, 360);
    [sheet setContentSize:NSMakeSize(820, 580)];
    picker.delegate = sheet;
    return sheet;
}

// `[most: u32][into]`
static void open_photos(uint64_t host, uint32_t token, NSData *wire) {
    Wire w = { .at = wire.bytes, .end = (const uint8_t *)wire.bytes + wire.length };
    NSUInteger most = wire_number(&w, 4);
    NSString *into = wire_text(&w, 4);
    NSWindow *window = host_window(host);
    UiPhotoSheet *sheet = !w.bad && into.absolutePath && window ? photo_sheet(most) : nil;
    if (!sheet) { push_answer(host, UI_ANSWER_DIALOG, 0, token); return; }
    sheet.appearance = window.effectiveAppearance;
    sheet_opens(host);
    [window beginSheet:sheet completionHandler:^(NSModalResponse code) {
        photos_chosen(host, token, code == NSModalResponseOK ? sheet.photos : @[], into);
    }];
}
