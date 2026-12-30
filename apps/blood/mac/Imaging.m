#import <Foundation/Foundation.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <math.h>
#include <node_api.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

NSData *BloodDecode(NSData *input, NSUInteger maxWidth, NSUInteger maxHeight,
                    NSUInteger *width, NSUInteger *height);
NSData *BloodResize(NSData *rgba, NSUInteger w, NSUInteger h, NSUInteger targetW, NSUInteger targetH);
NSData *BloodClipboardPNG(NSData *input);
NSData *BloodMarkup(NSData *original, NSData *instructions);
NSData *BloodAvatar(NSData *svg, NSUInteger side, BOOL portrait);
BOOL BloodRecycle(NSData *request);
napi_value BloodAccount(napi_env env, napi_callback_info info);

static const NSUInteger MaxRasterBytes = 32 * 1024 * 1024;
static const NSUInteger MaxClipboardBytes = 64 * 1024 * 1024;
static const NSUInteger MaxSVGBytes = 2 * 1024 * 1024;
static const NSUInteger MaxSourceEdge = 32768;
static const NSUInteger MaxEdge = 2048;
static const NSUInteger MaxAvatarSide = 384;
static const NSUInteger MaxSafeInteger = 9007199254740991ULL;

static bool ExceptionPending(napi_env env) {
    bool pending = false;
    return napi_is_exception_pending(env, &pending) == napi_ok && pending;
}

static napi_value Fail(napi_env env, const char *message) {
    if (!ExceptionPending(env)) napi_throw_error(env, NULL, message);
    return NULL;
}

static bool Dimension(napi_env env, napi_value value, NSUInteger limit, NSUInteger *result) {
    double number;
    napi_status status = napi_get_value_double(env, value, &number);
    if (status == napi_number_expected) {
        napi_throw_type_error(env, NULL, "Image dimensions must be numbers");
        return false;
    }
    if (status != napi_ok) return false;
    if (!isfinite(number) || number < 1 || number > (double)limit || trunc(number) != number) {
        napi_throw_range_error(env, NULL, "Image dimension is outside the allowed integer range");
        return false;
    }
    *result = (NSUInteger)number;
    return true;
}

static bool IsBuffer(napi_env env, napi_value value) {
    bool buffer, unshared, detached, same;
    napi_typedarray_type type;
    napi_value backing, sample, expected, actual;
    if (napi_is_buffer(env, value, &buffer) != napi_ok || !buffer) return false;
    if (napi_get_typedarray_info(env, value, &type, NULL, NULL, &backing, NULL) != napi_ok) return false;
    if (type != napi_uint8_array) return false;
    if (napi_is_arraybuffer(env, backing, &unshared) != napi_ok || !unshared) return false;
    if (napi_is_detached_arraybuffer(env, backing, &detached) != napi_ok || detached) return false;

    if (napi_create_buffer(env, 0, NULL, &sample) != napi_ok) return false;
    if (napi_get_prototype(env, sample, &expected) != napi_ok) return false;
    if (napi_get_prototype(env, value, &actual) != napi_ok) return false;
    return napi_strict_equals(env, expected, actual, &same) == napi_ok && same;
}

static NSData *CopyInput(napi_env env, napi_value value, NSUInteger minimum, NSUInteger maximum) {
    if (!IsBuffer(env, value)) {
        if (!ExceptionPending(env)) napi_throw_type_error(env, NULL, "Expected a non-shared Buffer");
        return nil;
    }

    void *bytes;
    size_t length;
    if (napi_get_buffer_info(env, value, &bytes, &length) != napi_ok) return nil;
    if (!bytes || length < minimum || length > maximum) {
        napi_throw_range_error(env, NULL, "Invalid image Buffer length");
        return nil;
    }
    return [NSData dataWithBytes:bytes length:length];
}

static napi_value CopyOutput(napi_env env, NSData *data) {
    if (!data.length) return NULL;
    napi_value buffer;
    if (napi_create_buffer_copy(env, data.length, data.bytes, NULL, &buffer) != napi_ok) return NULL;
    return buffer;
}

