#import <AppKit/AppKit.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/acl.h>
#include <sys/stat.h>
#include <unistd.h>

extern void *blood_mac_nswindow(uint64_t host);

enum {
    MaxNameBytes = 255,
    MaxImageBytes = 32 * 1024 * 1024,
    MaxDownloadCopies = 10000,
    PrivateFileMode = S_IRUSR | S_IWUSR
};

static NSString *imageName(const uint8_t *name, uint64_t nameLength, const uint8_t *data, uint64_t length);
static int openFolder(NSURL *folder, struct stat *identity);
static BOOL saveImage(int directory, NSURL *folder, const struct stat *identity, NSString *name,
                      const uint8_t *data, size_t length);
static NSView *sharingView(uint64_t host);
static NSRect fileActionsAnchor(NSView *view);

uint64_t codevisor_file_actions(void) {
    return 1;
}

void codevisor_file_panel_ended(uint64_t host) {
    @autoreleasepool {
        if (!host || !NSThread.isMainThread || !NSApp.isActive || NSApp.isHidden || NSApp.modalWindow) return;
        NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
        if (!window || !window.isVisible || window.isMiniaturized || window.attachedSheet || window.isKeyWindow) return;
        if (NSApp.keyWindow.isVisible || (NSApp.mainWindow && NSApp.mainWindow != window)) return;
        [window makeKeyWindow];
    }
}

uint64_t codevisor_clipboard_revision(void) {
    @autoreleasepool {
        @try {
            return (uint64_t)NSPasteboard.generalPasteboard.changeCount;
        } @catch (NSException *exception) {
            return 0;
        }
    }
}

uint64_t codevisor_download_image_to_folder(NSURL *folder, const uint8_t *name, uint64_t nameLength,
                                           const uint8_t *data, uint64_t length) {
    @autoreleasepool {
        NSString *filename = imageName(name, nameLength, data, length);
        if (!filename) return 0;

        struct stat identity;
        int directory = openFolder(folder, &identity);
        if (directory < 0) return 0;
        BOOL saved = saveImage(directory, folder, &identity, filename, data, length);
        close(directory);
        return saved;
    }
}

uint64_t codevisor_download_image(const uint8_t *name, uint64_t nameLength,
                                 const uint8_t *data, uint64_t length) {
    @autoreleasepool {
        NSURL *folder = [NSFileManager.defaultManager URLsForDirectory:NSDownloadsDirectory
                                                           inDomains:NSUserDomainMask].firstObject;
        return codevisor_download_image_to_folder(folder, name, nameLength, data, length);
    }
}

uint64_t codevisor_share_image(uint64_t host, const uint8_t *name, uint64_t nameLength,
                              const uint8_t *data, uint64_t length) {
    @autoreleasepool {
        if (!host || !NSThread.isMainThread) return 0;
        @try {
            NSString *filename = imageName(name, nameLength, data, length);
            if (!filename) return 0;
            NSView *view = sharingView(host);
            if (!view) return 0;

            NSData *original = [NSData dataWithBytes:data length:length];
            NSImage *image = [[NSImage alloc] initWithData:original];
            if (!image.isValid) return 0;
            image.accessibilityDescription = filename;

            NSSharingServicePicker *picker = [[NSSharingServicePicker alloc] initWithItems:@[image]];
            if (!picker || sharingView(host) != view) return 0;
            NSRectEdge edge = view.isFlipped ? NSMaxYEdge : NSMinYEdge;
            [picker showRelativeToRect:fileActionsAnchor(view) ofView:view preferredEdge:edge];
            return 1;
        } @catch (NSException *exception) {
            return 0;
        }
    }
}

static BOOL visibleBasename(NSString *name) {
    NSString *pattern = @"\\A(?![\\p{White_Space}\\uFEFF])"
                         @"(?![\\p{White_Space}\\p{Default_Ignorable_Code_Point}]*\\.)"
                         @"[^/\\\\:\\p{Cc}\\p{Cs}\\p{Bidi_Control}\\p{Zl}\\p{Zp}]+\\.[A-Za-z]+\\z";
    return [name rangeOfString:pattern options:NSRegularExpressionSearch].location != NSNotFound;
}

static BOOL matchesImage(NSString *extension, const uint8_t *data, uint64_t length) {
    if ([extension isEqualToString:@"png"]) {
        return length >= 33 && memcmp(data, "\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR", 16) == 0;
    }
    if ([extension isEqualToString:@"jpg"] || [extension isEqualToString:@"jpeg"]) {
        return length >= 4 && memcmp(data, "\xff\xd8\xff", 3) == 0;
    }
    if ([extension isEqualToString:@"webp"]) {
        return length >= 20 && memcmp(data, "RIFF", 4) == 0 && memcmp(data + 8, "WEBP", 4) == 0;
    }
    return NO;
}

static NSString *imageName(const uint8_t *name, uint64_t nameLength, const uint8_t *data, uint64_t length) {
    if (!name || !nameLength || nameLength > MaxNameBytes) return nil;
    if (!data || !length || length > MaxImageBytes) return nil;

    NSString *filename = [[NSString alloc] initWithBytes:name length:nameLength encoding:NSUTF8StringEncoding];
    if ([filename lengthOfBytesUsingEncoding:NSUTF8StringEncoding] != nameLength) return nil;
    if (!visibleBasename(filename)) return nil;
    if (!matchesImage(filename.pathExtension.lowercaseString, data, length)) return nil;
    return filename;
}

