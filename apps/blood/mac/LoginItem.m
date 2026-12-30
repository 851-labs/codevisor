#import <Foundation/Foundation.h>
#import <ServiceManagement/ServiceManagement.h>

enum {
    Hidden = 0,
    Off = 1,
    On = 2,
    Approval = 3,
    Missing = 4,
    Waiting = 5
};

static uint64_t loginStatus(SMAppService *app) {
    switch (app.status) {
        case SMAppServiceStatusEnabled: return On;
        case SMAppServiceStatusNotRegistered: return Off;
        case SMAppServiceStatusRequiresApproval: return Approval;
        default: return Missing;
    }
}

uint64_t BloodLoginItem(SMAppService *app, uint64_t requested) {
    if (!app) return Missing;
    uint64_t status = loginStatus(app);
    if (requested == On && status == Off) [app registerAndReturnError:NULL];
    else if (requested == Off && status == On) [app unregisterAndReturnError:NULL];
    else return status;
    return loginStatus(app);
}

uint64_t codevisor_login_item(uint64_t requested) {
    @autoreleasepool {
        if (!NSThread.isMainThread || requested > Approval ||
            ![NSBundle.mainBundle.bundleIdentifier isEqual:@"com.851labs.Codevisor.Blood"]) return Hidden;

        static uint64_t value = Waiting;
        static uint64_t revision;
        static BOOL running;
        static NSTimeInterval next;
        if (requested == Approval) {
            if (value == Approval) [SMAppService openSystemSettingsLoginItems];
            return value;
        }
        NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
        if (!requested && (running || now < next)) return value;
        if (requested && !((value == Off && requested == On) || (value == On && requested == Off))) return value;
        if (requested) value = Waiting;
        running = YES;
        uint64_t operation = ++revision;
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            uint64_t updated = BloodLoginItem(SMAppService.mainAppService, requested);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (operation != revision) return;
                value = updated;
                running = NO;
                next = NSProcessInfo.processInfo.systemUptime + 1.0;
            });
        });
        return value;
    }
}
