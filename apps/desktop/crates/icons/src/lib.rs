use gpui::{AnyElement, App, Image, ImageFormat, ObjectFit, img, prelude::*, px};
use gpui_component::{ActiveTheme, Icon};
use gpui_kit_assets::IconName;
use serde::Deserialize;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, OnceLock},
};

const DATA: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/assets.bin"));
const NEW_BOT: &str = "mascot.badge.plus";
const ASSOCIATIONS: &str = include_str!(
    "../../../../../packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/FileIcons/associations.json"
);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Associations {
    file_names: HashMap<String, String>,
    file_extensions: HashMap<String, String>,
}

struct Asset {
    svg: &'static [u8],
    template: bool,
    image: OnceLock<Arc<Image>>,
}

static ASSETS: LazyLock<HashMap<String, Asset>> = LazyLock::new(|| {
    let packed: HashMap<String, (usize, usize, bool)> =
        serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/icons.json"))).unwrap();
    packed
        .into_iter()
        .map(|(id, (start, end, template))| {
            (
                id,
                Asset {
                    svg: &DATA[start..end],
                    template,
                    image: OnceLock::new(),
                },
            )
        })
        .collect()
});

static TYPES: LazyLock<Associations> =
    LazyLock::new(|| serde_json::from_str(ASSOCIATIONS).unwrap());

fn file_type(path: &str) -> Option<&'static str> {
    let name = path.rsplit(['/', '\\']).next()?.to_lowercase();
    TYPES
        .file_names
        .get(&name)
        .or_else(|| {
            name.match_indices('.')
                .find_map(|(offset, _)| TYPES.file_extensions.get(&name[offset + 1..]))
        })
        .map(String::as_str)
}

fn asset(path: &str, dark: bool) -> Option<&'static Asset> {
    let kind = file_type(path)?;
    if dark && let Some(asset) = ASSETS.get(&format!("dark-{kind}")) {
        return Some(asset);
    }
    ASSETS.get(&format!("file-{kind}"))
}