static int openFolder(NSURL *folder, struct stat *identity) {
    if (!folder.isFileURL || folder.host.length || [folder.pathComponents containsObject:@".."]) return -1;
    const char *path = folder.fileSystemRepresentation;
    if (!path || path[0] != '/' || path[1] == '/') return -1;

    int directory = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC);
    if (directory < 0) return -1;
    if (fstat(directory, identity) == 0 && identity->st_uid == geteuid() &&
        !(identity->st_mode & (S_IWGRP | S_IWOTH))) return directory;
    close(directory);
    return -1;
}

static BOOL sameEntry(const struct stat *expected, const struct stat *actual) {
    return expected->st_dev == actual->st_dev && expected->st_ino == actual->st_ino;
}

static BOOL sameFolder(NSURL *folder, const struct stat *identity) {
    struct stat current;
    int directory = openFolder(folder, &current);
    if (directory < 0) return NO;
    close(directory);
    return sameEntry(identity, &current);
}

static BOOL makePrivate(int file) {
    acl_t empty = acl_init(0);
    if (!empty) return NO;
    int result = acl_set_fd(file, empty);
    acl_free(empty);
    return result == 0 && fchmod(file, PrivateFileMode) == 0;
}

static BOOL writeImage(int file, const uint8_t *data, size_t remaining) {
    while (remaining) {
        ssize_t count = write(file, data, remaining);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return NO;
        data += count;
        remaining -= count;
    }
    return YES;
}

static NSString *copyName(NSString *name, NSUInteger copy) {
    if (copy == 1) return name;
    NSString *suffix = [NSString stringWithFormat:@" %lu.%@", (unsigned long)copy, name.pathExtension];
    NSUInteger room = MaxNameBytes - [suffix lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    NSString *stem = name.stringByDeletingPathExtension;
    while ([stem lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > room) {
        NSRange last = [stem rangeOfComposedCharacterSequenceAtIndex:stem.length - 1];
        stem = [stem substringToIndex:last.location];
    }
    if (!stem.length) return nil;
    return [stem stringByAppendingString:suffix];
}

static BOOL stagedEntry(int directory, const char *partial, const struct stat *created, struct stat *current) {
    return fstatat(directory, partial, current, AT_SYMLINK_NOFOLLOW) == 0 && sameEntry(created, current);
}

static BOOL publishImage(int directory, const char *partial, const struct stat *created,
                         NSString *name, size_t length) {
    for (NSUInteger copy = 1; copy <= MaxDownloadCopies; copy++) {
        @autoreleasepool {
            NSString *candidate = copyName(name, copy);
            if (!candidate) return NO;
            struct stat current;
            if (!stagedEntry(directory, partial, created, &current)) return NO;
            if (!S_ISREG(current.st_mode) || current.st_nlink != 1 || current.st_uid != geteuid()) return NO;
            if ((current.st_mode & 07777) != PrivateFileMode || current.st_size != (off_t)length) return NO;
            if (renameatx_np(directory, partial, directory, candidate.UTF8String, RENAME_EXCL) == 0) return YES;
            if (errno != EEXIST) return NO;
        }
    }
    return NO;
}

static BOOL saveImage(int directory, NSURL *folder, const struct stat *identity, NSString *name,
                      const uint8_t *data, size_t length) {
    NSString *staging = [NSString stringWithFormat:@".codevisor-blood-%@.partial", NSUUID.UUID.UUIDString];
    const char *partial = staging.UTF8String;
    int file = openat(directory, partial, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_CLOEXEC, PrivateFileMode);
    if (file < 0) return NO;

    struct stat created;
    BOOL identified = fstat(file, &created) == 0;
    BOOL complete = identified && makePrivate(file) && writeImage(file, data, length);
    if (close(file) != 0) complete = NO;
    if (complete && sameFolder(folder, identity) && publishImage(directory, partial, &created, name, length)) {
        return YES;
    }

    struct stat current;
    if (identified && stagedEntry(directory, partial, &created, &current)) unlinkat(directory, partial, 0);
    return NO;
}

static NSView *sharingView(uint64_t host) {
    if (!NSApp.isActive || NSApp.isHidden || NSApp.modalWindow) return nil;
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    if (!window || window != NSApp.keyWindow || !window.isKeyWindow) return nil;
    if (!window.isVisible || window.isMiniaturized || window.alphaValue <= 0) return nil;
    if ([window isKindOfClass:NSPanel.class] || window.sheetParent || window.attachedSheet) return nil;

    NSView *view = window.contentView;
    if (!view || view.window != window || view.isHiddenOrHasHiddenAncestor) return nil;
    if (view.alphaValue <= 0 || NSIsEmptyRect(view.visibleRect)) return nil;
    return view;
}

static NSRect fileActionsAnchor(NSView *view) {
    NSRect bounds = view.visibleRect;
    NSPoint point = [view convertPoint:view.window.mouseLocationOutsideOfEventStream fromView:nil];
    CGFloat fromTop = view.isFlipped ? point.y - NSMinY(bounds) : NSMaxY(bounds) - point.y;
    if (!NSPointInRect(point, bounds) || fromTop > 260) {
        CGFloat inset = MIN(26, NSHeight(bounds) / 2);
        point.x = NSMaxX(bounds) - MIN(28, NSWidth(bounds) / 2);
        point.y = view.isFlipped ? NSMinY(bounds) + inset : NSMaxY(bounds) - inset;
    }
    return NSMakeRect(point.x, point.y, 1, 1);
}
