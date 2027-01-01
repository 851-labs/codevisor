#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <ws2ipdef.h>
#include <iphlpapi.h>
#include <stdint.h>

static volatile LONG64 generation;
static void WINAPI changed(void *context, PMIB_IPINTERFACE_ROW row, MIB_NOTIFICATION_TYPE type) {
    (void)context; (void)row; (void)type;
    InterlockedIncrement64(&generation);
}

uint64_t client_path_generation(void) {
    static SRWLOCK lock = SRWLOCK_INIT;
    static HANDLE subscription;
    static ULONGLONG asleep;
    AcquireSRWLockExclusive(&lock);
    if (!subscription) NotifyIpInterfaceChange(AF_UNSPEC, changed, NULL, FALSE, &subscription);
    ULONGLONG awake;
    if (QueryUnbiasedInterruptTime(&awake)) {
        LONGLONG delta = (LONGLONG)GetTickCount64() - (LONGLONG)(awake / 10000);
        if (delta > (LONGLONG)asleep + 50) { asleep = (ULONGLONG)delta; InterlockedIncrement64(&generation); }
    }
    ReleaseSRWLockExclusive(&lock);
    return (uint64_t)InterlockedCompareExchange64(&generation, 0, 0);
}
