use std::path::{Path, PathBuf};
use std::{env, fs, io};

const HEADERS: [&str; 2] = ["DEP_CURL_INCLUDE", "DEP_OPENSSL_INCLUDE"];

fn main() -> io::Result<()> {
    println!("cargo::rerun-if-changed=build.rs");
    let include = PathBuf::from(env::var_os("OUT_DIR").expect("cargo sets OUT_DIR")).join("include");
    fs::create_dir_all(&include)?;
    for folder in HEADERS.iter().filter_map(env::var_os) {
        copy_folder(Path::new(&folder), &include)?;
    }
    Ok(())
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}
