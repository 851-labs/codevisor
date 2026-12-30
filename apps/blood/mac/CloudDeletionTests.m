#import "CloudAccountFixture.h"

static NSDictionary *Fields(void) {
    return @{@"userId": @"person-1"};
}

static Exchange *Remove(NSInteger status, id payload) {
    return Expect(@"deleteAccount", @{}, HeaderToken, status, payload);
}

static Exchange *Removed(void) {
    return Remove(200, @{@"success": @YES, @"message": @"User deleted"});
}

static void Delete(TestIdentity *identity, NSArray *steps, NSDictionary *expected) {
    Check(identity, @"deleteAccount", Fields(), steps, expected);
}

static void CheckConfirmed(void) {
    for (Exchange *reply in @[Removed(), Remove(204, nil)]) {
        TestIdentity *identity = SignedIn();
        reply.beforeReply = ^{ assert(identity.record && !identity.clears); };
        Delete(identity, @[Session(HeaderToken), reply], @{@"deleted": @YES, @"user": NSNull.null});
        assert(!identity.record && !identity.saves && identity.clears == 1);
        Delete(identity, @[], @{@"ok": @NO});
        assert(identity.clears == 1);
    }
}

static void CheckRejections(void) {
    TestIdentity *identity = SignedIn();
    NSDictionary *invalid = @{@"ok": @NO};
    Delete([TestIdentity new], @[], invalid);
    for (NSDictionary *fields in @[@{}, @{@"userId": @"person-2"}, @{@"userId": NSNull.null},
                                   @{@"userId": @"person-1", @"extra": @"private-extra"}])
        Check(identity, @"deleteAccount", fields, @[], invalid);
    for (id json in @[NSNull.null, @[@{}], @{}, @{@"user": @{@"id": @"person-2"}}]) {
        Exchange *session = Session(HeaderToken);
        session.json = json;
        Delete(identity, @[session], @{@"reason": @"checkAccount"});
    }
    Exchange *session = Session(HeaderToken);
    session.status = 429;
    Delete(identity, @[session], @{@"reason": @"rateLimited"});
    assert(!identity.saves && !identity.clears && [identity.record isEqual:Record(HeaderToken)]);
}

static void CheckFailed(void) {
    TestIdentity *identity = SignedIn();
    for (Exchange *step in @[Remove(0, nil), Remove(200, NSNull.null), Remove(200, @{}),
                             Remove(200, @{@"success": @1, @"message": @"User deleted"}),
                             Remove(200, @{@"success": @YES, @"message": @"Verification email sent"}),
                             Remove(500, @{@"message": @"private-error"}), Remove(403, nil)])
        Delete(identity, @[Session(HeaderToken), step], @{@"reason": @"unconfirmed"});
    for (Exchange *step in @[Remove(401, @{}), Remove(400, @{@"code": @"SESSION_EXPIRED"})])
        Delete(identity, @[Session(HeaderToken), step], @{@"reason": @"signInAgain"});
    Delete(identity, @[Session(HeaderToken), Remove(429, @{})], @{@"reason": @"rateLimited"});
    assert(!identity.saves && !identity.clears && [identity.record isEqual:Record(HeaderToken)]);
    identity.writeError = [NSError errorWithDomain:@"storage" code:1 userInfo:nil];
    Delete(identity, @[Session(HeaderToken), Removed()], @{@"reason": @"cleanupFailed"});
    assert(identity.clears == 1 && [identity.record isEqual:Record(HeaderToken)]);
}

static void CheckChange(void) {
    for (NSDictionary *replacement in @[OtherAccount(), Record(BodyToken)]) {
        TestIdentity *before = SignedIn();
        Exchange *session = Session(HeaderToken);
        session.beforeReply = ^{ before.record = replacement; };
        Delete(before, @[session], @{@"reason": @"checkAccount"});
        assert(!before.clears && [before.record isEqual:replacement]);
        for (Exchange *step in @[Removed(), Remove(400, @{@"code": @"SESSION_EXPIRED"})]) {
            TestIdentity *during = SignedIn();
            step.beforeReply = ^{ during.record = replacement; };
            Delete(during, @[Session(HeaderToken), step], @{@"reason": @"unconfirmed"});
            assert(!during.clears && [during.record isEqual:replacement]);
        }
    }
}

int main(void) {
    @autoreleasepool {
        CheckConfirmed();
        CheckRejections();
        CheckFailed();
        CheckChange();
    }
    return 0;
}