static napi_value DecodedImage(napi_env env, NSData *pixels, NSUInteger width, NSUInteger height) {
    napi_value rgba = CopyOutput(env, pixels);
    if (!rgba) return NULL;
    napi_value result, w, h;
    if (napi_create_object(env, &result) != napi_ok) return NULL;
    if (napi_create_uint32(env, (uint32_t)width, &w) != napi_ok) return NULL;
    if (napi_create_uint32(env, (uint32_t)height, &h) != napi_ok) return NULL;

    const napi_property_descriptor fields[] = {
        { .utf8name = "pixels", .value = rgba, .attributes = napi_default_jsproperty },
        { .utf8name = "width", .value = w, .attributes = napi_default_jsproperty },
        { .utf8name = "height", .value = h, .attributes = napi_default_jsproperty }
    };
    if (napi_define_properties(env, result, sizeof(fields) / sizeof(*fields), fields) != napi_ok) return NULL;
    return result;
}

static napi_value Decode(napi_env env, napi_value *args) {
    NSUInteger maxW, maxH;
    if (!Dimension(env, args[1], MaxSafeInteger, &maxW)) return NULL;
    if (!Dimension(env, args[2], MaxSafeInteger, &maxH)) return NULL;
    NSData *input = CopyInput(env, args[0], 1, MaxRasterBytes);
    if (!input) return NULL;

    NSUInteger w = 0, h = 0;
    NSData *pixels = BloodDecode(input, maxW, maxH, &w, &h);
    if (!w || !h || w > MIN(maxW, MaxEdge) || h > MIN(maxH, MaxEdge)) return NULL;
    if (pixels.length != w * h * 4) return NULL;
    return DecodedImage(env, pixels, w, h);
}

static napi_value Resize(napi_env env, napi_value *args) {
    NSUInteger w, h, newW, newH;
    if (!Dimension(env, args[1], MaxSourceEdge, &w)) return NULL;
    if (!Dimension(env, args[2], MaxSourceEdge, &h)) return NULL;
    if (!Dimension(env, args[3], MaxEdge, &newW)) return NULL;
    if (!Dimension(env, args[4], MaxEdge, &newH)) return NULL;
    if (w > MaxRasterBytes / 4 / h) {
        napi_throw_range_error(env, NULL, "RGBA image is too large");
        return NULL;
    }

    NSUInteger length = w * h * 4;
    NSData *input = CopyInput(env, args[0], length, length);
    if (!input) return NULL;
    NSData *pixels = BloodResize(input, w, h, newW, newH);
    if (pixels.length != newW * newH * 4) return NULL;
    return CopyOutput(env, pixels);
}

static napi_value Clipboard(napi_env env, napi_value *args) {
    NSData *input = CopyInput(env, args[0], 1, MaxRasterBytes);
    if (!input) return NULL;
    NSData *png = BloodClipboardPNG(input);
    if (png.length > MaxClipboardBytes) return NULL;
    return CopyOutput(env, png);
}

static napi_value Markup(napi_env env, napi_value *args) {
    NSData *input = CopyInput(env, args[0], 1, MaxRasterBytes);
    if (!input) return NULL;
    NSData *instructions = CopyInput(env, args[1], 1, 512 * 1024);
    if (!instructions) return NULL;
    NSData *png = BloodMarkup(input, instructions);
    if (!png.length || png.length > MaxRasterBytes) return NULL;
    return CopyOutput(env, png);
}

static napi_value Avatar(napi_env env, napi_value *args) {
    NSUInteger side;
    if (!Dimension(env, args[1], MaxAvatarSide, &side)) return NULL;
    bool portrait;
    napi_status status = napi_get_value_bool(env, args[2], &portrait);
    if (status == napi_boolean_expected) napi_throw_type_error(env, NULL, "Expected a portrait boolean");
    if (status != napi_ok) return NULL;

    NSData *trustedSVG = CopyInput(env, args[0], 1, MaxSVGBytes);
    if (!trustedSVG) return NULL;
    NSData *pixels = BloodAvatar(trustedSVG, side, portrait);
    if (pixels.length != side * side * 4) return NULL;
    return CopyOutput(env, pixels);
}

static napi_value Recycle(napi_env env, napi_value *args) {
    NSData *data = CopyInput(env, args[0], 2, 1024 * 1024);
    if (!data) return NULL;
    napi_value result;
    return napi_get_boolean(env, BloodRecycle(data), &result) == napi_ok ? result : NULL;
}

