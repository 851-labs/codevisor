#define WIN32_LEAN_AND_MEAN
#ifndef UNICODE
#define UNICODE
#endif
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const int sizes[] = {16, 20, 24, 32, 40, 48, 64, 96, 128, 256};
enum { iconCount = ARRAYSIZE(sizes), maxFileBytes = 4 * 1024 * 1024 };

#pragma pack(push, 2)
typedef struct {
    WORD reserved, type, count;
} Header;

typedef struct {
    BYTE width, height, colors, reserved;
    WORD planes, bits;
    DWORD length;
} Image;

typedef struct {
    Header header;
    struct { Image image; DWORD offset; } entries[iconCount];
} Directory;

typedef struct {
    Header header;
    struct { Image image; WORD id; } entries[iconCount];
} Group;
#pragma pack(pop)

typedef struct {
    Group group;
    BYTE *png[iconCount];
} Icons;

static BOOL fail(const char *message) {
    fprintf(stderr, "icon-win: %s\n", message);
    return FALSE;
}

static DWORD bigEndian(const BYTE *bytes) {
    DWORD value;
    memcpy(&value, bytes, sizeof(value));
    return _byteswap_ulong(value);
}

static DWORD checksum(const BYTE *bytes, DWORD length) {
    DWORD crc = 0xffffffffu;
    for (DWORD i = 0; i < length; ++i) {
        crc ^= bytes[i];
        for (int bit = 0; bit < 8; ++bit)
            crc = (crc >> 1) ^ ((crc & 1) ? 0xedb88320u : 0);
    }
    return ~crc;
}

static BOOL validPng(const BYTE *png, DWORD length, DWORD side) {
    static const BYTE signature[] = {137, 80, 78, 71, 13, 10, 26, 10};
    if (length < 33 || memcmp(png, signature, sizeof(signature))) return FALSE;
    if (bigEndian(png + 8) != 13 || memcmp(png + 12, "IHDR", 4)) return FALSE;
    if (bigEndian(png + 16) != side || bigEndian(png + 20) != side) return FALSE;

    BOOL hasData = FALSE;
    for (DWORD offset = sizeof(signature); length - offset >= 12;) {
        DWORD size = bigEndian(png + offset);
        if (size > length - offset - 12) return FALSE;
        const BYTE *type = png + offset + 4;
        if (checksum(type, size + 4) != bigEndian(type + 4 + size)) return FALSE;
        if (offset != sizeof(signature) && !memcmp(type, "IHDR", 4)) return FALSE;
        if (!memcmp(type, "IDAT", 4) && size) hasData = TRUE;
        offset += size + 12;
        if (!memcmp(type, "IEND", 4)) return hasData && !size && offset == length;
    }
    return FALSE;
}

static BOOL checkIcon(HICON icon, int side) {
    if (!icon) return FALSE;
    ICONINFO info;
    BOOL found = GetIconInfo(icon, &info);
    DestroyIcon(icon);
    if (!found) return FALSE;

    BITMAP bitmap;
    BOOL valid = info.fIcon && info.hbmColor &&
        GetObjectW(info.hbmColor, sizeof(bitmap), &bitmap) == sizeof(bitmap) &&
        bitmap.bmWidth == side && bitmap.bmHeight == side;
    if (info.hbmColor) DeleteObject(info.hbmColor);
    DeleteObject(info.hbmMask);
    return valid;
}

static BOOL readBytes(HANDLE file, void *data, DWORD length) {
    DWORD read;
    return ReadFile(file, data, length, &read, NULL) && read == length;
}

static BOOL readIcons(HANDLE file, Icons *icons) {
    LARGE_INTEGER length;
    Directory dir;
    if (!GetFileSizeEx(file, &length) || length.QuadPart > maxFileBytes ||
        !readBytes(file, &dir, sizeof(dir))) return fail("invalid ICO size");
    if (dir.header.reserved || dir.header.type != 1 || dir.header.count != iconCount)
        return fail("expected an ICO with ten images");

    icons->group.header = dir.header;
    DWORD end = sizeof(dir);
    for (int i = 0; i < iconCount; ++i) {
        Image image = dir.entries[i].image;
        DWORD offset = dir.entries[i].offset;
        BYTE dimension = (BYTE)sizes[i];
        if (image.width != dimension || image.height != dimension || image.colors ||
            image.reserved || image.planes > 1 || (image.bits && image.bits != 32))
            return fail("invalid ICO dimensions, order or format");
        if (offset < end || offset > length.LowPart || !image.length ||
            image.length > length.LowPart - offset) return fail("invalid ICO image range");
        end = offset + image.length;

        BYTE *png = icons->png[i] = malloc(image.length);
        if (!png || SetFilePointer(file, (LONG)offset, NULL, FILE_BEGIN) != offset ||
            !readBytes(file, png, image.length)) return fail("cannot read ICO image");
        if (!validPng(png, image.length, sizes[i]) ||
            !checkIcon(CreateIconFromResourceEx(png, image.length, TRUE, 0x00030000, 0, 0, 0), sizes[i])) {
            fprintf(stderr, "icon-win: invalid %dpx PNG\n", sizes[i]);
            return FALSE;
        }
        image.planes = 1;
        image.bits = 32;
        icons->group.entries[i].image = image;
        icons->group.entries[i].id = (WORD)(i + 1);
    }
    return end == length.LowPart || fail("trailing ICO data");
}

