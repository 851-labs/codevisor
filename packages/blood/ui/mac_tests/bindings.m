// A person's own DefaultKeyBinding.dict. It goes in a home folder of its own, before AppKit looks for it.
#include "harness.h"

static void expect(NSString *text, uint16_t code, uint32_t mods, int32_t key, uint32_t key_mods) {
    press(text, code, mods);
    CHECK(g_count == 1u && g_got[0].a == key && g_got[0].mods == key_mods, "%llu events, %x with %u", g_count, g_got[0].a, g_got[0].mods);
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 1) {
            // The home folder has to be there when the process starts.
            NSString *home = [NSTemporaryDirectory() stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
            NSString *folder = [home stringByAppendingPathComponent:@"Library/KeyBindings"];
            NSFileManager *files = NSFileManager.defaultManager;
            CHECK([files createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:NULL]);
            NSString *text = @"{\n"
                "  \"\\UF729\" = \"moveToBeginningOfLine:\";\n"
                "  \"$\\UF72B\" = \"moveToEndOfLineAndModifySelection:\";\n"
                "  \"^w\" = \"deleteWordBackward:\";\n"
                "  \"~d\" = \"noop:\";\n"
                "  \"^j\" = (\"moveToEndOfParagraph:\", \"insertLineBreak:\");\n"
                "  \"^x\" = { \"^k\" = \"deleteToEndOfLine:\"; };\n"
                "  \"^g\" = \"capitalizeWord:\";\n"
                "  \"^$K\" = (\"selectParagraph:\", \"delete:\");\n"
                "  \"@\\UF72C\" = \"moveToBeginningOfDocument:\";\n"
                "}\n";
            NSString *file = [folder stringByAppendingPathComponent:@"DefaultKeyBinding.dict"];
            CHECK([text writeToFile:file atomically:YES encoding:NSUTF8StringEncoding error:NULL]);
            NSTask *again = [[NSTask alloc] init];
            again.executableURL = [NSURL fileURLWithPath:@(argv[0])];
            again.arguments = @[ @"bound" ];
            again.environment = @{ @"HOME" : home, @"CFFIXED_USER_HOME" : home };
            CHECK([again launchAndReturnError:NULL]);
            [again waitUntilExit];
            [files removeItemAtPath:home error:NULL];
            return again.terminationStatus;
        }
        start();
        // Without an editor the keys are the app's.
        expect(@"w", kVK_ANSI_W, CTRL, 'w', CTRL);
        UiImeCursor caret = { .w = 1.0f, .h = 16.0f, .active = 1u };
        CHECK(blood_ui_set_ime_cursor(g_host, &caret, 1u) == 1u);

        expect(@"\uF729", kVK_Home, FN, 0xF702, CMD);
        expect(@"\uF72B", kVK_End, FN | SHIFT, 0xF703, CMD | SHIFT);
        expect(@"w", kVK_ANSI_W, CTRL, 127, OPT);
        expect(@"\uF72C", kVK_PageUp, FN | CMD, 0xF700, CMD);
        press(@"d", kVK_ANSI_D, OPT);
        CHECK(g_count == 0u);
        press(@"j", kVK_ANSI_J, CTRL);
        CHECK(g_count == 2u && g_got[0].a == 'e' && g_got[0].mods == CTRL && g_got[1].a == 13 && g_got[1].mods == SHIFT);
        // Commands that no key of ours stands for.
        expect(@"g", kVK_ANSI_G, CTRL, UI_KEY_COMMAND + 6, 0);
        press(@"K", kVK_ANSI_K, CTRL | SHIFT);
        CHECK(g_count == 2u && g_got[0].a == UI_KEY_COMMAND + 2 && g_got[1].a == 127, "%llu", g_count);
        press(@"x", kVK_ANSI_X, CTRL);
        CHECK(g_count == 0u);
        expect(@"k", kVK_ANSI_K, CTRL, 0xF728, CMD);
        // Everything else is as it was.
        expect(@"k", kVK_ANSI_K, CTRL, 'k', CTRL);
        expect(@"\r", kVK_Return, 0, 13, 0);
        expect(@"\r", kVK_Return, OPT, 13, OPT);
        expect(@"\uF72B", kVK_End, FN, 0xF72B, 0);
        blood_ui_close(g_host);
        puts("ok");
    }
    return 0;
}
