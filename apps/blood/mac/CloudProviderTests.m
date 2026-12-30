#import "CloudAccountFixture.h"

static NSString *const BrowserCode = @"private-browser-code";
static NSString *const LinkCode = @"one-time-link";

static NSDictionary *Begin(id userId) {
    return @{@"provider": @"github", @"userId": userId};
}

static NSDictionary *Complete(id userId) {
    return @{@"provider": @"github", @"userId": userId, @"code": BrowserCode};
}

static Exchange *DiscoveryWith(NSDictionary *changes) {
    Exchange *discovery = Discover();
    NSMutableDictionary *info = [discovery.json mutableCopy];
    [info addEntriesFromDictionary:changes];
    discovery.json = info;
    return discovery;
}

static Exchange *GenerateLink(NSString *link) {
    Exchange *step = Expect(@"generateLink", nil, HeaderToken, 200, @{@"token": BodyToken});
    step.header = link;
    return step;
}

static Exchange *BrowserToken(NSString *token) {
    Exchange *step = Expect(@"browserToken", @{@"token": BrowserCode}, nil, 200,
                            @{@"token": BodyToken, @"user": @{@"id": @"unverified"}});
    step.header = token;
    return step;
}

static Exchange *LinkedAccounts(void) {
    return Expect(@"accounts", nil, HeaderToken, 200, @[
        @{@"providerId": @"github", @"accessToken": @"private-github"},
        @{@"providerId": @"apple", @"refreshToken": @"private-apple"},
        @{@"providerId": @"github"},
        @{@"providerId": @"private-unknown"}
    ]);
}

static void CheckRejected(TestIdentity *identity, NSString *operation, NSDictionary *fields,
                          NSArray<Exchange *> *steps) {
    NSDictionary *record = identity.record;
    Check(identity, operation, fields, steps, @{@"ok": @NO});
    assert(identity.record == record || [identity.record isEqual:record]);
    assert(!identity.saves && !identity.clears);
}

static void CheckLoginMethods(void) {
    TestIdentity *identity = [TestIdentity new];
    NSArray *providers = @[@"email", @"apple", @"unknown", @"github", @"apple", @"credential"];
    Exchange *discovery = DiscoveryWith(@{@"authProviders": providers, @"token": BodyToken});
    Check(identity, @"loginMethods", @{}, @[discovery], @{@"methods": @[@"apple", @"github"]});

    NSDictionary *info = @{@"service": @"codevisor-cloud", @"authProviders": @[@"email"]};
    Check(identity, @"loginMethods", @{}, @[Expect(@"discover", nil, nil, 200, info)], @{@"methods": @[]});
    assert(!identity.record && !identity.saves && !identity.clears);
}

static void CheckBadDiscovery(Exchange *discovery) {
    TestIdentity *identity = SignedIn();
    CheckRejected(identity, @"loginMethods", @{}, @[discovery]);
    CheckRejected(identity, @"beginBrowser", Begin(@"person-1"), @[discovery]);
}

static NSString *RepeatedText(NSUInteger length) {
    return [@"" stringByPaddingToLength:length withString:@"x" startingAtIndex:0];
}

static void CheckInvalidBrowserDiscovery(void) {
    NSMutableArray *many = [NSMutableArray arrayWithObject:@"github"];
    while (many.count < 65) [many addObject:@"apple"];
    for (id providers in @[@"github", @[@"github", NSNull.null], @[@"github", @""],
                           @[@"github", @"bad\nname"], @[@"github", RepeatedText(65)], many]) {
        CheckBadDiscovery(DiscoveryWith(@{@"authProviders": providers}));
    }
    CheckBadDiscovery(DiscoveryWith(@{@"service": @"other"}));
    CheckBadDiscovery(DiscoveryWith(@{@"endpoints": Endpoints(@"https://other.invalid")}));
    CheckBadDiscovery(DiscoveryWith(@{@"endpoints": @{@"api": @"https://api.codevisor.dev"}}));
    CheckBadDiscovery(Expect(@"discover", nil, nil, 200, NSNull.null));
    CheckBadDiscovery(Expect(@"discover", nil, nil, 200, @{@"service": @"codevisor-cloud"}));
    Exchange *failed = Discover();
    failed.status = 503;
    CheckBadDiscovery(failed);
}

