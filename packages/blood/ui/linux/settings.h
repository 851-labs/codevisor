// What the person set on their desktop: light or dark, colors, buttons of windows and so on. It comes from the settings
// portal, which every desktop has, and changes while the app runs.
#pragma once
#include <stdbool.h>
#include <stdint.h>

// What a click with a button on a window's toolbar does.
typedef enum { TITLE_NOTHING, TITLE_MAXIMIZE, TITLE_MINIMIZE, TITLE_MENU } TitleAction;

typedef struct {
    enum { SCHEME_ANY, SCHEME_DARK, SCHEME_LIGHT } scheme;
    uint32_t look;    // Of LOOK_*: contrast, motion, shapes and scroll bars.
    float accent[4];  // Linear color. Its alpha is 0 where the desktop has none.
    float text_scale; // How much larger everything is for a person who wants large text.
    uint32_t double_click_ms;
    TitleAction twice, middle, right;
    enum { MIDDLE_PASTES, MIDDLE_DOES_NOTHING } middle_in_text;
    char buttons[96]; // As GNOME writes them. See frame_set_buttons().
    char cursors[64]; // The name of the theme, or empty.
    uint32_t cursor_size; // Or 0.
} Settings;

const Settings *settings(void);
// Asks for them, once. Frames don't wait for that, except for the first one a moment in settings_meet().
void settings_ask(void);
void settings_meet(void);
