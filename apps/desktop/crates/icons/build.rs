use serde_json::Value;
use std::{
    collections::BTreeMap,
    env, fs, io,
    path::{Path, PathBuf},
};

const UI: &str = "../../../../packages/swift/CodevisorUI";
const NEW_BOT: &str = "mascot.badge.plus";

fn main() -> io::Result<()> {
    let ui = Path::new(UI);
    let resources = ui.join("Sources/CodevisorUI/Resources");
    let files = resources.join("FileIcons.xcassets");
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
                entries.insert(
                    name.into_owned(),
                    append(&fs::read(&path)?, &mut bytes, true),
                );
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
                        append(&fs::read(source)?, &mut bytes, template),
                    );
                }
            }
        }
    }

    let template = new_bot_template(&resources)?;
    entries.insert(
        NEW_BOT.to_owned(),
        append(template.as_bytes(), &mut bytes, true),
    );

    fs::write(output.join("assets.bin"), bytes)?;
    fs::write(output.join("icons.json"), serde_json::to_vec(&entries)?)
}

fn append(svg: &[u8], bytes: &mut Vec<u8>, template: bool) -> (usize, usize, bool) {
    let start = bytes.len();
    bytes.extend_from_slice(svg);
    (start, bytes.len(), template)
}

fn new_bot_template(resources: &Path) -> io::Result<String> {
    let source = resources.join(format!(
        "MascotSymbols.xcassets/{NEW_BOT}.symbolset/{NEW_BOT}.svg"
    ));
    println!("cargo:rerun-if-changed={}", source.display());
    let svg = fs::read_to_string(source)?;
    let regular = between(&svg, r#"<g id="Regular-S""#, "</g>")?;

    let layer = |name: &str| {
        let path = between(regular, &format!(r#"<path class="{name} "#), ">")?;
        between(path, r#" d=""#, "\"")
    };
    let body = layer("monochrome-0")?;
    let gap = layer("monochrome-1")?;
    let disc = layer("monochrome-2")?;
    let plus = layer("monochrome-3")?;

    Ok(format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="5.36 -85.57 90 90" fill="currentColor">
  <defs>
    <clipPath id="outside-badge">
      <path clip-rule="evenodd" d="M0 -100H100V10H0Z{gap}"/>
    </clipPath>
  </defs>
  <path clip-path="url(#outside-badge)" d="{body}"/>
  <path fill-rule="evenodd" d="{disc}{plus}"/>
</svg>"#
    ))
}

fn between<'a>(source: &'a str, start: &str, end: &str) -> io::Result<&'a str> {
    source
        .split_once(start)
        .and_then(|(_, rest)| rest.split_once(end))
        .map(|(value, _)| value)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("Missing {start}…{end} in {NEW_BOT}.svg"),
            )
        })
}
