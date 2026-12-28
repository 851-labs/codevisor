use gpui::{FontWeight, Pixels, StyleRefinement, prelude::*, px};

pub const SYSTEM_MEDIUM: FontWeight = if cfg!(target_os = "macos") {
    FontWeight(530.)
} else {
    FontWeight::MEDIUM
};

pub fn heading_size(level: u8) -> Pixels {
    px(match level {
        1 => 22.,
        2 => 17.,
        3 => 15.,
        4 => 13.,
        _ => 11.,
    })
}

pub fn heading(level: u8) -> StyleRefinement {
    let weight = match level {
        1 | 2 | 4 => FontWeight::BOLD,
        _ => FontWeight::SEMIBOLD,
    };
    StyleRefinement::default()
        .text_size(heading_size(level))
        .font_weight(weight)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_uses_title_headline_and_subheadline_faces() {
        for (level, size, weight) in [
            (1, 22., FontWeight::BOLD),
            (2, 17., FontWeight::BOLD),
            (3, 15., FontWeight::SEMIBOLD),
            (4, 13., FontWeight::BOLD),
            (5, 11., FontWeight::SEMIBOLD),
            (6, 11., FontWeight::SEMIBOLD),
        ] {
            let style = heading(level);
            assert_eq!(style.text.font_size.unwrap().to_pixels(px(13.)), px(size));
            assert_eq!(style.text.font_weight, Some(weight));
        }
    }
}
