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
  completion:(void (^)(NSInteger, id _Nullable, NSString *_Nullable))completion {
    assert(_index < _steps.count);
    Exchange *step = _steps[_index++];
    assert([step.operation isEqual:operation]);
    assert(step.body == body || [step.body isEqual:body]);
    assert(step.token == token || [step.token isEqual:token]);
    if (step.beforeReply) step.beforeReply();
    completion(step.status, step.json, step.header);
}

@end

static Exchange *Expect(NSString *operation, NSDictionary *body, NSString *token, NSInteger status, id json) {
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

static NSDictionary *Record(NSString *token) {
    return @{@"userId": @"person-1", @"token": token};
}

static NSDictionary *OtherAccount(void) {
    return @{@"userId": @"person-2", @"token": BodyToken};
}

static TestIdentity *SignedIn(void) {
    TestIdentity *identity = [TestIdentity new];
    identity.record = Record(HeaderToken);
    return identity;
}

static NSDictionary *Credentials(void) {
    return @{@"email": Email, @"password": Password};
}

static NSDictionary *Endpoints(NSString *api) {
    return @{@"api": api, @"realtime": @"https://realtime.codevisor.dev"};
}

static Exchange *Discover(void) {
    return Expect(@"discover", nil, nil, 200, @{
        @"service": @"codevisor-cloud",
        @"authProviders": @[@"github", @"email"],
        @"endpoints": Endpoints(@"https://api.codevisor.dev")
    });
}

static Exchange *Login(void) {
    Exchange *login = Expect(@"signIn", Credentials(), nil, 200, @{});
    login.header = HeaderToken;
    return login;
}

static Exchange *Session(NSString *token) {
    return Expect(@"session", nil, token, 200, @{
        @"user": @{@"id": @"person-1", @"email": @"Person@example.test", @"name": @"Person",
                   @"accessToken": @"private-access", @"image": @"private-image"},
        @"session": @{@"token": token}
    });
}

static NSDictionary *PublicUser(void) {
    return @{@"id": @"person-1", @"email": @"Person@example.test", @"name": @"Person"};
}

static void CheckLogin(void) {
    TestIdentity *identity = [TestIdentity new];
    Check(identity, @"status", @{}, @[], @{@"user": NSNull.null});

    Exchange *login = Login();
    login.json = @{@"token": BodyToken, @"user": @{@"id": @"unverified"}};
    Exchange *accounts = Expect(@"accounts", nil, HeaderToken, 200, @[
        @{@"providerId": @"github", @"accessToken": @"private-github"},
        @{@"providerId": @"private-unknown"},
        @{@"providerId": @"apple", @"refreshToken": @"private-apple"},
        @{@"providerId": @"github"},
        @{@"providerId": @"credential", @"password": Password}
    ]);
    accounts.beforeReply = ^{ assert(!identity.record && !identity.saves); };
    Check(identity, @"signIn", Credentials(), @[Discover(), login, Session(HeaderToken), accounts],
          @{@"user": PublicUser(), @"providers": @[@"github", @"apple", @"credential"]});
    assert([identity.record isEqual:Record(HeaderToken)]);
    assert(identity.saves == 1 && !identity.clears);

    Check(identity, @"signIn", Credentials(), @[], @{@"ok": @NO});
    assert([identity.record isEqual:Record(HeaderToken)]);
}

static void CheckAcknowledgement(TestIdentity *identity, NSString *operation,
                                 NSDictionary *fields, NSDictionary *body) {
    Exchange *reply = Expect(operation, body, nil, 200, @{@"token": BodyToken});
    reply.header = HeaderToken;
    Check(identity, operation, fields, @[Discover(), reply], @{@"ok": @YES});
    assert(!identity.record && !identity.saves && !identity.clears);
}

static void CheckSignup(void) {
    TestIdentity *identity = [TestIdentity new];
    CheckAcknowledgement(identity, @"signUp", Credentials(),
                         @{@"email": Email, @"password": Password, @"name": @"person"});
    CheckAcknowledgement(identity, @"resendVerification", @{@"email": Email},
                         @{@"email": Email, @"type": @"email-verification"});

    NSDictionary *body = @{@"email": Email, @"otp": @"012345"};
    Exchange *verify = Expect(@"verify", body, nil, 200, @{@"token": BodyToken});
    Exchange *accounts = Expect(@"accounts", nil, BodyToken, 200, @[]);
    Check(identity, @"verify", @{@"email": Email, @"code": @"012345"},
          @[Discover(), verify, Session(BodyToken), accounts], @{@"user": PublicUser(), @"providers": @[]});
    assert([identity.record isEqual:Record(BodyToken)]);
    assert(identity.saves == 1 && !identity.clears);
}

static void CheckPasswordReset(void) {
    TestIdentity *identity = [TestIdentity new];
    CheckAcknowledgement(identity, @"requestPasswordReset", @{@"email": Email}, @{@"email": Email});
    CheckAcknowledgement(identity, @"resetPassword", @{@"email": Email, @"code": @"654321", @"password": Password},
                         @{@"email": Email, @"otp": @"654321", @"password": Password});
}

static void CheckInvalidFields(void) {
    TestIdentity *identity = [TestIdentity new];
    NSDictionary *failed = @{@"ok": @NO};
    for (id email in @[@"@example.test", @"person@", @"a@b@c", @"a b@example.test", NSNull.null]) {
        Check(identity, @"signIn", @{@"email": email, @"password": Password}, @[], failed);
    }
    Check(identity, @"signIn", @{@"email": Email, @"password": @""}, @[], failed);
    NSDictionary *override = @{@"email": Email, @"password": Password, @"server": @"https://other.invalid"};
    Check(identity, @"signIn", override, @[], failed);
    Check(identity, @"signUp", @{@"email": Email, @"password": Password, @"name": @"Other"}, @[], failed);
    Check(identity, @"requestPasswordReset", @{@"email": Email, @"token": BodyToken}, @[], failed);
    for (id code in @[@"12345", @"1234567", @"12a456", @"１２３４５６", @123456]) {
        Check(identity, @"verify", @{@"email": Email, @"code": code}, @[], failed);
        Check(identity, @"resetPassword", @{@"email": Email, @"code": code, @"password": Password}, @[], failed);
    }
    assert(!identity.saves && !identity.clears);
}

static void CheckUnavailable(Exchange *discovery) {
    TestIdentity *identity = [TestIdentity new];
    Check(identity, @"signIn", Credentials(), @[discovery], @{@"reason": @"emailUnavailable"});
    assert(!identity.saves && !identity.clears);
}

static void CheckInvalidDiscovery(void) {
    NSArray *invalid = @[
        @{@"service": @"other"},
        @{@"authProviders": @"email"},
        @{@"authProviders": @[@"email", NSNull.null]},
        @{@"endpoints": @{@"api": @"https://api.codevisor.dev"}},
        @{@"authProviders": @[@"github", @"credential"]},
        @{@"authProviders": @[@{@"providerId": @"email"}]},
        @{@"endpoints": @[]},
        @{@"endpoints": @{}},
        @{@"endpoints": Endpoints(@"https://api.codevisor.dev.example.invalid")},
        @{@"endpoints": Endpoints(@"http://api.codevisor.dev")}
    ];
    for (NSDictionary *change in invalid) {
        Exchange *discovery = Discover();
        NSMutableDictionary *info = [discovery.json mutableCopy];
        [info addEntriesFromDictionary:change];
        discovery.json = info;
        CheckUnavailable(discovery);
    }
    CheckUnavailable(Expect(@"discover", nil, nil, 200, NSNull.null));
    CheckUnavailable(Expect(@"discover", nil, nil, 200, @{@"service": @"codevisor-cloud"}));
    Exchange *failed = Discover();
    failed.status = 503;
    CheckUnavailable(failed);
}

static void CheckLoginError(NSInteger status, NSString *code, NSDictionary *expected) {
    TestIdentity *identity = [TestIdentity new];
    NSDictionary *payload = @{@"code": code, @"message": @"private-detail", @"token": BodyToken};
    Check(identity, @"signIn", Credentials(), @[Discover(), Expect(@"signIn", Credentials(), nil, status, payload)],
          expected);
    assert(!identity.saves && !identity.clears);
}

static void CheckRejectedLogin(void) {
    CheckLoginError(403, @"EMAIL_NOT_VERIFIED", @{@"reason": @"emailNotVerified"});
    CheckLoginError(503, @"EMAIL_DELIVERY_FAILED", @{@"reason": @"emailDeliveryFailed"});
    CheckLoginError(429, @"RATE_LIMITED", @{@"reason": @"rateLimited"});
    CheckLoginError(401, @"INVALID_CREDENTIALS", @{@"ok": @NO});

    TestIdentity *identity = [TestIdentity new];
    NSDictionary *failed = @{@"ok": @NO};
    for (id payload in @[@{}, @{@"token": NSNull.null}, @{@"token": @""}, @{@"token": @"bad token"}]) {
        Exchange *login = Expect(@"signIn", Credentials(), nil, 200, payload);
        Check(identity, @"signIn", Credentials(), @[Discover(), login], failed);
    }
    Exchange *invalidHeader = Login();
    invalidHeader.json = @{@"token": BodyToken};
    invalidHeader.header = @"bad\ntoken";
    Check(identity, @"signIn", Credentials(), @[Discover(), invalidHeader], failed);

    for (id user in @[NSNull.null, @{@"id": @"person-1"}, @{@"id": @"", @"email": Email},
                      @{@"id": @"bad\nid", @"email": Email}, @{@"id": @"person-1", @"email": @"other@example.test"}]) {
        Exchange *session = Expect(@"session", nil, HeaderToken, 200, @{@"user": user});
        Check(identity, @"signIn", Credentials(), @[Discover(), Login(), session], failed);
    }
    Exchange *denied = Expect(@"session", nil, HeaderToken, 401, nil);
    Check(identity, @"signIn", Credentials(), @[Discover(), Login(), denied], failed);
    assert(!identity.record && !identity.saves && !identity.clears);
}

static void CheckStatus(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *user = @{@"id": @"person-1", @"name": @"bad\nname", @"email": NSNull.null};
    Exchange *session = Expect(@"session", nil, HeaderToken, 200, @{@"user": user});
    Exchange *accounts = Expect(@"accounts", nil, HeaderToken, 200, @[@{@"providerId": @"unknown"}]);
    Check(identity, @"status", @{}, @[session, accounts], @{@"user": @{@"id": @"person-1"}, @"providers": @[]});

    NSArray *invalid = @[@{}, @[@{@"providerId": @"apple"}, NSNull.null], @[@{@"providerId": @42}],
                         @[@{@"providerId": @"bad\nid"}]];
    for (id payload in invalid) {
        Exchange *malformed = Expect(@"accounts", nil, HeaderToken, 200, payload);
        Check(identity, @"status", @{}, @[Session(HeaderToken), malformed], @{@"user": PublicUser()});
    }
    Exchange *offline = Expect(@"accounts", nil, HeaderToken, 503, @[]);
    Check(identity, @"status", @{}, @[Session(HeaderToken), offline], @{@"user": PublicUser()});

    Exchange *other = Expect(@"session", nil, HeaderToken, 200, @{@"user": @{@"id": @"person-2"}});
    Check(identity, @"status", @{}, @[other], @{@"ok": @NO});
    Check(identity, @"status", @{}, @[Expect(@"session", nil, HeaderToken, 503, nil)], @{@"ok": @NO});
    assert([identity.record isEqual:Record(HeaderToken)]);
    assert(!identity.saves && !identity.clears);
}

static void CheckExpiredSessions(void) {
    for (Exchange *expired in @[Expect(@"session", nil, HeaderToken, 401, nil),
                                Expect(@"session", nil, HeaderToken, 200, NSNull.null)]) {
        TestIdentity *identity = SignedIn();
        Check(identity, @"status", @{}, @[expired], @{@"user": NSNull.null});
        assert(!identity.record && identity.clears == 1 && !identity.saves);
    }
}

static void CheckLogout(void) {
    TestIdentity *identity = SignedIn();
    Check(identity, @"signOut", @{}, @[], @{@"ok": @NO});
    Check(identity, @"signOut", @{@"userId": @"person-2"}, @[], @{@"ok": @NO});
    assert(!identity.clears && [identity.record isEqual:Record(HeaderToken)]);

    Exchange *logout = Expect(@"signOut", @{}, HeaderToken, 200, @{@"token": HeaderToken});
    logout.beforeReply = ^{ assert(!identity.record && identity.clears == 1); };
    NSDictionary *owner = @{@"userId": @"person-1"};
    Check(identity, @"signOut", owner, @[logout], @{@"user": NSNull.null});
    Check(identity, @"signOut", owner, @[], @{@"user": NSNull.null});
    assert(!identity.record && identity.clears == 1 && !identity.saves);

    identity.record = OtherAccount();
    Check(identity, @"signOut", owner, @[], @{@"ok": @NO});
    Exchange *offline = Expect(@"signOut", @{}, BodyToken, 503, nil);
    Check(identity, @"signOut", @{@"userId": @"person-2"}, @[offline], @{@"user": NSNull.null});
    assert(!identity.record && identity.clears == 2);
}

static void CheckStorageFailures(void) {
    TestIdentity *identity = [TestIdentity new];
    NSError *error = [NSError errorWithDomain:@"fixture" code:1 userInfo:nil];
    NSDictionary *failed = @{@"reason": @"storageFailed"};
    identity.readError = error;
    Check(identity, @"status", @{}, @[], failed);
    Check(identity, @"signIn", Credentials(), @[], failed);

    identity.readError = nil;
    identity.writeError = error;
    Exchange *accounts = Expect(@"accounts", nil, HeaderToken, 200, @[]);
    Exchange *revoke = Expect(@"signOut", @{}, HeaderToken, 200, @{});
    Check(identity, @"signIn", Credentials(), @[Discover(), Login(), Session(HeaderToken), accounts, revoke], failed);
    assert(!identity.record && identity.saves == 1 && !identity.clears);

    identity.record = Record(HeaderToken);
    Check(identity, @"signOut", @{@"userId": @"person-1"}, @[], @{@"ok": @NO});
    assert([identity.record isEqual:Record(HeaderToken)] && identity.clears == 1);
}

static NSDictionary *ConsentBody(void) {
    return @{
        @"pluginId": @"acme/notes", @"noticeVersion": @1,
        @"consentKey": @"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        @"metadata": @{@"name": @"Notes", @"publisher": @"acme", @"version": @"1.0"}
    };
}

static NSDictionary *Consent(NSString *owner) {
    return @{@"userId": owner, @"body": ConsentBody()};
}

static void CheckInvalidStoredTokens(void) {
    NSString *oversize = [@"" stringByPaddingToLength:8193 withString:@"x" startingAtIndex:0];
    for (NSString *token in @[@"bad token", @"bad\ntoken", @"tökén", oversize]) {
        TestIdentity *identity = [TestIdentity new];
        identity.record = Record(token);
        NSDictionary *failed = @{@"ok": @NO};
        Check(identity, @"status", @{}, @[], failed);
        Check(identity, @"preferences", @{}, @[], failed);
        Check(identity, @"consent", Consent(@"person-1"), @[], failed);
        assert([identity.record isEqual:Record(token)] && !identity.saves && !identity.clears);
    }
}

static void CheckPreferences(void) {
    TestIdentity *identity = [TestIdentity new];
    Check(identity, @"preferences", @{}, @[], @{@"userId": NSNull.null, @"blockedPublishers": @[]});
    identity.record = Record(HeaderToken);
    Check(identity, @"preferences", @{@"userId": @"person-2"}, @[], @{@"ok": @NO});
    NSDictionary *payload = @{@"blockedPublishers": @[@"acme", @"example.org"], @"userId": @"person-2",
                              @"token": HeaderToken, @"consents": @[@"private-consent"]};
    Check(identity, @"preferences", @{}, @[Expect(@"preferences", nil, HeaderToken, 200, payload)],
          @{@"userId": @"person-1", @"blockedPublishers": @[@"acme", @"example.org"]});

    for (id blocked in @[NSNull.null, @"acme", @[@"acme", @1], @[@""], @[@"bad\nname"]]) {
        Exchange *invalid = Expect(@"preferences", nil, HeaderToken, 200, @{@"blockedPublishers": blocked});
        Check(identity, @"preferences", @{}, @[invalid], @{@"ok": @NO});
    }

    identity.record = OtherAccount();
    Exchange *other = Expect(@"preferences", nil, BodyToken, 200, @{@"blockedPublishers": @[]});
    Check(identity, @"preferences", @{}, @[other], @{@"userId": @"person-2", @"blockedPublishers": @[]});
    assert(!identity.saves && !identity.clears);
}

static void CheckConsent(void) {
    TestIdentity *identity = [TestIdentity new];
    NSDictionary *fields = Consent(@"person-1");
    NSDictionary *failed = @{@"ok": @NO};
    Check(identity, @"consent", fields, @[], failed);
    identity.record = Record(HeaderToken);
    Check(identity, @"consent", Consent(@"person-2"), @[], failed);
    Check(identity, @"consent", @{@"userId": @"person-1", @"body": @[]}, @[], failed);
    Check(identity, @"consent", @{@"userId": @"person-1", @"body": ConsentBody(), @"token": BodyToken}, @[], failed);

    NSDictionary *reply = @{@"ok": @YES, @"token": HeaderToken};
    Exchange *accepted = Expect(@"consent", ConsentBody(), HeaderToken, 200, reply);
    Check(identity, @"consent", fields, @[accepted], @{@"ok": @YES});
    Exchange *rejected = Expect(@"consent", ConsentBody(), HeaderToken, 400, @{@"message": @"private-error"});
    Check(identity, @"consent", fields, @[rejected], @{@"status": @400});
    Check(identity, @"consent", fields, @[Expect(@"consent", ConsentBody(), HeaderToken, 503, reply)], failed);
    Check(identity, @"consent", fields, @[Expect(@"consent", ConsentBody(), HeaderToken, 200, failed)], failed);
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);

    identity.record = OtherAccount();
    Check(identity, @"consent", fields, @[], failed);
    Exchange *other = Expect(@"consent", ConsentBody(), BodyToken, 200, @{@"ok": @YES});
    Check(identity, @"consent", Consent(@"person-2"), @[other], @{@"ok": @YES});
    assert([identity.record isEqual:OtherAccount()] && !identity.saves && !identity.clears);
}

