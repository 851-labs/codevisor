            // This runs only in the build tool with its own output directory.
            let bytes: &[u8] = unsafe {
                core::slice::from_raw_parts(shader_data.GetBufferPointer().cast(), shader_data.GetBufferSize())
            };
            use core::sync::atomic::{AtomicUsize, Ordering};
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let id = NEXT.fetch_add(1, Ordering::Relaxed);
            std::fs::write(std::format!("{id}.hlsl"), source).unwrap();
            std::fs::write(std::format!("{id}.dxbc"), bytes).unwrap();
            std::println!("({compile_flags}, {raw_ep:?}, {full_stage:?}, include_str!(\"{id}.hlsl\"), include_bytes!(\"{id}.dxbc\")),");
