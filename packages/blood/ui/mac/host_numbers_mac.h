// Numbers that our calls and messages have in common with Blood, for the shell and for the programs in mac_tests.
#pragma once
#include <stdint.h>

// The numbers of `drop.blood`.
enum { UI_PARCEL_IMAGE = 0u, UI_PARCEL_TEXT = 1u, UI_PARCEL_FOLDER = 2u, UI_PARCEL_OTHER = 3u, UI_PARCEL_WORDS = 4u };
// The numbers of `drop.blood`.
enum { UI_PARCEL_LISTED = 0u, UI_PARCEL_READY = 1u, UI_PARCEL_TOO_LARGE = 2u, UI_PARCEL_UNREADABLE = 3u };
// The numbers of `drop.blood`.
// UI_PARCELS_ARRIVED is the low byte below the number of an arrival.
enum { UI_PARCELS_CLIPBOARD = 1u, UI_PARCELS_OVER = 2u, UI_PARCELS_LANDED = 3u, UI_PARCELS_ARRIVED = 4u };
// The numbers of `drop.blood`.
// UI_DROP_OWN is added when the drag began in the same window, and UI_DROP_COPY when it can only copy, as with Option.
enum { UI_DROP_OVER = 1u, UI_DROP_LEAVE = 2u, UI_DROP_LAND = 3u, UI_DROP_AWAIT = 4u, UI_DROP_ARRIVE = 5u, UI_DROP_OWN = 8u, UI_DROP_COPY = 16u };
// The numbers of `drop.blood`.
// The keys that are held, and what else is known of the drag. A drag of files out of this window began with UI_DROP_LENT.
enum { UI_DROP_LENT = 6u, UI_DROP_OPT = 32u, UI_DROP_CMD = 64u, UI_DROP_CTRL = 128u, UI_DROP_PROMISED = 256u, UI_DROP_LINKS = 512u };
// The numbers of `drop.blood`.
// How the app takes a drag. UI_TAKES_PATHS is added when it wants every path and reads no file.
enum { UI_TAKES_NOT = 0u, UI_TAKES_COPY = 1u, UI_TAKES_MOVE = 2u, UI_TAKES_LINK = 3u, UI_TAKES_PATHS = 16u };
// The files were dragged to the Trash in the Dock, which leaves it to their app to move them there.
#define UI_LENT_DELETE 4u

// The numbers of `menu_host.blood`.
enum { UI_ANSWER_POPUP = 1u, UI_ANSWER_BAR = 2u, UI_ANSWER_DIALOG = 3u, UI_ANSWER_LATER = 4u, UI_ANSWER_ITEM = 5u };
// Beside the number of an alert's button: its box is ticked.
#define UI_ALERT_TICKED 0x10000u
enum { UI_ASK_BAR = 1u, UI_ASK_ALERT = 2u, UI_ASK_FILES = 3u, UI_ASK_SHEET = 4u, UI_ASK_PHOTOS = 5u, UI_ASK_FILL = 6u, UI_ASK_BEEP = 16u };

// The numbers of `panels`.
typedef enum PanelKind { PANEL_SHARE = 1, PANEL_PREVIEW = 2 } PanelKind;
typedef enum PreviewOp { PREVIEW_SHOW = 1, PREVIEW_TURN = 2, PREVIEW_CLOSE = 3 } PreviewOp;
// The numbers of MacPanelHost.
enum { NEWS_ENDED = 0, NEWS_CHOSEN = 1, NEWS_TURNED = 2, NEWS_PRESSED = 3 };
