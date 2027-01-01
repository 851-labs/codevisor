    // Use the bundled bytecode only for identical FXC input. A different
    // adapter, binding layout, compiler flag or shader can still use FXC.
    let stages: &[(u32, &str, &str, &str, &[u8])] = include!("shaders/list.rs");
    for &(flags, entry, stage, hlsl, bytes) in stages {
        if (compile_flags, raw_ep, full_stage, source) == (flags, entry, stage, hlsl) {
            return Ok(super::CompiledShader::Precompiled(bytes.to_vec()));
        }
    }