static void CheckBrowserSignIn(void) {
    TestIdentity *identity = [TestIdentity new];
    Check(identity, @"beginBrowser", Begin(NSNull.null), @[Discover()], @{@"link": @""});
    assert(!identity.record && !identity.saves && !identity.clears);

    Exchange *accounts = LinkedAccounts();
    accounts.beforeReply = ^{ assert(!identity.record && !identity.saves); };
    Check(identity, @"completeBrowser", Complete(NSNull.null),
          @[BrowserToken(HeaderToken), Session(HeaderToken), accounts],
          @{@"user": PublicUser(), @"providers": @[@"github", @"apple"]});
    assert([identity.record isEqual:Record(HeaderToken)]);
    assert(identity.saves == 1 && !identity.clears);
}

static void CheckBrowserLink(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *begin = @{@"provider": @"apple", @"userId": @"person-1"};
    Exchange *apple = DiscoveryWith(@{@"authProviders": @[@"apple"]});
    Check(identity, @"beginBrowser", begin, @[apple, GenerateLink(LinkCode)], @{@"link": LinkCode});
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);

    NSDictionary *complete = @{@"provider": @"apple", @"userId": @"person-1", @"code": BrowserCode};
    NSString *sameToken = [HeaderToken mutableCopy];
    Check(identity, @"completeBrowser", complete, @[BrowserToken(sameToken), Session(HeaderToken), LinkedAccounts()],
          @{@"user": PublicUser(), @"providers": @[@"github", @"apple"]});
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);
}

static void CheckBrowserLimits(void) {
    TestIdentity *identity = SignedIn();
    NSString *link = RepeatedText(4096);
    Check(identity, @"beginBrowser", Begin(@"person-1"), @[Discover(), GenerateLink(link)], @{@"link": link});

    NSString *code = [@"callback" stringByPaddingToLength:4096 withString:@"y" startingAtIndex:0];
    NSDictionary *fields = @{@"provider": @"github", @"userId": @"person-1", @"code": code};
    Exchange *verify = Expect(@"browserToken", @{@"token": code}, nil, 200, nil);
    verify.header = HeaderToken;
    Check(identity, @"completeBrowser", fields, @[verify, Session(HeaderToken), LinkedAccounts()],
          @{@"user": PublicUser(), @"providers": @[@"github", @"apple"]});
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);
}

static void CheckRejectedOwner(TestIdentity *identity, id userId) {
    CheckRejected(identity, @"beginBrowser", Begin(userId), @[]);
    CheckRejected(identity, @"completeBrowser", Complete(userId), @[]);
}

static void CheckBrowserOwnership(void) {
    CheckRejectedOwner([TestIdentity new], @"person-1");
    CheckRejectedOwner(SignedIn(), NSNull.null);
    CheckRejectedOwner(SignedIn(), @"person-2");
    CheckRejectedOwner(SignedIn(), @1);
    TestIdentity *invalid = [TestIdentity new];
    invalid.record = Record(@"bad token");
    CheckRejectedOwner(invalid, @"person-1");
}

