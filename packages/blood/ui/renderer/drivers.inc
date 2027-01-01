// Which Vulkan drivers are opened. Included by renderer.c, on Linux.
//
// A desktop has the drivers of every vendor, and Vulkan opens all of them before it can say which GPUs there are. The one
// that draws without a GPU brings a whole compiler with it. So those whose hardware isn't in this computer are left out,
// which takes 60 MB and a tenth of a second less. When the others find nothing, all of them are asked.
//
// Vulkan can only be told by the environment. It is set before main, when no other thread can be reading it, and points
// to our own text, so what it says can change later without touching the environment again.
#include <dirent.h>
#include <dlfcn.h>

#define VENDOR_AMD 0x1002u
#define VENDOR_NVIDIA 0x10deu
#define VENDOR_VIRTIO 0x1af4u
#define VENDOR_INTEL 0x8086u

typedef struct { bool amd, nvidia, virtio, intel; } Displays;

// The names of the files that say where a driver is, which are the same on every distribution.
static char left_out[256] = "VK_LOADER_DRIVERS_DISABLE=";
#define LEFT_OUT (left_out + sizeof "VK_LOADER_DRIVERS_DISABLE=" - 1u)

static uint32_t number_in(const char *device, const char *name) {
    char path[320];
    snprintf(path, sizeof path, "/sys/bus/pci/devices/%s/%s", device, name);
    FILE *file = fopen(path, "r");
    if (!file) return 0;
    char text[16] = "";
    bool read = fgets(text, sizeof text, file) != NULL;
    fclose(file);
    return read ? (uint32_t)strtoul(text, NULL, 16) : 0;
}

static bool find_displays(Displays *out) {
    DIR *folder = opendir("/sys/bus/pci/devices");
    if (!folder) return false;
    for (const struct dirent *entry; (entry = readdir(folder));) {
        if (entry->d_name[0] == '.' || number_in(entry->d_name, "class") >> 16 != 0x03u) continue;
        switch (number_in(entry->d_name, "vendor")) {
        case VENDOR_AMD: out->amd = true; break;
        case VENDOR_NVIDIA: out->nvidia = true; break;
        case VENDOR_VIRTIO: out->virtio = true; break;
        case VENDOR_INTEL: out->intel = true; break;
        default: break;
        }
    }
    closedir(folder);
    return true;
}

static bool is_there(const char *path) {
    FILE *file = fopen(path, "r");
    if (file) fclose(file);
    return file;
}

static bool is_chosen_by_hand(void) {
    static const char *const names[] = { "VK_DRIVER_FILES", "VK_ICD_FILENAMES", "VK_ADD_DRIVER_FILES", "VK_LOADER_DRIVERS_SELECT", "VK_LOADER_DRIVERS_DISABLE" };
    for (size_t i = 0; i < sizeof names / sizeof *names; i++) if (getenv(names[i])) return true;
    return false;
}

static void leave_out(const char *files) {
    if (LEFT_OUT[0]) strcat(left_out, ",");
    strcat(left_out, files);
}

__attribute__((constructor)) static void choose_drivers(void) {
    Displays has = { 0 };
    if (is_chosen_by_hand() || !find_displays(&has)) return;
    const char *wish = getenv("UI_GPU");
    if (wish && strcmp(wish, "software") == 0) {
        has = (Displays){ 0 };
        leave_out("nvidia_*");
    } else if (has.amd || has.intel || has.nvidia) leave_out("lvp_*");
    if (!has.amd) leave_out("radeon_*,amd_*");
    if (!has.intel) leave_out("intel_*");
    if (!has.virtio) leave_out("virtio_*,gfxstream_*");
    // Mesa's driver for NVIDIA can't do anything while NVIDIA's own has the card.
    if (!has.nvidia || is_there("/proc/driver/nvidia/version")) leave_out("nouveau_*");
#ifdef __x86_64__
    leave_out("asahi_*");
#endif
    putenv(left_out);
}

static bool drivers_left_out(void) { return LEFT_OUT[0]; }
static void ask_every_driver(void) { LEFT_OUT[0] = 0; }

// Some drivers refuse a display without saying why, for example where the desktop has no GPU to share with them. wgpu takes
// that for impossible and ends the program, so EGL is asked first. What it opens here is the display that wgpu gets, too.
static bool opengl_opens(const UiSurface *window) {
    void *lib = dlopen("libEGL.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return false;
    void *(*display_of)(uint32_t platform, void *native, const intptr_t *attributes) = NULL;
    uint32_t (*initialize)(void *display, int32_t *major, int32_t *minor) = NULL;
    *(void **)&display_of = dlsym(lib, "eglGetPlatformDisplay");
    *(void **)&initialize = dlsym(lib, "eglInitialize");
    // Before EGL 1.5 wgpu asks in another way, and only without a window.
    if (!display_of || !initialize) return !window;
    const intptr_t end = 0x3038; // EGL_NONE
    void *display = NULL;
    if (window && window->kind == UI_WAYLAND) display = display_of(0x31d8u, window->wayland.display, &end); // EGL_PLATFORM_WAYLAND_KHR
    else if (window && window->kind == UI_X11) display = display_of(0x31d5u, window->x11.display, &end); // EGL_PLATFORM_X11_KHR
    else display = display_of(0x31ddu, NULL, &end); // EGL_PLATFORM_SURFACELESS_MESA
    return display && initialize(display, NULL, NULL);
}
