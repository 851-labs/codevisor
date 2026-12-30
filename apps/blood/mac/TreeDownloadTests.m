#import "../tree_download.m"

static void Require(BOOL condition, NSString *message) {
    if (!condition) [NSException raise:@"TreeDownloadTests" format:@"%@", message];
}

static NSString *Path(NSString *base, NSString *name) {
    return [base stringByAppendingPathComponent:name];
}

static NSString *Fixture(void) {
    char base[PATH_MAX];
    Require(realpath(NSTemporaryDirectory().fileSystemRepresentation, base) != NULL, @"Resolve temporary directory");
    NSString *pattern = Path([NSString stringWithUTF8String:base], @"BloodDownload-XXXXXX");
    char path[PATH_MAX];
    Require([pattern getFileSystemRepresentation:path maxLength:sizeof(path)], @"Encode fixture path");
    Require(mkdtemp(path) != NULL, @"Create private fixture");
    return [NSString stringWithUTF8String:path];
}

static NSString *Folder(NSString *base, NSString *name) {
    NSString *path = Path(base, name);
    Require(mkdir(path.UTF8String, 0700) == 0, path);
    return path;
}

static NSString *File(NSString *base, NSString *name, NSString *text) {
    NSString *path = Path(base, name);
    NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
    Require([data writeToFile:path options:NSDataWritingWithoutOverwriting error:NULL], path);
    return path;
}

static void CheckFile(NSString *path, NSString *text) {
    NSData *expected = [text dataUsingEncoding:NSUTF8StringEncoding];
    Require([[NSData dataWithContentsOfFile:path] isEqual:expected], path);
}

static void CheckMode(NSString *path, mode_t mode) {
    struct stat info;
    Require(!lstat(path.UTF8String, &info) && (info.st_mode & 07777) == mode, path);
}

static void CheckNames(NSString *path, NSArray *names) {
    NSArray *actual = [NSFileManager.defaultManager contentsOfDirectoryAtPath:path error:NULL];
    Require(actual && [[NSSet setWithArray:actual] isEqual:[NSSet setWithArray:names]],
            [NSString stringWithFormat:@"%@ contains %@", path, actual]);
}

static NSData *JSON(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:0 error:NULL];
    Require(data != nil, @"Encode request");
    return data;
}

static uint64_t Start(NSData *data, NSString *downloads) {
    return beginDownload(data.bytes, data.length, ^NSURL *{
        return [NSURL fileURLWithPath:downloads isDirectory:YES];
    });
}

static uint64_t Finish(uint64_t ticket) {
    Require(ticket != 0, @"Expected accepted request");
    dispatch_sync(downloadQueue, ^{});
    return codevisor_tree_result(ticket);
}

static uint64_t Export(NSArray *paths, NSString *downloads) {
    return Finish(Start(JSON(paths), downloads));
}

static void TestRequests(NSString *root) {
    NSString *downloads = Folder(root, @"request-output");
    NSString *file = File(root, @"request", @"request data");
    for (id value in @[@{}, @[], @[file, @1], @[file, NSNull.null], @[@[file]], @[file, file]]) {
        Require(!Start(JSON(value), downloads), @"Invalid request accepted");
    }
    for (NSString *invalid in @[@"", @"/", @"file", @"//file", @"/a/", @"/a//b", @"/a/../b", @"/a/./b",
                                @"/a\nb", @"/a\\b", @"/a:b", @"/a\u202eb", @"/a\u2028b",
                                @"/a/.Git", @"/a/.g\u200bit", @"/a/..namedfork/rsrc", @"/ a", @"/a ", @"/\u200ba"]) {
        Require(!Start(JSON(@[file, invalid]), downloads), @"Unsafe path accepted");
    }
    Require(!Start(nil, downloads), @"Empty input accepted");
    Require(!Start([@"[" dataUsingEncoding:NSUTF8StringEncoding], downloads), @"Broken JSON accepted");
    Require(!Start([@"[\"/a\\u0000b\"]" dataUsingEncoding:NSUTF8StringEncoding], downloads), @"Embedded NUL accepted");
    Require(!Start([@"[\"/x\",]" dataUsingEncoding:NSUTF8StringEncoding], downloads), @"Trailing comma accepted");
    Require(!Start([@"[\"/x\"]" dataUsingEncoding:NSUTF16StringEncoding], downloads), @"UTF-16 accepted");
    Require(!Start([NSData dataWithBytes:"[\"/\xff\"]" length:6], downloads), @"Invalid UTF-8 accepted");

    NSMutableArray *paths = [NSMutableArray array];
    for (int i = 0; i < 1024; i++) [paths addObject:Path(root, [NSString stringWithFormat:@"%d", i])];
    NSData *data = JSON(paths);
    Require(readPaths(data.bytes, data.length).count == 1024, @"Full selection refused");
    [paths addObject:file];
    Require(!Start(JSON(paths), downloads), @"Too many paths accepted");

    NSMutableData *full = JSON(@[file]).mutableCopy;
    NSUInteger length = full.length;
    full.length = 900000;
    memset((uint8_t *)full.mutableBytes + length, ' ', full.length - length);
    Require(readPaths(full.bytes, full.length).count == 1, @"Full request refused");
    [full appendBytes:" " length:1];
    Require(!Start(full, downloads), @"Oversized input accepted");
    CheckNames(downloads, @[]);
}

