use crate::{paths, preview};
use desktop_core::segment;
use percent_encoding::percent_decode_str;
pub const ORIGIN: &str = "https://attachments.codevisor.invalid/";

#[derive(Clone, Debug)]
pub struct Attachment {
    pub name: String,
    pub url: String,
}

fn leaf(value: &str) -> bool {
    paths::valid_leaf(value) && !value.chars().any(char::is_control)
}

fn basename(name: &str) -> Option<&str> {
    name.rsplit(['/', '\\']).next().filter(|s| leaf(s))
}

pub fn attachment_target(id: &str, name: &str, mime: &str) -> Option<String> {
    if !leaf(id) || id.contains('#') {
        return None;
    }
    let name = preview::typed_name(basename(name)?, mime);
    Some(format!("{ORIGIN}{}?name={}", segment(id), segment(&name)))
}

impl Attachment {
    pub fn parse(target: &str) -> Option<Self> {
        let (id, query) = target.strip_prefix(ORIGIN)?.split_once('?')?;
        let id = percent_decode_str(id).decode_utf8().ok()?;
        if !leaf(&id) || id.contains('#') {
            return None;
        }
        let query = query.split('#').next()?;
        let name = query
            .split('&')
            .find_map(|pair| pair.strip_prefix("name="))?;
        let name = percent_decode_str(name).decode_utf8().ok()?;
        Some(Self {
            name: basename(&name)?.to_owned(),
            url: format!("/v1/files/{}", segment(&id)),
        })
    }
}