static void CheckBrowserFields(void) {
    TestIdentity *identity = [TestIdentity new];
    CheckRejected(identity, @"loginMethods", @{@"provider": @"github"}, @[]);
    CheckRejected(identity, @"beginBrowser", @{@"provider": @"github"}, @[]);
    CheckRejected(identity, @"beginBrowser", @{@"userId": NSNull.null}, @[]);
    CheckRejected(identity, @"beginBrowser", Complete(NSNull.null), @[]);
    CheckRejected(identity, @"completeBrowser", Begin(NSNull.null), @[]);
    CheckRejected(identity, @"completeBrowser", @{@"provider": @"github", @"code": BrowserCode}, @[]);
    CheckRejected(identity, @"completeBrowser", @{@"userId": NSNull.null, @"code": BrowserCode}, @[]);
    NSMutableDictionary *extra = [Complete(NSNull.null) mutableCopy];
    extra[@"token"] = HeaderToken;
    CheckRejected(identity, @"completeBrowser", extra, @[]);

    for (id code in @[NSNull.null, @123, @"", @"a b", @"a\nb", @"tökén", RepeatedText(4097)]) {
        NSDictionary *fields = @{@"provider": @"github", @"userId": NSNull.null, @"code": code};
        CheckRejected(identity, @"completeBrowser", fields, @[]);
    }
}

static void CheckWrongProviders(void) {
    TestIdentity *identity = SignedIn();
    for (id provider in @[@"email", @"credential", @"GitHub", @"unknown", NSNull.null, @42]) {
        NSMutableDictionary *fields = [Begin(@"person-1") mutableCopy];
        fields[@"provider"] = provider;
        CheckRejected(identity, @"beginBrowser", fields, @[]);
        fields[@"code"] = BrowserCode;
        CheckRejected(identity, @"completeBrowser", fields, @[]);
    }
    NSDictionary *apple = @{@"provider": @"apple", @"userId": @"person-1"};
    CheckRejected(identity, @"beginBrowser", apple, @[Discover()]);
}

static void CheckLinkFailures(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *fields = Begin(@"person-1");
    Exchange *failed = GenerateLink(LinkCode);
    failed.status = 503;
    CheckRejected(identity, @"beginBrowser", fields, @[Discover(), failed]);
    CheckRejected(identity, @"beginBrowser", fields, @[Discover(), GenerateLink(nil)]);
    for (NSString *link in @[HeaderToken, @"", @"bad link", @"bad\nlink", RepeatedText(4097)]) {
        CheckRejected(identity, @"beginBrowser", fields, @[Discover(), GenerateLink(link)]);
    }
}

static void CheckExchangeFailures(void) {
    TestIdentity *identity = [TestIdentity new];
    NSDictionary *fields = Complete(NSNull.null);
    Exchange *failed = BrowserToken(HeaderToken);
    failed.status = 401;
    CheckRejected(identity, @"completeBrowser", fields, @[failed]);
    CheckRejected(identity, @"completeBrowser", fields, @[BrowserToken(nil)]);
    for (NSString *token in @[@"", @"bad token", @"bad\ntoken", @"tökén", RepeatedText(8193)]) {
        CheckRejected(identity, @"completeBrowser", fields, @[BrowserToken(token)]);
    }
    for (Exchange *session in @[Expect(@"session", nil, HeaderToken, 401, nil),
                                Expect(@"session", nil, HeaderToken, 200, NSNull.null),
                                Expect(@"session", nil, HeaderToken, 200, @{@"user": @{@"id": @42}})]) {
        CheckRejected(identity, @"completeBrowser", fields, @[BrowserToken(HeaderToken), session]);
    }
}

static void CheckLinkedSession(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *fields = Complete(@"person-1");
    Exchange *denied = BrowserToken(HeaderToken);
    denied.status = 401;
    CheckRejected(identity, @"completeBrowser", fields, @[denied]);
    CheckRejected(identity, @"completeBrowser", fields, @[BrowserToken(BodyToken)]);
    Exchange *other = Expect(@"session", nil, HeaderToken, 200, @{@"user": @{@"id": @"person-2"}});
    CheckRejected(identity, @"completeBrowser", fields, @[BrowserToken(HeaderToken), other]);
    Exchange *offline = Expect(@"session", nil, HeaderToken, 503, nil);
    CheckRejected(identity, @"completeBrowser", fields, @[BrowserToken(HeaderToken), offline]);

    Exchange *unavailable = Expect(@"accounts", nil, HeaderToken, 503, @[]);
    Check(identity, @"completeBrowser", fields, @[BrowserToken(HeaderToken), Session(HeaderToken), unavailable],
          @{@"user": PublicUser()});
    assert([identity.record isEqual:Record(HeaderToken)] && !identity.saves && !identity.clears);
}

