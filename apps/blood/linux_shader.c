#if defined(__linux__) && __has_include(<webgpu/webgpu.h>)

#define _GNU_SOURCE
#include <webgpu/webgpu.h>
#include <dlfcn.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char builtin[] = "unpack2x16float(";
static const char portable[] = "bloodUnpackHalf(";
_Static_assert(sizeof builtin == sizeof portable, "WGSL replacement length");

static const char decoder[] =
    "\nfn bloodHalf(bits: u32) -> f32 {\n"
    "    let signBit = (bits & 0x8000u) << 16u;\n"
    "    let magnitude = bits & 0x7fffu;\n"
    "    let fraction = magnitude & 1023u;\n"
    "    var value = (magnitude << 13u) + 0x38000000u;\n"
    "    if (magnitude < 0x400u) {\n"
    "        value = bitcast<u32>(f32(fraction) * 5.9604644775390625e-8);\n"
    "    } else if (magnitude >= 0x7c00u) {\n"
    "        value = 0x7f800000u | (fraction << 13u);\n"
    "    }\n"
    "    return bitcast<f32>(value | signBit);\n"
    "}\n"
    "fn bloodUnpackHalf(bits: u32) -> vec2<f32> {\n"
    "    return vec2<f32>(bloodHalf(bits), bloodHalf(bits >> 16u));\n"
    "}\n";

static WGPUShaderModule create_shader(WGPUDevice device, const WGPUShaderModuleDescriptor *desc) {
    WGPUProcDeviceCreateShaderModule next = (WGPUProcDeviceCreateShaderModule)dlsym(RTLD_NEXT, "wgpuDeviceCreateShaderModule");
    return next ? next(device, desc) : NULL;
}

enum Validation { Pending, Compiled, MissingHalf, Rejected };

struct Scope {
    atomic_int refs;
    atomic_int result;
};

static void release_scope(struct Scope *scope) {
    if (atomic_fetch_sub(&scope->refs, 1) == 1) free(scope);
}

static void validated(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message,
                      void *data, void *unused) {
    (void)unused;
    struct Scope *scope = data;
    enum Validation result = Rejected;
    if (status == WGPUPopErrorScopeStatus_Success) {
        if (type == WGPUErrorType_NoError) {
            result = Compiled;
        } else if (type == WGPUErrorType_Validation && message.data) {
            const char reason[] = "SHADER_FLOAT16_IN_FLOAT32";
            size_t length = message.length == WGPU_STRLEN ? strlen(message.data) : message.length;
            if (memmem(message.data, length, reason, sizeof reason - 1)) result = MissingHalf;
            else fprintf(stderr, "Blood shader error: %.*s\n", (int)(length < 4096 ? length : 4096), message.data);
        }
    }
    atomic_store(&scope->result, result);
    release_scope(scope);
}

static WGPUShaderModule compile_shader(WGPUDevice device, const WGPUShaderModuleDescriptor *desc,
                                       bool *retry) {
    struct Scope *scope = malloc(sizeof *scope);
    if (!scope) return NULL;
    atomic_init(&scope->refs, 2);
    atomic_init(&scope->result, Pending);
    WGPUPopErrorScopeCallbackInfo pop = WGPU_POP_ERROR_SCOPE_CALLBACK_INFO_INIT;
    pop.mode = WGPUCallbackMode_AllowSpontaneous;
    pop.callback = validated;
    pop.userdata1 = scope;
    wgpuDevicePushErrorScope(device, WGPUErrorFilter_Validation);
    WGPUShaderModule shader = create_shader(device, desc);
    wgpuDevicePopErrorScope(device, pop);
    enum Validation result = atomic_load(&scope->result);
    release_scope(scope);
    if (result == Compiled) return shader;
    if (shader) wgpuShaderModuleRelease(shader);
    if (retry) *retry = result == MissingHalf;
    return NULL;
}

WGPUShaderModule wgpuDeviceCreateShaderModule(WGPUDevice device, const WGPUShaderModuleDescriptor *desc) {
    if (!desc || !desc->nextInChain || desc->nextInChain->sType != WGPUSType_ShaderSourceWGSL) {
        return create_shader(device, desc);
    }
    const WGPUShaderSourceWGSL *src = (const WGPUShaderSourceWGSL *)desc->nextInChain;
    const char entry[] = "fn f16x4(v: vec2<u32>) -> vec4<f32>";
    size_t length = src->code.length;
    if (!src->code.data || length > 1024 * 1024 ||
        !memmem(src->code.data, length, entry, sizeof entry - 1)) {
        return create_shader(device, desc);
    }

    bool retry = false;
    WGPUShaderModule native = compile_shader(device, desc, &retry);
    if (!retry) return native;

    char *wgsl = malloc(length + sizeof decoder);
    if (!wgsl) return NULL;
    memcpy(wgsl, src->code.data, length);
    char *cursor = wgsl;
    unsigned count = 0;
    for (;;) {
        char *call = memmem(cursor, (wgsl + length) - cursor, builtin, sizeof builtin - 1);
        if (!call) break;
        memcpy(call, portable, sizeof portable - 1);
        cursor = call + sizeof portable - 1;
        count++;
    }
    if (count != 5) {
        free(wgsl);
        return NULL;
    }

    memcpy(wgsl + length, decoder, sizeof decoder);
    WGPUShaderSourceWGSL replacement = *src;
    replacement.code = (WGPUStringView){ .data = wgsl, .length = length + sizeof decoder - 1 };
    WGPUShaderModuleDescriptor copy = *desc;
    copy.nextInChain = &replacement.chain;
    WGPUShaderModule shader = compile_shader(device, &copy, NULL);
    free(wgsl);
    return shader;
}

#endif