static void TestTickets(NSString *root) {
    NSString *downloads = Folder(root, @"ticket-output");
    NSString *path = File(root, @"ticket", @"payload");
    NSMutableData *input = JSON(@[path]).mutableCopy;
    dispatch_semaphore_t gate = dispatch_semaphore_create(0);
    __block uint64_t offMain = 0;
    uint64_t ticket = beginDownload(input.bytes, input.length, ^NSURL *{
        dispatch_semaphore_wait(gate, DISPATCH_TIME_FOREVER);
        offMain = codevisor_tree_result(currentTicket);
        return [NSURL fileURLWithPath:downloads isDirectory:YES];
    });
    Require(ticket && !codevisor_tree_result(ticket), @"Expected pending ticket");
    Require(codevisor_tree_result(0) == 2 && codevisor_tree_result(ticket + 1) == 2, @"Invalid ticket pending");
    Require(!Start(input, downloads), @"Overlapping export accepted");
    input.length = 0;
    dispatch_semaphore_signal(gate);
    Require(Finish(ticket) == 1 && offMain == 2, @"Ticket completion or thread policy failed");
    CheckFile(Path(downloads, @"ticket"), @"payload");

    uint64_t next = Start(JSON(@[path]), downloads);
    Require(next != ticket && Finish(next) == 1, @"New ticket failed");
    Require(codevisor_tree_result(ticket) == 2, @"Stale ticket matched new job");
    CheckNames(downloads, @[@"ticket", @"ticket 2"]);
}

static void TestCollisions(NSString *root) {
    NSString *downloads = Folder(root, @"collision-output");
    NSString *first = File(Folder(root, @"one"), @"log.tar.gz", @"first");
    NSString *second = File(Folder(root, @"two"), @"log.tar.gz", @"second");
    NSString *bare = File(root, @"README", @"");
    NSString *existing = File(downloads, @"log.tar.gz", @"existing");
    NSString *link = Path(downloads, @"log.tar 2.gz");
    Require(!symlink(existing.UTF8String, link.UTF8String), @"Create collision symlink");
    Folder(downloads, @"README");
    Require(Export(@[first, second, bare], downloads) == 1, @"Collision export failed");
    CheckFile(existing, @"existing");
    struct stat info;
    Require(!lstat(link.UTF8String, &info) && S_ISLNK(info.st_mode), @"Collision symlink replaced");
    CheckFile(Path(downloads, @"log.tar 3.gz"), @"first");
    CheckFile(Path(downloads, @"log.tar 4.gz"), @"second");
    CheckFile(Path(downloads, @"README 2"), @"");
    CheckNames(Path(downloads, @"README"), @[]);
    CheckMode(Path(downloads, @"log.tar 3.gz"), 0600);
    CheckNames(downloads, @[@"log.tar.gz", @"log.tar 2.gz", @"log.tar 3.gz", @"log.tar 4.gz", @"README", @"README 2"]);
}