static void CheckExpiredLink(void) {
    for (Exchange *expired in @[Expect(@"session", nil, HeaderToken, 401, nil),
                                Expect(@"session", nil, HeaderToken, 200, NSNull.null)]) {
        TestIdentity *identity = SignedIn();
        Check(identity, @"completeBrowser", Complete(@"person-1"), @[BrowserToken(HeaderToken), expired],
              @{@"user": NSNull.null});
        assert(!identity.record && identity.clears == 1 && !identity.saves);
    }
}

static void CheckBrowserStorage(void) {
    TestIdentity *identity = [TestIdentity new];
    identity.writeError = [NSError errorWithDomain:@"fixture" code:1 userInfo:nil];
    Exchange *revoke = Expect(@"signOut", @{}, HeaderToken, 200, @{});
    Check(identity, @"completeBrowser", Complete(NSNull.null),
          @[BrowserToken(HeaderToken), Session(HeaderToken), LinkedAccounts(), revoke], @{@"reason": @"storageFailed"});
    assert(!identity.record && identity.saves == 1 && !identity.clears);

    TestIdentity *stored = SignedIn();
    stored.writeError = identity.writeError;
    Exchange *expired = Expect(@"session", nil, HeaderToken, 401, nil);
    Check(stored, @"completeBrowser", Complete(@"person-1"), @[BrowserToken(HeaderToken), expired], @{@"ok": @NO});
    assert([stored.record isEqual:Record(HeaderToken)] && stored.clears == 1 && !stored.saves);
}

static void CheckBrowserChanges(void) {
    NSDictionary *other = OtherAccount();
    NSDictionary *rotated = Record(BodyToken);
    NSDictionary *changedOwner = @{@"userId": @"person-2", @"token": HeaderToken};
    CheckReplaced([TestIdentity new], @"beginBrowser", Begin(NSNull.null), @[Discover()], other);
    CheckReplaced(SignedIn(), @"beginBrowser", Begin(@"person-1"), @[Discover()], other);
    CheckReplaced(SignedIn(), @"beginBrowser", Begin(@"person-1"), @[Discover(), GenerateLink(LinkCode)], rotated);

    CheckReplaced([TestIdentity new], @"completeBrowser", Complete(NSNull.null), @[BrowserToken(HeaderToken)], other);
    CheckReplaced([TestIdentity new], @"completeBrowser", Complete(NSNull.null),
                  @[BrowserToken(HeaderToken), Session(HeaderToken), LinkedAccounts()], other);
    NSDictionary *fields = Complete(@"person-1");
    CheckReplaced(SignedIn(), @"completeBrowser", fields, @[BrowserToken(HeaderToken)], changedOwner);
    CheckReplaced(SignedIn(), @"completeBrowser", fields, @[BrowserToken(HeaderToken)], rotated);
    CheckReplaced(SignedIn(), @"completeBrowser", fields,
                  @[BrowserToken(HeaderToken), Expect(@"session", nil, HeaderToken, 401, nil)], other);
    CheckReplaced(SignedIn(), @"completeBrowser", fields,
                  @[BrowserToken(HeaderToken), Session(HeaderToken), LinkedAccounts()], rotated);
}

int main(void) {
    @autoreleasepool {
        CheckLoginMethods();
        CheckInvalidBrowserDiscovery();
        CheckBrowserSignIn();
        CheckBrowserLink();
        CheckBrowserLimits();
        CheckBrowserOwnership();
        CheckBrowserFields();
        CheckWrongProviders();
        CheckLinkFailures();
        CheckExchangeFailures();
        CheckLinkedSession();
        CheckExpiredLink();
        CheckBrowserStorage();
        CheckBrowserChanges();
    }
    return 0;
}
