use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader};
use std::io::Cursor;

pub(super) fn block(name: &str) -> bool {
    matches!(
        name,
        "address"
            | "article"
            | "aside"
            | "blockquote"
            | "br"
            | "caption"
            | "dd"
            | "details"
            | "div"
            | "dl"
            | "dt"
            | "figcaption"
            | "figure"
            | "footer"
            | "header"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "hr"
            | "li"
            | "main"
            | "nav"
            | "ol"
            | "p"
            | "pre"
            | "section"
            | "summary"
            | "table"
            | "tr"
            | "ul"
    )
}

pub(super) fn allowed(name: &str) -> bool {
    block(name)
        || matches!(
            name,
            "html"
                | "head"
                | "body"
                | "a"
                | "abbr"
                | "b"
                | "bdi"
                | "bdo"
                | "button"
                | "cite"
                | "code"
                | "col"
                | "colgroup"
                | "data"
                | "del"
                | "dfn"
                | "em"
                | "fieldset"
                | "hgroup"
                | "i"
                | "img"
                | "input"
                | "ins"
                | "kbd"
                | "label"
                | "legend"
                | "mark"
                | "menu"
                | "meter"
                | "option"
                | "picture"
                | "progress"
                | "q"
                | "rp"
                | "rt"
                | "ruby"
                | "s"
                | "samp"
                | "select"
                | "small"
                | "span"
                | "strong"
                | "sub"
                | "sup"
                | "tbody"
                | "td"
                | "tfoot"
                | "th"
                | "thead"
                | "time"
                | "u"
                | "var"
                | "wbr"
        )
}

pub(super) fn attribute(tag: &str, key: &str, value: &str, pixels: &mut u64) -> bool {
    match (tag, key) {
        (
            _,
            "class" | "id" | "dir" | "lang" | "style" | "title" | "hidden" | "role" | "aria-label"
            | "aria-hidden" | "aria-current" | "aria-expanded",
        ) => true,
        ("img", "src") => raster(value, pixels),
        ("img", "alt") | ("details", "open") | ("time", "datetime") | ("a", "name") => true,
        ("img" | "table" | "td" | "th" | "col", "width" | "height") => true,
        ("td" | "th", "colspan" | "rowspan" | "scope") => true,
        ("input", "type") => matches!(value, "checkbox" | "radio" | "range" | "text" | "button"),
        ("input", "placeholder" | "checked") | ("option", "selected") => true,
        ("meter" | "progress" | "input", "value" | "max" | "min") => true,
        ("ol", "start" | "reversed" | "type") | ("li", "value") => true,
        _ => false,
    }
}

fn raster(value: &str, pixels: &mut u64) -> bool {
    let Some((kind, data)) = value.split_once(',') else {
        return false;
    };
    let format = match kind {
        "data:image/png;base64" => ImageFormat::Png,
        "data:image/jpeg;base64" => ImageFormat::Jpeg,
        "data:image/webp;base64" => ImageFormat::WebP,
        _ => return false,
    };
    let Ok(bytes) = STANDARD.decode(data) else {
        return false;
    };
    let Ok((w, h)) = ImageReader::with_format(Cursor::new(bytes), format).into_dimensions() else {
        return false;
    };
    let total = pixels.saturating_add(u64::from(w) * u64::from(h));
    if w == 0 || h == 0 || total > 16_000_000 {
        return false;
    }
    *pixels = total;
    true
}
