#import "CloudAccountFixture.h"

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
    Check(identity, @"sandboxConsent", @{}, @[], failed);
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

static NSDictionary *EnableFields(void) {
    return @{@"userId": @"person-1", @"statementVersion": @1};
}

static Exchange *SandboxRead(NSInteger status, id payload) {
    return Expect(@"sandboxConsent", nil, HeaderToken, status, payload);
}

static Exchange *SandboxWrite(NSInteger status, id payload) {
    return Expect(@"enableSandboxes", @{@"statementVersion": @1}, HeaderToken, status, payload);
}

static void CheckSandboxFields(void) {
    TestIdentity *identity = [TestIdentity new];
    NSDictionary *failed = @{@"ok": @NO};
    Check(identity, @"sandboxConsent", @{}, @[], @{@"userId": NSNull.null});
    Check(identity, @"sandboxConsent", EnableFields(), @[], failed);
    Check(identity, @"enableSandboxes", EnableFields(), @[], failed);

    identity.record = Record(HeaderToken);
    Check(identity, @"sandboxConsent", @{@"userId": @"person-1"}, @[], failed);
    for (NSDictionary *fields in @[@{}, @{@"statementVersion": @1}, @{@"userId": @"person-1"},
                                   @{@"userId": @"person-2", @"statementVersion": @1},
                                   @{@"userId": @1, @"statementVersion": @1},
                                   @{@"userId": @"person-1", @"statementVersion": @1, @"token": BodyToken}]) {
        Check(identity, @"enableSandboxes", fields, @[], failed);
    }
    for (id version in @[@YES, @NO, @0, @2, @1.0, @1.5, @"1", NSNull.null]) {
        Check(identity, @"enableSandboxes", @{@"userId": @"person-1", @"statementVersion": version}, @[], failed);
    }
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);
}

static void CheckSandboxConsent(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *payload = @{@"agreed": @NO, @"statementVersion": @2, @"agreedVersion": @1,
                              @"userId": @"private-other", @"token": BodyToken};
    Check(identity, @"sandboxConsent", @{}, @[Session(HeaderToken), SandboxRead(200, payload)],
          @{@"userId": @"person-1", @"agreed": @NO, @"statementVersion": @2});

    NSDictionary *enabled = @{@"agreed": @YES, @"statementVersion": @1, @"userId": @"private-other",
                              @"message": @"private-detail"};
    NSDictionary *expected = @{@"userId": @"person-1", @"agreed": @YES, @"statementVersion": @1};
    Check(identity, @"sandboxConsent", @{}, @[Session(HeaderToken), SandboxRead(200, enabled)], expected);
    Check(identity, @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(200, enabled)], expected);

    NSDictionary *error = @{@"message": @"private-error", @"token": BodyToken};
    Check(identity, @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(409, error)],
          @{@"status": @409});
    Check(identity, @"sandboxConsent", @{}, @[Session(HeaderToken), SandboxRead(409, error)], @{@"ok": @NO});
    Check(identity, @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(403, error)],
          @{@"ok": @NO});
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);
}

static void CheckInvalidSandboxReplies(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *failed = @{@"ok": @NO};
    NSMutableArray *invalid = [@[@[], NSNull.null, @{}, @{@"agreed": @YES}, @{@"statementVersion": @1}]
        mutableCopy];
    for (id agreed in @[@0, @1, @"true", NSNull.null]) {
        [invalid addObject:@{@"agreed": agreed, @"statementVersion": @1}];
    }
    for (id version in @[@YES, @NO, @0, @(-1), @1.0, @1.5, @9007199254740992LL, @"1", NSNull.null]) {
        [invalid addObject:@{@"agreed": @YES, @"statementVersion": version}];
    }
    for (id payload in invalid) {
        Check(identity, @"sandboxConsent", @{}, @[Session(HeaderToken), SandboxRead(200, payload)], failed);
        Check(identity, @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(200, payload)], failed);
    }
    for (id payload in @[@{@"agreed": @NO, @"statementVersion": @1}, @{@"agreed": @YES, @"statementVersion": @2}]) {
        Check(identity, @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(200, payload)], failed);
    }
    assert(!identity.saves && !identity.clears);
}

static void CheckSandboxAccountSwitch(void) {
    TestIdentity *identity = SignedIn();
    identity.record = OtherAccount();
    Check(identity, @"enableSandboxes", EnableFields(), @[], @{@"ok": @NO});

    Exchange *session = Expect(@"session", nil, BodyToken, 200, @{@"user": @{@"id": @"person-2"}});
    NSDictionary *fields = @{@"userId": @"person-2", @"statementVersion": @1};
    NSDictionary *payload = @{@"agreed": @YES, @"statementVersion": @1};
    Exchange *write = Expect(@"enableSandboxes", @{@"statementVersion": @1}, BodyToken, 200, payload);
    Check(identity, @"enableSandboxes", fields, @[session, write],
          @{@"userId": @"person-2", @"agreed": @YES, @"statementVersion": @1});
    assert([identity.record isEqual:OtherAccount()] && !identity.saves && !identity.clears);
}

static void CheckSandboxOwnership(void) {
    Exchange *other = Expect(@"session", nil, HeaderToken, 200, @{@"user": @{@"id": @"person-2"}});
    Check(SignedIn(), @"sandboxConsent", @{}, @[other], @{@"ok": @NO});
    Check(SignedIn(), @"enableSandboxes", EnableFields(), @[other], @{@"ok": @NO});
    CheckReplaced(SignedIn(), @"sandboxConsent", @{}, @[Session(HeaderToken)], OtherAccount());
    CheckReplaced(SignedIn(), @"enableSandboxes", EnableFields(), @[Session(HeaderToken)], Record(BodyToken));

    NSDictionary *reply = @{@"agreed": @YES, @"statementVersion": @1};
    CheckReplaced(SignedIn(), @"sandboxConsent", @{}, @[Session(HeaderToken), SandboxRead(200, reply)],
                  Record(BodyToken));
    CheckReplaced(SignedIn(), @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(200, reply)],
                  OtherAccount());
    CheckReplaced(SignedIn(), @"enableSandboxes", EnableFields(), @[Session(HeaderToken), SandboxWrite(409, nil)],
                  Record(BodyToken));
}

static void CheckInvalidStoredTokens(void) {
    NSString *oversize = [@"" stringByPaddingToLength:8193 withString:@"x" startingAtIndex:0];
    for (NSString *token in @[@"bad token", @"bad\ntoken", @"tökén", oversize]) {
        TestIdentity *identity = [TestIdentity new];
        identity.record = Record(token);
        NSDictionary *failed = @{@"ok": @NO};
        Check(identity, @"status", @{}, @[], failed);
        Check(identity, @"sandboxConsent", @{}, @[], failed);
        Check(identity, @"enableSandboxes", EnableFields(), @[], failed);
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
        CheckSandboxFields();
        CheckSandboxConsent();
        CheckInvalidSandboxReplies();
        CheckSandboxOwnership();
        CheckSandboxAccountSwitch();
        CheckPreferences();
        CheckConsent();
        CheckStaleOwnership();
    }
    return 0;
}