static BOOL CALLBACK available(HMODULE module, LPCWSTR type, LPWSTR name, LONG_PTR last) {
    (void)module;
    (void)type;
    return !IS_INTRESOURCE(name) || !name || (ULONG_PTR)name > (ULONG_PTR)last;
}

static BOOL unusedIds(HMODULE module, LPCWSTR type, int last) {
    SetLastError(ERROR_SUCCESS);
    if (EnumResourceNamesW(module, type, available, last)) return TRUE;
    DWORD error = GetLastError();
    return error == ERROR_RESOURCE_TYPE_NOT_FOUND || error == ERROR_RESOURCE_DATA_NOT_FOUND;
}

static BOOL checkTarget(LPCWSTR path) {
    DWORD type;
    if (!GetBinaryTypeW(path, &type) || (type != SCS_64BIT_BINARY && type != SCS_32BIT_BINARY))
        return fail("expected a Windows executable");
    HMODULE module = LoadLibraryExW(path, NULL, LOAD_LIBRARY_AS_DATAFILE);
    if (!module) return fail("cannot open executable resources");
    BOOL clear = unusedIds(module, RT_GROUP_ICON, 1) && unusedIds(module, RT_ICON, iconCount);
    FreeLibrary(module);
    return clear || fail("conflicting or unreadable icon resources");
}

static BOOL embed(LPCWSTR path, Icons *icons) {
    HANDLE update = BeginUpdateResourceW(path, FALSE);
    if (!update) return fail("cannot begin resource update");
    BOOL ok = UpdateResourceW(update, RT_GROUP_ICON, MAKEINTRESOURCEW(1), 0,
                              &icons->group, sizeof(icons->group));
    for (int i = 0; ok && i < iconCount; ++i) {
        WORD id = icons->group.entries[i].id;
        DWORD length = icons->group.entries[i].image.length;
        ok = UpdateResourceW(update, RT_ICON, MAKEINTRESOURCEW(id), 0, icons->png[i], length);
    }
    if (!EndUpdateResourceW(update, !ok) || !ok) return fail("cannot write icon resources");
    return TRUE;
}

static BOOL matches(HMODULE module, LPCWSTR type, WORD id, const void *bytes, DWORD length) {
    HRSRC resource = FindResourceW(module, MAKEINTRESOURCEW(id), type);
    if (!resource || SizeofResource(module, resource) != length) return FALSE;
    HGLOBAL loaded = LoadResource(module, resource);
    const void *data = loaded ? LockResource(loaded) : NULL;
    return data && !memcmp(data, bytes, length);
}

static BOOL verify(LPCWSTR path, const Icons *icons) {
    HMODULE module = LoadLibraryExW(path, NULL, LOAD_LIBRARY_AS_DATAFILE);
    if (!module) return fail("cannot reopen updated executable");
    BOOL ok = matches(module, RT_GROUP_ICON, 1, &icons->group, sizeof(icons->group));
    for (int i = 0; ok && i < iconCount; ++i) {
        WORD id = icons->group.entries[i].id;
        DWORD length = icons->group.entries[i].image.length;
        int side = sizes[i];
        ok = matches(module, RT_ICON, id, icons->png[i], length) &&
             checkIcon((HICON)LoadImageW(module, MAKEINTRESOURCEW(1), IMAGE_ICON, side, side, 0), side);
    }
    FreeLibrary(module);
    return ok || fail("embedded icon verification failed");
}

int wmain(int argc, wchar_t **argv) {
    if (argc != 3) {
        fputs("usage: icon-win.exe <path-to-exe> <path-to-ico>\n", stderr);
        return 2;
    }

    static WCHAR path[32768];
    DWORD count = GetFullPathNameW(argv[1], ARRAYSIZE(path), path, NULL);
    if (!count || count >= ARRAYSIZE(path) || !checkTarget(path)) return 1;
    HANDLE file = CreateFileW(argv[2], GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING,
                              FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) {
        fail("cannot open ICO");
        return 1;
    }
    Icons icons = {0};
    BOOL valid = readIcons(file, &icons);
    CloseHandle(file);
    BOOL ok = valid && embed(path, &icons) && verify(path, &icons);
    for (int i = 0; i < iconCount; ++i) free(icons.png[i]);
    return ok ? 0 : 1;
}