enum FileArt {
    Model,
    Catalog(&'static Asset),
    Document,
}

fn file_art(path: &str, dark: bool) -> FileArt {
    if let Some((_, extension)) = path.rsplit_once('.')
        && desktop_core::is_model_extension(extension)
    {
        return FileArt::Model;
    }
    asset(path, dark).map_or(FileArt::Document, FileArt::Catalog)
}

pub fn file(path: &str, size: f32, cx: &App) -> AnyElement {
    let system = |name, fallback: IconName| {
        let side = size.round() as u8;
        desktop_ui::system_icon(name, fallback, side)
            .points(side.saturating_sub(1).max(1))
            .natural_size()
            .into_any_element()
    };
    let asset = match file_art(path, cx.theme().is_dark()) {
        FileArt::Model => return system("cube", IconName::Box),
        FileArt::Document => return system("text.document", IconName::FileText),
        FileArt::Catalog(asset) => asset,
    };
    if asset.template {
        return Icon::default()
            .data(asset.svg)
            .size(px(size))
            .into_any_element();
    }
    let image = asset
        .image
        .get_or_init(|| Arc::new(Image::from_bytes(ImageFormat::Svg, asset.svg.to_vec())));
    img(image.clone())
        .size(px(size))
        .object_fit(ObjectFit::Contain)
        .into_any_element()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Symbol {
    Named(IconName),
    System(&'static str, IconName),
    Template(&'static [u8]),
}

impl Symbol {
    fn lookup(family: &str, id: &str, fallback: IconName) -> Self {
        ASSETS
            .get(&format!("{family}-{id}"))
            .map_or(Self::Named(fallback), |art| Self::Template(art.svg))
    }

    pub fn icon(self, size: f32) -> Icon {
        match self {
            Self::Named(name) | Self::System(_, name) => Icon::new(name),
            Self::Template(svg) => Icon::default().data(svg),
        }
        .size(px(size))
    }

    pub fn view(self, side: u8, color: gpui::Hsla) -> AnyElement {
        match self {
            Self::System(name, fallback) => desktop_ui::system_icon(name, fallback, side)
                .points(side.saturating_sub(2))
                .color(color)
                .into_any_element(),
            other => other.icon(side.into()).text_color(color).into_any_element(),
        }
    }
}

pub fn machine(name: Option<&str>) -> Symbol {
    use IconName as I;
    const MACHINES: &[(&str, I)] = &[
        ("laptopcomputer", I::Laptop),
        ("pc", I::Computer),
        ("macpro.gen3", I::Computer),
        ("macmini", I::HardDrive),
        ("macstudio", I::HardDrive),
        ("server.rack", I::Server),
        ("externaldrive.connected.to.line.below", I::Network),
        ("cpu", I::Cpu),
        ("cloud", I::Cloud),
        ("cloud.fill", I::Cloud),
        ("globe", I::Globe),
        ("terminal", I::SquareTerminal),
        ("house", I::House),
        ("building.2", I::Building2),
        ("flask", I::FlaskConical),
    ];
    let (system, fallback) = MACHINES
        .iter()
        .copied()
        .find(|(candidate, _)| Some(*candidate) == name)
        .unwrap_or(("desktopcomputer", I::Monitor));
    Symbol::System(system, fallback)
}

pub fn harness(id: &str, size: f32) -> Icon {
    Symbol::lookup("harness", id, IconName::Sparkles).icon(size)
}

pub fn new_bot(size: f32) -> Icon {
    Symbol::Template(ASSETS[NEW_BOT].svg).icon(size)
}

fn chat_symbol(id: &str) -> Symbol {
    match Symbol::lookup("harness", id, IconName::MessageSquare) {
        Symbol::Named(fallback) => Symbol::System("bubble.and.pencil", fallback),
        art => art,
    }
}

pub fn chat(id: &str) -> AnyElement {
    match chat_symbol(id) {
        Symbol::System(name, fallback) => desktop_ui::system_icon(name, fallback, 18)
            .points(13)
            .natural_size()
            .into_any_element(),
        art => art.icon(15.).into_any_element(),
    }
}

pub fn sandbox_vendor(id: &str) -> Symbol {
    let name = match id {
        "tart-orchard" => "tart",
        other => other,
    };
    Symbol::lookup("sandbox-vendor", name, IconName::Package)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_bot_preserves_fractional_icon_sizes() {
        let mut icon = new_bot(15.5);
        let size = &icon.style().size;
        assert_eq!(size.width, Some(px(15.5).into()));
        assert_eq!(size.height, Some(px(15.5).into()));
    }

    #[test]
    fn new_bot_keeps_the_regular_outline_and_transparent_badge_cutouts() {
        use gpui::{DevicePixels, Size, SvgRenderer, SvgSize};

        let art = &ASSETS[NEW_BOT];
        assert!(art.template);

        let renderer = SvgRenderer::new(Arc::new(()));
        let svg = renderer.parse_svg(art.svg).unwrap();
        let side = DevicePixels(90);
        let size = Size::new(side, side);
        let image = renderer.render_parsed(&svg, SvgSize::Size(size)).unwrap();
        assert_eq!(image.size(0), size);

        let pixels = image.as_bytes(0).unwrap().as_chunks::<4>().0;
        let alpha = |x: usize, y: usize| pixels[y * side.0 as usize + x][3];
        assert_eq!(alpha(8, 55), 255, "outline");
        assert_eq!(alpha(15, 55), 0, "hollow body");
        assert_eq!(alpha(34, 39), 255, "eye");
        assert_eq!(alpha(60, 43), 0, "gap across the outline");
        assert_eq!(alpha(88, 21), 0, "gap outside the mascot");
        assert_eq!(alpha(74, 13), 255, "badge disc");
        assert_eq!(alpha(66, 13), 0, "vertical arm");
        assert_eq!(alpha(74, 21), 0, "horizontal arm");
        assert_eq!(alpha(66, 21), 0, "plus center");
    }

    #[test]
    fn chat_tabs_fall_back_to_a_conversation_glyph_for_unknown_harnesses() {
        assert!(matches!(chat_symbol("codex"), Symbol::Template(_)));
        for id in ["", "future-harness"] {
            assert_eq!(
                chat_symbol(id),
                Symbol::System("bubble.and.pencil", IconName::MessageSquare)
            );
        }
    }

    #[test]
    fn machines_retain_their_distinct_system_symbols_with_portable_fallbacks() {
        for name in ["macmini", "macstudio"] {
            assert_eq!(
                machine(Some(name)),
                Symbol::System(name, IconName::HardDrive)
            );
        }
        assert_eq!(machine(Some("unexpected")), machine(None));
        assert_eq!(
            machine(None),
            Symbol::System("desktopcomputer", IconName::Monitor)
        );
    }

    #[test]
    fn model_icons_override_associations_across_appearances() {
        for dark in [false, true] {
            for path in [
                "Mesh.OBJ",
                "solid.stl",
                "Scene.gltf",
                "assembly.3MF",
                "cube.ply",
                "A.usd",
                "B.usda",
                "C.usdc",
                "D.usdz",
                "design.fbx",
                r"C:\Saved\v2.glb",
            ] {
                assert!(matches!(file_art(path, dark), FileArt::Model), "{path}");
            }
            assert!(matches!(
                file_art("scene.obj.rs", dark),
                FileArt::Catalog(_)
            ));
            assert!(matches!(
                file_art("/dir.stl/notes.txt", dark),
                FileArt::Document
            ));
            assert!(matches!(file_art("model", dark), FileArt::Document));
        }
    }

    #[test]
    fn filenames_win_then_longest_extension_regardless_of_case_or_platform() {
        for (path, expected) in [
            ("/src/package.json", Some("npm")),
            (r"C:\work\index.D.TS", Some("typescriptdef")),
            ("/readme.MD", Some("markdown")),
            ("build/out.rs", Some("rust")),
            ("notes.txt", None),
            ("lib.rs/", None),
            ("workspace/file.unknown-extension", None),
        ] {
            assert_eq!(file_type(path), expected, "{path}");
        }
    }

    #[test]
    fn light_dark_and_template_art_follow_the_swift_catalog() {
        let light = asset("code.rs", false).unwrap();
        let dark = asset("code.rs", true).unwrap();
        assert_ne!(light.svg, dark.svg);
        assert!(!dark.template);
        assert!(asset("index.md", false).unwrap().template);
        assert_eq!(
            asset("index.md", true).unwrap().svg,
            asset("index.md", false).unwrap().svg
        );
        assert!(ASSETS.contains_key("harness-muse-code"));
    }

    #[test]
    fn sandbox_vendors_share_the_swift_template_artwork() {
        for provider in [
            "daytona", "e2b", "instabox", "modal", "runpod", "tart", "vercel",
        ] {
            let key = format!("sandbox-vendor-{provider}");
            let Some(art) = ASSETS.get(&key) else {
                panic!("Missing symbol for {provider}");
            };
            assert!(art.template);
            assert!(
                art.svg.windows(4).any(|token| token == b"<svg"),
                "{provider}"
            );
        }
    }

    #[test]
    fn orchard_shares_the_tart_mark_and_unknown_vendors_use_the_package_symbol() {
        assert_eq!(sandbox_vendor("tart-orchard"), sandbox_vendor("tart"));
        assert_ne!(sandbox_vendor("runpod"), sandbox_vendor("tart"));
        for provider in ["", "other", "apple-container", "../harness-muse-code"] {
            assert_eq!(sandbox_vendor(provider), Symbol::Named(IconName::Package));
        }
    }

    #[test]
    fn every_file_association_in_the_shared_catalog_has_embedded_artwork() {
        for name in TYPES
            .file_extensions
            .values()
            .chain(TYPES.file_names.values())
        {
            let asset = &ASSETS[&format!("file-{name}")];
            assert!(asset.svg.windows(4).any(|token| token == b"<svg"), "{name}");
        }
    }
}