static void TestFolders(NSString *root) {
    NSString *downloads = Folder(root, @"folder-output");
    NSString *folder = Folder(root, @"project.v1");
    NSString *sub = Folder(folder, @"sub");
    Folder(sub, @"empty");
    File(folder, @".config", @"hidden");
    NSString *child = Path(sub, @"数据.bin");
    NSMutableData *payload = [NSMutableData dataWithLength:150001];
    uint8_t *bytes = payload.mutableBytes;
    for (NSUInteger i = 0; i < payload.length; i++) bytes[i] = (uint8_t)i;
    Require([payload writeToFile:child atomically:NO], @"Create binary file");
    NSString *sibling = File(root, @"project.v10", @"sibling");
    NSString *existing = File(downloads, @"project.v1", @"untouched");
    Require(Export(@[child, folder, sub, sibling], downloads) == 1, @"Nested export failed");
    CheckNames(downloads, @[@"project.v1", @"project.v1 2", @"project.v10"]);
    CheckFile(existing, @"untouched");
    CheckFile(Path(downloads, @"project.v10"), @"sibling");
    NSString *copy = Path(downloads, @"project.v1 2");
    CheckMode(copy, 0700);
    CheckMode(Path(copy, @"sub"), 0700);
    CheckFile(Path(copy, @".config"), @"hidden");
    CheckNames(Path(copy, @"sub/empty"), @[]);
    Require([[NSData dataWithContentsOfFile:Path(copy, @"sub/数据.bin")] isEqual:payload], @"Binary data changed");
    Require([[NSData dataWithContentsOfFile:child] isEqual:payload], @"Source data changed");
}

static void TestUnsafeSources(NSString *root) {
    NSString *downloads = Folder(root, @"unsafe-output");
    NSString *safe = File(root, @"safe", @"original");
    NSString *old = File(downloads, @".codevisor-blood-other.partial", @"unrelated");
    NSString *bundle = Folder(root, @"bundle");
    File(bundle, @"good", @"good");
    NSString *link = Path(bundle, @"escape");
    Require(!symlink(safe.UTF8String, link.UTF8String), @"Create symlink");
    NSString *alias = Path(root, @"alias");
    Require(!symlink(bundle.UTF8String, alias.UTF8String), @"Create ancestor symlink");
    NSString *hard = File(root, @"hard", @"linked");
    Require(!linkat(AT_FDCWD, hard.UTF8String, AT_FDCWD, Path(root, @"other").UTF8String, 0), @"Create hard link");
    NSString *pipeFolder = Folder(root, @"pipes");
    NSString *fifo = Path(pipeFolder, @"fifo");
    Require(!mkfifo(fifo.UTF8String, 0600), @"Create FIFO");
    NSString *unsafe = Folder(root, @"unsafe");
    File(unsafe, @"bad\nname", @"control");
    NSString *hidden = Folder(root, @"hidden");
    File(hidden, @".g\u200bit", @"metadata");
    for (NSString *path in @[link, bundle, Path(alias, @"good"), hard, fifo, pipeFolder, unsafe,
                             hidden, Path(root, @"missing"), downloads, root]) {
        Require(Export(@[path], downloads) == 2, path);
        CheckNames(downloads, @[old.lastPathComponent]);
    }
    Require(Export(@[bundle, safe, fifo], downloads) == 3, @"Mixed batch was not partial");
    CheckNames(downloads, @[old.lastPathComponent, @"safe"]);
    CheckFile(old, @"unrelated");
    CheckFile(safe, @"original");
    CheckFile(Path(downloads, @"safe"), @"original");
    CheckFile(Path(bundle, @"good"), @"good");
}

static void TestUnsafeDestinations(NSString *root) {
    NSString *downloads = Folder(root, @"destination-output");
    NSString *file = File(root, @"destination-test", @"data");
    NSString *alias = Path(root, @"redirect");
    Require(!symlink(downloads.UTF8String, alias.UTF8String), @"Create redirect");
    Require(Export(@[file], alias) == 2, @"Followed redirected destination");
    Require(!chmod(downloads.UTF8String, 0777), @"Change destination mode");
    Require(Export(@[file], downloads) == 2, @"Used unsafe destination");
    Require(!chmod(downloads.UTF8String, 0700), @"Restore destination mode");
    CheckNames(downloads, @[]);
}

static void TestBounds(NSString *root) {
    NSString *downloads = Folder(root, @"bounds-output");
    NSString *source = Folder(root, @"deep");
    NSString *leaf = source;
    for (NSUInteger i = 0; i <= MaxDepth; i++) leaf = Folder(leaf, @"d");
    Require(Export(@[source], downloads) == 2, @"Exceeded depth limit");
    CheckNames(downloads, @[]);
    CheckNames(leaf, @[]);

    NSString *small = Folder(root, @"small");
    File(small, @"first", @"1");
    File(small, @"second", @"2");
    NSURL *url = [NSURL fileURLWithPath:downloads isDirectory:YES];
    TreeBudget budget = {.remaining = 2};
    int directory = openDownloads(url, &budget.downloads);
    Require(directory >= 0, @"Open bounds fixture");
    Require(exportBatch(@[small], url, directory, &budget) == 2, @"Exceeded entry limit");
    close(directory);
    CheckNames(downloads, @[]);
    CheckNames(small, @[@"first", @"second"]);
}

