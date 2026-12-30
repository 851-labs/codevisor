#import <Foundation/Foundation.h>
#import <ServiceManagement/ServiceManagement.h>
#include <assert.h>

uint64_t BloodLoginItem(SMAppService *, uint64_t);
uint64_t codevisor_login_item(uint64_t);

@interface TestLogin : NSObject
@property(nonatomic) SMAppServiceStatus status;
@property(nonatomic) SMAppServiceStatus after;
@property(nonatomic) int started;
@property(nonatomic) int stopped;
@end

@implementation TestLogin
- (BOOL)registerAndReturnError:(NSError **)error {
    (void)error;
    self.started++;
    self.status = self.after;
    return self.status == SMAppServiceStatusEnabled;
}

- (BOOL)unregisterAndReturnError:(NSError **)error {
    (void)error;
    self.stopped++;
    self.status = self.after;
    return self.status == SMAppServiceStatusNotRegistered;
}
@end

int main(void) {
    @autoreleasepool {
        TestLogin *service = [TestLogin new];
        SMAppService *app = (SMAppService *)service;
        assert(BloodLoginItem(app, 0) == 1);
        assert(BloodLoginItem(app, 1) == 1);
        assert(service.started == 0 && service.stopped == 0);
        service.after = SMAppServiceStatusEnabled;
        assert(BloodLoginItem(app, 2) == 2);
        assert(BloodLoginItem(app, 2) == 2 && service.started == 1);
        assert(BloodLoginItem(app, 1) == 2 && service.stopped == 1);
        service.after = SMAppServiceStatusNotRegistered;
        assert(BloodLoginItem(app, 1) == 1 && service.stopped == 2);
        service.after = SMAppServiceStatusRequiresApproval;
        assert(BloodLoginItem(app, 2) == 3);
        assert(BloodLoginItem(app, 2) == 3 && BloodLoginItem(app, 1) == 3);
        service.status = SMAppServiceStatusNotFound;
        assert(BloodLoginItem(app, 2) == 4 && BloodLoginItem(app, 1) == 4);
        assert(service.started == 2 && service.stopped == 2);
        for (uint64_t i = 0; i < 5; i++) assert(codevisor_login_item(i) == 0);
    }
    return 0;
}
