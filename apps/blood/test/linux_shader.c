#define _GNU_SOURCE
#include <webgpu/webgpu.h>
#include <assert.h>
#include <stdbool.h>
#include <string.h>

enum Failure { None, Missing, Bad, Late };
struct WGPUDeviceImpl {
    const WGPUShaderModuleDescriptor *input;
    enum Failure first, second;
    unsigned checks, shaders, released;
    bool checking;
    WGPUPopErrorScopeCallbackInfo late;
};

#ifdef TEST_WGPU

WGPUShaderModule wgpuDeviceCreateShaderModule(WGPUDevice device, const WGPUShaderModuleDescriptor *desc) {
    assert(device->shaders < 2);
    if (!device->shaders++) {
        assert(desc == device->input);
    } else {
        assert(desc != device->input && desc->nextInChain != device->input->nextInChain);
        assert(desc->label.data == device->input->label.data);
        const WGPUShaderSourceWGSL *src = (const WGPUShaderSourceWGSL *)desc->nextInChain;
        assert(src->chain.sType == WGPUSType_ShaderSourceWGSL && !src->chain.next);
        const char *body = src->code.data;
        assert(strlen(body) == src->code.length);
        assert(!strstr(body, "unpack2x16float"));
        assert(strstr(body, "fn bloodHalf(bits: u32)"));
        assert(strstr(body, "fn bloodUnpackHalf(bits: u32)"));
        unsigned calls = 0;
        while ((body = strstr(body, "bloodUnpackHalf(v.x)"))) {
            calls++;
            body++;
        }
        assert(calls == 5);
    }
    return (WGPUShaderModule)device;
}

void wgpuShaderModuleRelease(WGPUShaderModule module) {
    ((WGPUDevice)module)->released++;
}

void wgpuDevicePushErrorScope(WGPUDevice device, WGPUErrorFilter filter) {
    assert(filter == WGPUErrorFilter_Validation && !device->checking);
    device->checking = true;
}

WGPUFuture wgpuDevicePopErrorScope(WGPUDevice device, WGPUPopErrorScopeCallbackInfo pop) {
    assert(device->checking && pop.mode == WGPUCallbackMode_AllowSpontaneous);
    device->checking = false;
    enum Failure failure = device->checks++ ? device->second : device->first;
    if (failure == Late) {
        device->late = pop;
        return (WGPUFuture){0};
    }
    const char msg[] = "Rejected SHADER_FLOAT16_IN_FLOAT32";
    WGPUStringView reason = { .data = msg, .length = failure == Missing ? sizeof msg - 1 : 8 };
    pop.callback(WGPUPopErrorScopeStatus_Success, failure == None ? WGPUErrorType_NoError : WGPUErrorType_Validation,
                 reason, pop.userdata1, pop.userdata2);
    return (WGPUFuture){0};
}

#else

int main(void) {
    const char source[] =
        "fn f16x4(v: vec2<u32>) -> vec4<f32> {\n"
        "unpack2x16float(v.x) unpack2x16float(v.x) unpack2x16float(v.x)\n"
        "unpack2x16float(v.x) unpack2x16float(v.x)";
    WGPUShaderSourceWGSL src = WGPU_SHADER_SOURCE_WGSL_INIT;
    src.code = (WGPUStringView){ .data = source, .length = sizeof source - 1 };
    WGPUShaderModuleDescriptor desc = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    desc.label = (WGPUStringView){ .data = "Blood", .length = 5 };
    desc.nextInChain = &src.chain;

    struct WGPUDeviceImpl gpu = { .input = &desc };
    assert(wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(gpu.checks == 1 && gpu.shaders == 1 && !gpu.released);

    gpu = (struct WGPUDeviceImpl){ .input = &desc, .first = Missing };
    assert(wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(gpu.checks == 2 && gpu.shaders == 2 && gpu.released == 1);
    assert(src.code.data == source && src.code.length == sizeof source - 1);

    gpu = (struct WGPUDeviceImpl){ .input = &desc, .first = Missing, .second = Missing };
    assert(!wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(gpu.checks == 2 && gpu.shaders == 2 && gpu.released == 2);

    gpu = (struct WGPUDeviceImpl){ .input = &desc, .first = Bad };
    assert(!wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(gpu.checks == 1 && gpu.shaders == 1 && gpu.released == 1);

    gpu = (struct WGPUDeviceImpl){ .input = &desc, .first = Late };
    assert(!wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(gpu.shaders == 1 && gpu.released == 1);
    gpu.late.callback(WGPUPopErrorScopeStatus_Success, WGPUErrorType_NoError, (WGPUStringView){0},
                      gpu.late.userdata1, gpu.late.userdata2);

    src.code.length -= 20;
    gpu = (struct WGPUDeviceImpl){ .input = &desc, .first = Missing };
    assert(!wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(gpu.checks == 1 && gpu.shaders == 1 && gpu.released == 1);

    src.code.length = 5;
    gpu = (struct WGPUDeviceImpl){ .input = &desc, .first = Missing };
    assert(wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(!gpu.checks && gpu.shaders == 1 && !gpu.released);

    desc.nextInChain = NULL;
    gpu = (struct WGPUDeviceImpl){ .input = &desc };
    assert(wgpuDeviceCreateShaderModule(&gpu, &desc));
    assert(!gpu.checks && gpu.shaders == 1);
    return 0;
}

#endif
