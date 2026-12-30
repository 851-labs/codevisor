#import "CloudAccount.h"
#import "CloudIdentity.h"
#import "CloudRequests.h"
#include <assert.h>

static NSString *const Email = @"person@example.test";
static NSString *const Password = @"private-password";
static NSString *const HeaderToken = @"private-header-token";
static NSString *const BodyToken = @"private-body-token";

@interface TestIdentity : NSObject
@property(nonatomic, copy) NSDictionary *record;
@property(nonatomic, strong) NSError *readError;
@property(nonatomic, strong) NSError *writeError;
@property(nonatomic) NSUInteger saves;
@property(nonatomic) NSUInteger clears;
@end

@implementation TestIdentity

- (NSDictionary *)session:(NSError **)error {
    if (error) *error = _readError;
    if (_readError) return nil;
    return _record;
}

- (BOOL)save:(NSDictionary *)record error:(NSError **)error {
    _saves++;
    if (error) *error = _writeError;
    if (_writeError) return NO;
    self.record = record;
    return YES;
}

- (BOOL)clear:(NSError **)error {
    _clears++;
    if (error) *error = _writeError;
    if (_writeError) return NO;
    self.record = nil;
    return YES;
}

@end

@interface Exchange : NSObject
@property(nonatomic, copy) NSString *operation;
@property(nonatomic, copy) NSDictionary *body;
@property(nonatomic, copy) NSString *token;
@property(nonatomic) NSInteger status;
@property(nonatomic, strong) id json;
@property(nonatomic, copy) NSString *header;
@property(nonatomic, copy) void (^beforeReply)(void);
@end

@implementation Exchange
@end

@interface TestRequests : NSObject
@property(nonatomic, copy) NSArray<Exchange *> *steps;
@property(nonatomic) NSUInteger index;
@end

@implementation TestRequests

- (void)send:(NSString *)operation
     payload:(NSDictionary *)body
       token:(NSString *)token
  completion:(void (^)(NSInteger, id, NSString *))completion {
    assert(_index < _steps.count);
    Exchange *step = _steps[_index++];
    assert([step.operation isEqual:operation]);
    assert(step.body == body || [step.body isEqual:body]);
    assert(step.token == token || [step.token isEqual:token]);
    if (step.beforeReply) step.beforeReply();
    completion(step.status, step.json, step.header);
}

@end

static inline Exchange *Expect(NSString *operation, NSDictionary *body, NSString *token, NSInteger status, id json) {
    Exchange *step = [Exchange new];
    step.operation = operation;
    step.body = body;
    step.token = token;
    step.status = status;
    step.json = json;
    return step;
}

static void Check(TestIdentity *identity, NSString *operation, NSDictionary *fields,
                  NSArray<Exchange *> *steps, NSDictionary *expected) {
    TestRequests *requests = [TestRequests new];
    requests.steps = steps;
    BloodCloudAccount *account = [[BloodCloudAccount alloc] initWithIdentity:(BloodCloudIdentity *)identity
                                                                    requests:(BloodCloudRequests *)requests];
    NSDictionary *result = [account perform:operation fields:fields];
    assert(requests.index == steps.count);
    assert([result isEqual:expected]);

    NSData *data = [NSJSONSerialization dataWithJSONObject:result options:0 error:NULL];
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    assert(text && ![text containsString:@"private-"]);
}

static inline NSDictionary *Record(NSString *token) {
    return @{@"userId": @"person-1", @"token": token};
}

static inline NSDictionary *OtherAccount(void) {
    return @{@"userId": @"person-2", @"token": BodyToken};
}

static inline TestIdentity *SignedIn(void) {
    TestIdentity *identity = [TestIdentity new];
    identity.record = Record(HeaderToken);
    return identity;
}

static inline NSDictionary *Credentials(void) {
    return @{@"email": Email, @"password": Password};
}

static inline NSDictionary *Endpoints(NSString *api) {
    return @{@"api": api, @"realtime": @"https://realtime.codevisor.dev"};
}

static inline Exchange *Discover(void) {
    return Expect(@"discover", nil, nil, 200, @{
        @"service": @"codevisor-cloud",
        @"authProviders": @[@"github", @"email"],
        @"endpoints": Endpoints(@"https://api.codevisor.dev")
    });
}

static inline Exchange *Login(void) {
    Exchange *login = Expect(@"signIn", Credentials(), nil, 200, @{});
    login.header = HeaderToken;
    return login;
}

static inline Exchange *Session(NSString *token) {
    return Expect(@"session", nil, token, 200, @{
        @"user": @{@"id": @"person-1", @"email": @"Person@example.test", @"name": @"Person",
                   @"accessToken": @"private-access", @"image": @"private-image"},
        @"session": @{@"token": token}
    });
}

static inline NSDictionary *PublicUser(void) {
    return @{@"id": @"person-1", @"email": @"Person@example.test", @"name": @"Person"};
}

static inline void CheckReplaced(TestIdentity *identity, NSString *operation, NSDictionary *fields,
                          NSArray<Exchange *> *steps, NSDictionary *replacement) {
    steps.lastObject.beforeReply = ^{ identity.record = replacement; };
    Check(identity, operation, fields, steps, @{@"ok": @NO});
    assert([identity.record isEqual:replacement]);
    assert(!identity.saves && !identity.clears);
}