static void TestDrift(NSString *root) {
    NSString *downloads = Folder(root, @"drift-output");
    NSURL *url = [NSURL fileURLWithPath:downloads isDirectory:YES];
    TreeBudget budget = {.remaining = MaxEntries};
    int directory = openDownloads(url, &budget.downloads);
    Require(directory >= 0, @"Open fixture");
    NSString *source = Folder(root, @"changing");
    NSString *child = File(source, @"child", @"original");
    BloodDownloadEntry *entry = selectedEntry(source, actualPath(directory), &budget);
    Require(entry && stageEntry(AT_FDCWD, source.UTF8String, directory, "stage", entry), @"Stage folder");
    Require([@"different length" writeToFile:child atomically:NO encoding:NSUTF8StringEncoding error:NULL], @"Edit child");
    Require(!publish(directory, url, &budget.downloads, source, "stage", entry), @"Published stale folder");
    discardStage(directory, "stage", entry);
    CheckNames(downloads, @[]);
    CheckFile(child, @"different length");

    entry = selectedEntry(source, actualPath(directory), &budget);
    Require([@"changed" writeToFile:child atomically:NO encoding:NSUTF8StringEncoding error:NULL], @"Edit before copy");
    Require(entry && !stageEntry(AT_FDCWD, source.UTF8String, directory, "stage", entry), @"Copied drifting child");
    discardStage(directory, "stage", entry);
    CheckNames(downloads, @[]);

    entry = selectedEntry(child, actualPath(directory), &budget);
    Require(entry && stageEntry(AT_FDCWD, child.UTF8String, directory, "stage", entry), @"Stage file");
    NSString *moved = Path(root, @"moved");
    Require(!rename(downloads.UTF8String, moved.UTF8String), @"Move destination");
    Folder(root, @"drift-output");
    Require(!publish(directory, url, &budget.downloads, child, "stage", entry), @"Published to moved destination");
    discardStage(directory, "stage", entry);
    close(directory);
    CheckNames(downloads, @[]);
    CheckNames(moved, @[]);
}

static void TestReplacement(NSString *root) {
    NSString *downloads = Folder(root, @"replacement-output");
    NSURL *url = [NSURL fileURLWithPath:downloads isDirectory:YES];
    TreeBudget budget = {.remaining = MaxEntries};
    int directory = openDownloads(url, &budget.downloads);
    Require(directory >= 0, @"Open replacement fixture");
    NSString *source = Folder(root, @"replace");
    File(source, @"child", @"original");
    BloodDownloadEntry *entry = selectedEntry(source, actualPath(directory), &budget);
    Require(entry && stageEntry(AT_FDCWD, source.UTF8String, directory, "stage", entry), @"Stage original");
    NSString *stage = Path(downloads, @"stage");
    Require(!renameat(directory, "stage/child", directory, "moved"), @"Move staged child");
    NSString *replacement = File(stage, @"child", @"replacement");
    Require(!publish(directory, url, &budget.downloads, source, "stage", entry), @"Published replacement");
    discardStage(directory, "stage", entry);
    CheckFile(replacement, @"replacement");
    CheckFile(Path(downloads, @"moved"), @"original");
    Require(!renameat(directory, "stage", directory, "saved"), @"Move staged root");
    NSString *other = File(downloads, @"stage", @"unrelated");
    discardStage(directory, "stage", entry);
    CheckFile(other, @"unrelated");
    close(directory);
}

int main(void) {
    @autoreleasepool {
        NSString *root = Fixture();
        int status = EXIT_SUCCESS;
        @try {
            TestRequests(root);
            TestTickets(root);
            TestCollisions(root);
            TestFolders(root);
            TestUnsafeSources(root);
            TestUnsafeDestinations(root);
            TestBounds(root);
            TestDrift(root);
            TestReplacement(root);
        } @catch (NSException *exception) {
            fprintf(stderr, "TreeDownloadTests: %s\n", exception.reason.UTF8String);
            status = EXIT_FAILURE;
        } @finally {
            if (![NSFileManager.defaultManager removeItemAtPath:root error:NULL]) status = EXIT_FAILURE;
        }
        return status;
    }
}