static DIR *OpenImportFolder(int fd) {
    struct stat source, opened;
    if (fstat(fd, &source) || !S_ISDIR(source.st_mode)) return NULL;

    int fresh = openat(fd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
    if (fresh < 0) return NULL;
    if (fstat(fresh, &opened) || source.st_dev != opened.st_dev || source.st_ino != opened.st_ino) {
        close(fresh);
        return NULL;
    }

    DIR *folder = fdopendir(fresh);
    if (!folder) close(fresh);
    return folder;
}

static bool OmittedFromBudget(const char *name) {
    if (!strcmp(name, ".DS_Store")) return true;
    return name[0] == '.' && (name[1] == 'g' || name[1] == 'G') &&
           (name[2] == 'i' || name[2] == 'I') && (name[3] == 't' || name[3] == 'T') && !name[4];
}

static napi_value ReadImportFolder(napi_env env, DIR *folder) {
    enum { MaxEntries = 2048, GitVariants = 8, FinderFiles = 1, DotEntries = 2 };
    napi_value names;
    if (napi_create_array(env, &names) != napi_ok) return NULL;

    uint32_t count = 0, entries = 0, records = 0;
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(folder);
        if (!entry) return errno ? NULL : names;
        if (++records > MaxEntries + GitVariants + FinderFiles + DotEntries) return NULL;

        const char *name = entry->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
        if (!OmittedFromBudget(name) && ++entries > MaxEntries) return NULL;

        napi_value bytes;
        if (napi_create_buffer_copy(env, entry->d_namlen, name, NULL, &bytes) != napi_ok) return NULL;
        if (napi_set_element(env, names, count++, bytes) != napi_ok) return NULL;
    }
}

static napi_value ListImportFolder(napi_env env, napi_value *args) {
    double fd;
    if (napi_get_value_double(env, args[0], &fd) != napi_ok) {
        napi_throw_type_error(env, NULL, "Expected a numeric folder descriptor");
        return NULL;
    }
    if (!isfinite(fd) || fd < 0 || fd > INT_MAX || trunc(fd) != fd) {
        napi_throw_range_error(env, NULL, "Invalid folder descriptor");
        return NULL;
    }

    DIR *folder = OpenImportFolder((int)fd);
    if (!folder) return NULL;
    napi_value names;
    @try {
        names = ReadImportFolder(env, folder);
    } @finally {
        if (closedir(folder)) names = NULL;
    }
    return names;
}

typedef napi_value (*ReaderOperation)(napi_env env, napi_value *args);

static napi_value Invoke(napi_env env, napi_callback_info info, size_t expected,
                         ReaderOperation operation, const char *failure) {
    @autoreleasepool {
        @try {
            enum { MaxArguments = 5 };
            napi_value args[MaxArguments + 1];
            size_t count = sizeof(args) / sizeof(*args);
            if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok) return Fail(env, failure);
            if (count != expected) {
                napi_throw_type_error(env, NULL, "Wrong number of arguments");
                return NULL;
            }
            napi_value result = operation(env, args);
            if (!result) return Fail(env, failure);
            return result;
        } @catch (...) {
            return Fail(env, failure);
        }
    }
}

static napi_value DecodeCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 3, Decode, "Unable to decode image");
}

static napi_value ResizeCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 5, Resize, "Unable to resize RGBA image");
}

static napi_value ClipboardCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 1, Clipboard, "Unable to convert image to PNG");
}

static napi_value MarkupCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 2, Markup, "Unable to annotate image");
}

static napi_value AvatarCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 3, Avatar, "Unable to render SVG avatar");
}

static napi_value RecycleCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 1, Recycle, "Unable to move items to Trash");
}

static napi_value ListImportFolderCallback(napi_env env, napi_callback_info info) {
    return Invoke(env, info, 1, ListImportFolder, "Cannot list folder or too many entries");
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        { .utf8name = "account", .method = BloodAccount, .attributes = napi_enumerable },
        { .utf8name = "decode", .method = DecodeCallback, .attributes = napi_enumerable },
        { .utf8name = "resize", .method = ResizeCallback, .attributes = napi_enumerable },
        { .utf8name = "clipboard", .method = ClipboardCallback, .attributes = napi_enumerable },
        { .utf8name = "markup", .method = MarkupCallback, .attributes = napi_enumerable },
        { .utf8name = "avatar", .method = AvatarCallback, .attributes = napi_enumerable },
        { .utf8name = "listImportFolder", .method = ListImportFolderCallback, .attributes = napi_enumerable },
        { .utf8name = "recycle", .method = RecycleCallback, .attributes = napi_enumerable }
    };
    if (napi_define_properties(env, exports, sizeof(methods) / sizeof(*methods), methods) != napi_ok) {
        return Fail(env, "Unable to export imaging functions");
    }
    return exports;
}
