// Pictures without a file. Included by pictures.inc.
enum { MOST_HELD_BYTES = 256 << 20 };
typedef struct Held {
    struct Held *next;
    uint64_t id;
    LONG users; // The list is one of them. Whoever decodes it is another.
    size_t size;
    uint8_t bytes[];
} Held;
static struct { SRWLOCK lock; Held *all; uint64_t last; size_t bytes; } held = {.lock = SRWLOCK_INIT};

static void leave_held(Held *h) { if (h && !InterlockedDecrement(&h->users)) free(h); }
static Held *use_held(uint64_t id) {
    AcquireSRWLockShared(&held.lock);
    Held *h = held.all;
    while (h && h->id != id) h = h->next;
    if (h) InterlockedIncrement(&h->users);
    ReleaseSRWLockShared(&held.lock);
    return h;
}
uint64_t picture_id(const char *source) { return strncmp(source, "held:", 5) ? 0 : strtoull(source + 5, NULL, 10); }
uint64_t picture_hold(const uint8_t *bytes, size_t size) {
    Held *h = size && size <= MOST_HELD_BYTES ? malloc(sizeof *h + size) : NULL;
    if (!h) return 0;
    *h = (Held){.users = 1, .size = size};
    memcpy(h->bytes, bytes, size);
    AcquireSRWLockExclusive(&held.lock);
    const bool has_room = held.bytes + size <= MOST_HELD_BYTES;
    if (has_room) {
        h->id = ++held.last;
        h->next = held.all;
        held.all = h;
        held.bytes += size;
    }
    const uint64_t id = h->id;
    ReleaseSRWLockExclusive(&held.lock);
    if (!has_room) free(h);
    return has_room ? id : 0;
}
bool picture_release(uint64_t id) {
    AcquireSRWLockExclusive(&held.lock);
    Held **at = &held.all;
    while (*at && (*at)->id != id) at = &(*at)->next;
    Held *gone = *at;
    if (gone) {
        *at = gone->next;
        held.bytes -= gone->size;
    }
    ReleaseSRWLockExclusive(&held.lock);
    leave_held(gone);
    return gone != NULL;
}
uint8_t *picture_held(uint64_t id, size_t *size) {
    Held *h = use_held(id);
    uint8_t *copy = h ? malloc(h->size) : NULL;
    if (copy) memcpy(copy, h->bytes, *size = h->size);
    leave_held(h);
    return copy;
}
