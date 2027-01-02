#include <stdint.h>
#include <string.h>
#include <windows.h>
#include <wincrypt.h>

typedef BOOL (*Turn)(DATA_BLOB *from, DATA_BLOB *to);
static BOOL close_it(DATA_BLOB *from, DATA_BLOB *to) {
    return CryptProtectData(from, L"Codevisor", NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, to);
}
static BOOL open_it(DATA_BLOB *from, DATA_BLOB *to) {
    return CryptUnprotectData(from, NULL, NULL, NULL, NULL, CRYPTPROTECT_UI_FORBIDDEN, to);
}
static int64_t turned(Turn turn, const uint8_t *bytes, uint64_t size, uint8_t *out, uint64_t capacity) {
    DATA_BLOB from = {(DWORD)size, (BYTE *)bytes}, to = {0};
    if (size > INT32_MAX || !turn(&from, &to)) return -1;
    const DWORD length = to.cbData;
    if (length && length <= capacity) memcpy(out, to.pbData, length);
    if (to.pbData) SecureZeroMemory(to.pbData, length);
    LocalFree(to.pbData);
    return length;
}
int64_t cv_cloud_item_seal(const uint8_t *bytes, uint64_t size, uint8_t *out, uint64_t capacity) {
    return turned(close_it, bytes, size, out, capacity);
}
int64_t cv_cloud_item_unseal(const uint8_t *bytes, uint64_t size, uint8_t *out, uint64_t capacity) {
    return turned(open_it, bytes, size, out, capacity);
}
