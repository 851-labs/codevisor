#import <AVFoundation/AVFoundation.h>
#import <AVKit/AVKit.h>
#import <PDFKit/PDFKit.h>
#import <Quartz/Quartz.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

bool cv_inspector_has_preview(const char *extension) {
    @autoreleasepool {
        if (@available(macOS 11.0, *)) {
            UTType *type = [UTType typeWithFilenameExtension:[NSString stringWithUTF8String:extension]];
            return type && !type.dynamic && ![type isEqual:UTTypeData] &&
                   ![type conformsToType:UTTypeArchive] && ![type conformsToType:UTTypeExecutable] &&
                   ![type conformsToType:UTTypeDiskImage] && ![type conformsToType:UTTypeDatabase];
        }
        return false;
    }
}

@interface CVInspectorPDFView : PDFView
@end

@implementation CVInspectorPDFView {
    NSSize _fittedSize;
    CGFloat _fittedScale;
}

- (void)layout {
    [super layout];
    NSSize bounds = self.bounds.size;
    if (NSEqualSizes(bounds, _fittedSize) || bounds.width <= 0 || bounds.height <= 0) return;
    if (_fittedScale && self.scaleFactor != _fittedScale) return;

    if (!self.document.pageCount) return;
    PDFPage *first = [self.document pageAtIndex:0];
    PDFPage *page = self.currentPage ?: first;
    if (!page) return;
    NSSize size = [page boundsForBox:self.displayBox].size;
    if (size.width <= 0 || size.height <= 0) return;

    BOOL rotated = page.rotation % 180 != 0;
    NSEdgeInsets margin = self.pageBreakMargins;
    CGFloat width = (rotated ? size.height : size.width) + margin.left + margin.right;
    CGFloat height = (rotated ? size.width : size.height) + margin.top + margin.bottom;
    CGFloat fit = MIN(bounds.width / width, bounds.height / height);
    _fittedSize = bounds;
    self.minScaleFactor = fit / 4;
    self.maxScaleFactor = MAX(8, fit * 2);
    self.scaleFactor = fit;
    _fittedScale = self.scaleFactor;
    if (page == first) {
        [self.documentView scrollPoint:NSZeroPoint];
    } else {
        [self goToPage:page];
    }
}
@end

@interface CVInspectorPlayerView : AVPlayerView
@end

@implementation CVInspectorPlayerView
- (void)viewDidHide {
    [super viewDidHide];
    [self.player pause];
}
@end

static NSURL *fileURL(const char *path) {
    return [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
}

void *cv_inspector_pdf_read(const char *path) {
    @autoreleasepool {
        PDFDocument *document = [[PDFDocument alloc] initWithURL:fileURL(path)];
        if (!document.isLocked && !document.pageCount) return NULL;
        return (__bridge_retained void *)document;
    }
}

void cv_inspector_pdf_release(void *document) {
    CFBridgingRelease(document);
}

void *cv_inspector_pdf_view(void *document) {
    CVInspectorPDFView *view = [[CVInspectorPDFView alloc] initWithFrame:NSZeroRect];
    view.displayMode = kPDFDisplaySinglePageContinuous;
    view.displayDirection = kPDFDisplayDirectionVertical;
    view.document = (__bridge PDFDocument *)document;
    return (__bridge_retained void *)view;
}

void *cv_inspector_player(const char *path) {
    CVInspectorPlayerView *view = [[CVInspectorPlayerView alloc] initWithFrame:NSZeroRect];
    view.controlsStyle = AVPlayerViewControlsStyleFloating;
    view.player = [AVPlayer playerWithURL:fileURL(path)];
    return (__bridge_retained void *)view;
}

void *cv_inspector_quick_look(const char *path) {
    QLPreviewView *view = [[QLPreviewView alloc] initWithFrame:NSZeroRect style:QLPreviewViewStyleNormal];
    view.shouldCloseWithWindow = NO;
    view.previewItem = fileURL(path);
    return (__bridge_retained void *)view;
}

void cv_inspector_close(void *handle) {
    NSView *view = (__bridge_transfer NSView *)handle;
    if ([view isKindOfClass:QLPreviewView.class]) {
        [(QLPreviewView *)view close];
    } else if ([view isKindOfClass:AVPlayerView.class]) {
        AVPlayerView *player = (AVPlayerView *)view;
        [player.player pause];
        player.player = nil;
    } else if ([view isKindOfClass:PDFView.class]) {
        [(PDFView *)view setDocument:nil];
    }
}
