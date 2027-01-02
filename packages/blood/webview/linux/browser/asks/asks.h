// Something that Chromium asks the person, until the client has the answer.
#pragma once
#include "../linux.h"

typedef struct Asked {
    struct Asked *next;
    const Page *page;
    int id;
    // One of these.
    cef_run_context_menu_callback_t *menu;
    cef_run_quick_menu_callback_t *small_menu; // For what somebody selected with a finger.
    bool has_keyboard; // The menu does.
    cef_file_dialog_callback_t *files;
    cef_file_dialog_mode_t mode;
    cef_print_dialog_callback_t *print;
} Asked;

// Gives its number, or 0 without memory. Then the callback is still the caller's.
int remember(const Page *page, Asked what);
Asked *take(int id);
// The one for paper, or nothing. A page has only one of these at a time.
Asked *take_print(const Page *page);
// Cancels what is still open in it.
void let_go(Asked *a);

// ---- folders.c

// The page gets all files in it, once it knows the names of the folders. `files` is for that from now on.
void give_folder(const Page *page, cef_file_dialog_callback_t *files, const cef_string_t *folder);
