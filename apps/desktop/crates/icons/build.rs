use serde_json::Value;
use std::{
    collections::BTreeMap,
    env, fs, io,
    path::{Path, PathBuf},
};

const UI: &str = "../../../../packages/swift/CodevisorUI";

fn main() -> io::Result<()> {
    let ui = Path::new(UI);
    let files = ui.join("Sources/CodevisorUI/Resources/FileIcons.xcassets");
    let symbols = ui.join("Symbols");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut bytes = Vec::new();
    let mut entries = BTreeMap::new();
    for root in [&files, &symbols] {
        println!("cargo:rerun-if-changed={}", root.display());
        let mut paths = fs::read_dir(root)?
            .map(|d| d.map(|d| d.path()))
            .collect::<io::Result<Vec<_>>>()?;
        paths.sort_unstable();
        for path in paths {
            let name = path.file_stem().unwrap().to_string_lossy();
            if path.extension().is_some_and(|s| s == "svg")
                && (name.starts_with("harness-") || name.starts_with("sandbox-vendor-"))
            {
                entries.insert(name.into_owned(), append(&path, &mut bytes, true)?);
            } else if path.extension().is_some_and(|s| s == "imageset")
                && let Some(key) = name.strip_prefix("file_type_")
            {
                let config: Value = serde_json::from_slice(&fs::read(path.join("Contents.json"))?)?;
                let template = config["properties"]["template-rendering-intent"] == "template";
                for file in config["images"].as_array().expect("File icon variants") {
                    let variant = if file["appearances"][0]["value"] == "dark" {
                        "dark"
                    } else {
                        "file"
                    };
                    let source = path.join(file["filename"].as_str().expect("Icon filename"));
                    entries.insert(
                        format!("{variant}-{key}"),
                        append(&source, &mut bytes, template)?,
                    );
                }
            }
        }
    }
    fs::write(output.join("assets.bin"), bytes)?;
    fs::write(output.join("icons.json"), serde_json::to_vec(&entries)?)
}

fn append(path: &Path, bytes: &mut Vec<u8>, template: bool) -> io::Result<(usize, usize, bool)> {
    let start = bytes.len();
    bytes.extend(fs::read(path)?);
    Ok((start, bytes.len(), template))
}
