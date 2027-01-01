// An EGL that gives a display, can't start it and calls that no error, as some drivers do. test.sh runs the renderer with it.
#include <stdint.h>

#define NO(name) uint32_t egl##name(void); uint32_t egl##name(void) { return 0; }
NO(ChooseConfig) NO(CopyBuffers) NO(CreateContext) NO(CreatePbufferSurface) NO(CreatePixmapSurface)
NO(CreateWindowSurface) NO(DestroyContext) NO(DestroySurface) NO(GetConfigAttrib) NO(GetConfigs)
NO(GetCurrentDisplay) NO(GetCurrentSurface) NO(GetDisplay) NO(GetProcAddress) NO(Initialize) NO(MakeCurrent)
NO(QueryContext) NO(QuerySurface) NO(SwapBuffers) NO(Terminate) NO(WaitGL) NO(WaitNative) NO(BindTexImage)
NO(ReleaseTexImage) NO(SurfaceAttrib) NO(SwapInterval) NO(BindAPI) NO(QueryAPI) NO(CreatePbufferFromClientBuffer)
NO(ReleaseThread) NO(WaitClient) NO(GetCurrentContext) NO(CreateSync) NO(DestroySync) NO(ClientWaitSync)
NO(GetSyncAttrib) NO(CreateImage) NO(DestroyImage) NO(CreatePlatformWindowSurface) NO(CreatePlatformPixmapSurface)
NO(WaitSync)

void *eglGetPlatformDisplay(void);
void *eglGetPlatformDisplay(void) { static int display; return &display; }
int32_t eglGetError(void);
int32_t eglGetError(void) { return 0x3000; } // EGL_SUCCESS
const char *eglQueryString(void);
const char *eglQueryString(void) { return "EGL_MESA_platform_surfaceless"; }
