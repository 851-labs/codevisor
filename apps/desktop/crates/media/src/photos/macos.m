#import <AppKit/AppKit.h>
#import <ImageIO/ImageIO.h>
#import <PhotosUI/PhotosUI.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include <stdbool.h>

typedef bool (*CVPhotoReceived)(void *, const uint8_t *, size_t);
typedef void (*CVPhotosFinished)(void *, const char *);

static NSData *compatiblePhoto(CGImageSourceRef source, size_t edge) {
    NSDictionary *settings = @{
        (id)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (id)kCGImageSourceCreateThumbnailWithTransform: @YES,
        (id)kCGImageSourceThumbnailMaxPixelSize: @(edge)
    };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)settings);
    if (!image) return nil;
    CGImageAlphaInfo alpha = CGImageGetAlphaInfo(image);
    BOOL transparent = alpha == kCGImageAlphaPremultipliedLast || alpha == kCGImageAlphaPremultipliedFirst
        || alpha == kCGImageAlphaFirst || alpha == kCGImageAlphaLast;
    NSString *identifier = transparent ? @"public.png" : @"public.jpeg";
    NSMutableData *bytes = [NSMutableData data];
    CGImageDestinationRef encoder = CGImageDestinationCreateWithData(
        (__bridge CFMutableDataRef)bytes, (__bridge CFStringRef)identifier, 1, NULL);
    BOOL ok = NO;
    if (encoder) {
        NSDictionary *quality = @{(id)kCGImageDestinationLossyCompressionQuality: @0.95};
        CGImageDestinationAddImage(encoder, image, (__bridge CFDictionaryRef)quality);
        ok = CGImageDestinationFinalize(encoder);
        CFRelease(encoder);
    }
    CGImageRelease(image);
    return ok ? bytes : nil;
}

static NSData *photoBytes(NSURL *url, size_t remaining) {
    NSNumber *size = nil, *regular = nil;
    if (!url.isFileURL || ![url getResourceValue:&regular forKey:NSURLIsRegularFileKey error:nil]
        || !regular.boolValue || ![url getResourceValue:&size forKey:NSURLFileSizeKey error:nil]
        || !size.unsignedLongLongValue || size.unsignedLongLongValue > remaining) return nil;
    NSData *bytes = [NSData dataWithContentsOfURL:url options:NSDataReadingMappedIfSafe error:nil];
    if (!bytes.length || bytes.length > remaining) return nil;
    CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)bytes, NULL);
    if (!source) return nil;
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    NSUInteger w = [properties[(id)kCGImagePropertyPixelWidth] unsignedIntegerValue];
    NSUInteger h = [properties[(id)kCGImagePropertyPixelHeight] unsignedIntegerValue];
    NSString *type = (__bridge NSString *)CGImageSourceGetType(source);
    if (!type || !w || !h || w > 100000000 / h || CGImageSourceGetStatus(source) != kCGImageStatusComplete) {
        bytes = nil;
    } else if (![@[@"public.png", @"public.jpeg", @"com.compuserve.gif", @"org.webmproject.webp"] containsObject:type]) {
        bytes = compatiblePhoto(source, MAX(w, h));
    }
    CFRelease(source);
    return bytes.length <= remaining ? bytes : nil;
}

CFDataRef cv_copy_photo(CFURLRef url, size_t remaining) {
    @autoreleasepool {
        return (__bridge_retained CFDataRef)photoBytes((__bridge NSURL *)url, remaining);
    }
}

API_AVAILABLE(macos(13.0))
@interface CVPhotoPicker : NSObject <PHPickerViewControllerDelegate, NSWindowDelegate>
@property(nonatomic, strong) NSWindow *sheet;
@property(nonatomic, strong) PHPickerViewController *picker;
@property(nonatomic, strong) NSArray<PHPickerResult *> *results;
@property(nonatomic, strong) NSProgress *loading;
@property(nonatomic, strong) NSTextField *status;
@property(nonatomic) NSUInteger index;
@property(nonatomic) NSUInteger limit;
@property(nonatomic) size_t remaining;
@property(nonatomic) void *context;
@property(nonatomic) CVPhotoReceived receive;
@property(nonatomic) CVPhotosFinished finish;
- (void)end:(BOOL)accepted;
- (void)loadNext;
@end

@implementation CVPhotoPicker
- (void)end:(BOOL)accepted {
    if (!_context) return;
    void *context = _context;
    _context = NULL;
    [NSNotificationCenter.defaultCenter removeObserver:self];
    _picker.delegate = nil;
    _sheet.delegate = nil;
    [_loading cancel];
    _loading = nil;
    _results = nil;
    if (_sheet.sheetParent) [_sheet.sheetParent endSheet:_sheet];
    NSDateFormatter *date = [[NSDateFormatter alloc] init];
    date.locale = [NSLocale localeWithLocaleIdentifier:@"en_US_POSIX"];
    date.dateFormat = @"yyyy-MM-dd 'at' HH.mm.ss";
    NSString *stamp = accepted ? [date stringFromDate:[NSDate date]] : nil;
    _finish(context, stamp.UTF8String);
}