static void CheckReplaced(TestIdentity *identity, NSString *operation, NSDictionary *fields,
                          NSArray<Exchange *> *steps, NSDictionary *replacement) {
    steps.lastObject.beforeReply = ^{ identity.record = replacement; };
    Check(identity, operation, fields, steps, @{@"ok": @NO});
    assert([identity.record isEqual:replacement]);
    assert(!identity.saves && !identity.clears);
}

static void CheckStaleOwnership(void) {
    NSDictionary *other = OtherAccount();
    Exchange *accounts = Expect(@"accounts", nil, HeaderToken, 200, @[]);
    CheckReplaced([TestIdentity new], @"signIn", Credentials(), @[Discover(), Login(), Session(HeaderToken), accounts],
                  other);
    CheckReplaced(SignedIn(), @"status", @{}, @[Session(HeaderToken), accounts], Record(BodyToken));
    CheckReplaced(SignedIn(), @"status", @{}, @[Expect(@"session", nil, HeaderToken, 401, nil)], other);

    Exchange *read = Expect(@"preferences", nil, HeaderToken, 200, @{@"blockedPublishers": @[@"acme"]});
    CheckReplaced(SignedIn(), @"preferences", @{}, @[read], @{@"userId": @"person-2", @"token": HeaderToken});
    Exchange *write = Expect(@"consent", ConsentBody(), HeaderToken, 200, @{@"ok": @YES});
    CheckReplaced(SignedIn(), @"consent", Consent(@"person-1"), @[write], Record(BodyToken));
    Exchange *rejected = Expect(@"consent", ConsentBody(), HeaderToken, 400, nil);
    CheckReplaced(SignedIn(), @"consent", Consent(@"person-1"), @[rejected], other);
}

int main(void) {
    @autoreleasepool {
        CheckLogin();
        CheckSignup();
        CheckPasswordReset();
        CheckInvalidFields();
        CheckInvalidDiscovery();
        CheckRejectedLogin();
        CheckStatus();
        CheckExpiredSessions();
        CheckLogout();
        CheckStorageFailures();
        CheckInvalidStoredTokens();
        CheckPreferences();
        CheckConsent();
        CheckStaleOwnership();
    }
    return 0;
}
