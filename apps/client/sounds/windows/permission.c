#include <windows.h>
#include <roapi.h>
#include <shellapi.h>
#include <stdint.h>
#include <wchar.h>
#include <windows.ui.notifications.h>
#include <winstring.h>

typedef __x_ABI_CWindows_CUI_CNotifications_CIToastNotificationManagerStatics Manager;
typedef __x_ABI_CWindows_CUI_CNotifications_CIToastNotifier Notifier;
typedef __x_ABI_CWindows_CUI_CNotifications_CNotificationSetting Setting;

enum { OPEN_SETTINGS = 2 };
enum { OPENED = 2, DENIED = 3, NOT_NEEDED = 4 };
#define APP_ID L"dev.codevisor.Codevisor"

static HRESULT read_setting(Setting *setting) {
    static const GUID manager_id = {0x50ac103f, 0xd235, 0x4598, {0xbb, 0xef, 0x98, 0xfe, 0x4d, 0x1a, 0x3a, 0xd4}};
    static const WCHAR kind_name[] = L"Windows.UI.Notifications.ToastNotificationManager";
    HSTRING kind = nullptr, app = nullptr;
    Manager *manager = nullptr;
    Notifier *notifier = nullptr;
    WindowsCreateString(kind_name, ARRAYSIZE(kind_name) - 1, &kind);
    WindowsCreateString(APP_ID, ARRAYSIZE(APP_ID) - 1, &app);
    HRESULT result = RoGetActivationFactory(kind, &manager_id, (void **)&manager);
    if (SUCCEEDED(result)) result = manager->lpVtbl->CreateToastNotifierWithId(manager, app, &notifier);
    if (SUCCEEDED(result)) result = notifier->lpVtbl->get_Setting(notifier, setting);
    if (notifier) notifier->lpVtbl->Release(notifier);
    if (manager) manager->lpVtbl->Release(manager);
    WindowsDeleteString(app);
    WindowsDeleteString(kind);
    return result;
}

uint64_t cv_sound_permission(uint64_t action) {
    if (action == OPEN_SETTINGS) {
        const HINSTANCE opened = ShellExecuteW(nullptr, L"open", L"ms-settings:notifications", nullptr, nullptr, SW_SHOWNORMAL);
        return (INT_PTR)opened > 32 ? OPENED : 0;
    }
    Setting setting = NotificationSetting_Enabled;
    const HRESULT joined = RoInitialize(RO_INIT_MULTITHREADED);
    const bool is_known = SUCCEEDED(read_setting(&setting));
    if (SUCCEEDED(joined)) RoUninitialize();
    return is_known && setting != NotificationSetting_Enabled ? DENIED : NOT_NEEDED;
}