- (void)cancel:(id)sender { [self end:NO]; }
- (BOOL)windowShouldClose:(NSWindow *)sender {
    [self end:NO];
    return NO;
}

- (void)loadNext {
    if (!_context) return;
    if (_index >= _results.count) {
        [self end:YES];
        return;
    }
    NSUInteger index = _index;
    size_t remaining = _remaining;
    _status.stringValue = [NSString stringWithFormat:@"Preparing photo %lu of %lu…",
        (unsigned long)(index + 1), (unsigned long)_results.count];
    NSItemProvider *provider = _results[index].itemProvider;
    __weak CVPhotoPicker *owner = self;
    _loading = [provider loadFileRepresentationForTypeIdentifier:UTTypeImage.identifier
        completionHandler:^(NSURL *url, NSError *error) {
            @autoreleasepool {
                NSData *data = error ? nil : CFBridgingRelease(cv_copy_photo((__bridge CFURLRef)url, remaining));
                dispatch_async(dispatch_get_main_queue(), ^{
                    CVPhotoPicker *current = owner;
                    if (!current.context || current.index != index) return;
                    current.loading = nil;
                    if (current.receive(current.context, data.bytes, data.length)) {
                        current.remaining -= data.length;
                    }
                    current.index++;
                    [current loadNext];
                });
            }
        }];
}

- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
    if (!_context || _picker != picker || _results) return;
    picker.delegate = nil;
    if (!results.count || results.count > _limit) {
        [self end:NO];
        return;
    }
    _results = results;
    NSProgressIndicator *spinner = [NSProgressIndicator new];
    spinner.style = NSProgressIndicatorStyleSpinning;
    [spinner startAnimation:nil];
    _status = [NSTextField labelWithString:@"Preparing photos…"];
    NSButton *cancel = [NSButton buttonWithTitle:@"Cancel" target:self action:@selector(cancel:)];
    cancel.keyEquivalent = @"\033";
    NSStackView *stack = [NSStackView stackViewWithViews:@[spinner, _status, cancel]];
    stack.spacing = 14;
    stack.translatesAutoresizingMaskIntoConstraints = NO;
    NSView *surface = [[NSView alloc] initWithFrame:_sheet.contentView.bounds];
    [surface addSubview:stack];
    [NSLayoutConstraint activateConstraints:@[
        [stack.centerXAnchor constraintEqualToAnchor:surface.centerXAnchor],
        [stack.centerYAnchor constraintEqualToAnchor:surface.centerYAnchor]
    ]];
    _sheet.contentViewController = nil;
    _sheet.contentView = surface;
    _picker = nil;
    [_sheet makeFirstResponder:cancel];
    [self loadNext];
}
@end

bool cv_photos_available(void) {
    if (@available(macOS 13.0, *)) return true;
    return false;
}

void *cv_photos_open(void *view, size_t limit, size_t maxBytes, void *context,
                     CVPhotoReceived receive, CVPhotosFinished finish) {
    if (@available(macOS 13.0, *)) {
        NSWindow *parent = ((__bridge NSView *)view).window;
        if (!parent.isVisible || parent.isMiniaturized || parent.attachedSheet || !limit) return NULL;
        PHPickerConfiguration *config = [PHPickerConfiguration new];
        config.filter = PHPickerFilter.imagesFilter;
        config.selectionLimit = limit;
        config.selection = PHPickerConfigurationSelectionOrdered;
        config.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCompatible;
        PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:config];
        if (!picker) return NULL;
        CVPhotoPicker *owner = [CVPhotoPicker new];
        owner.picker = picker;
        owner.context = context;
        owner.limit = limit;
        owner.remaining = maxBytes;
        owner.receive = receive;
        owner.finish = finish;
        picker.delegate = owner;
        NSWindow *sheet = [NSWindow windowWithContentViewController:picker];
        if (!sheet) return NULL;
        sheet.releasedWhenClosed = NO;
        sheet.title = @"Attach Photos";
        sheet.delegate = owner;
        owner.sheet = sheet;
        [NSNotificationCenter.defaultCenter addObserver:owner selector:@selector(cancel:)
            name:NSWindowWillCloseNotification object:parent];
        __weak CVPhotoPicker *weakOwner = owner;
        [parent beginSheet:sheet completionHandler:^(NSModalResponse __unused response) {
            [weakOwner end:NO];
        }];
        return (__bridge_retained void *)owner;
    }
    return NULL;
}

void cv_photos_release(void *handle) {
    if (@available(macOS 13.0, *)) {
        CVPhotoPicker *owner = CFBridgingRelease(handle);
        [owner end:NO];
    }
}
