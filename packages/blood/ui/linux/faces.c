// Inter and JetBrains Mono, both with every weight in one file. ../../THIRD_PARTY_NOTICES.md has their license.
#include "faces.h"

#pragma clang diagnostic ignored "-Wc23-extensions"
static const uint8_t sans[] = {
#embed "fonts/InterVariable.ttf"
};
static const uint8_t italic[] = {
#embed "fonts/InterVariable-Italic.ttf"
};
static const uint8_t mono[] = {
#embed "fonts/JetBrainsMono.ttf"
};

const uint8_t *ui_own_face(UiOwnFace face, size_t *len) {
    switch (face) {
    case UI_OWN_NONE: break;
    case UI_OWN_SANS: *len = sizeof sans; return sans;
    case UI_OWN_ITALIC: *len = sizeof italic; return italic;
    case UI_OWN_MONO: *len = sizeof mono; return mono;
    }
    return NULL;
}
