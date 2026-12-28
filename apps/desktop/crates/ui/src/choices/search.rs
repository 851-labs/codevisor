use icu_normalizer::{ComposingNormalizer, DecomposingNormalizer};

pub fn search_key(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }

    let letters = DecomposingNormalizer::new_nfd()
        .normalize_iter(text.chars())
        .enumerate()
        .filter_map(|(index, c)| (index == 0 || !accent(c)).then_some(c))
        .flat_map(char::to_lowercase);
    let mut key = String::with_capacity(text.len());
    for c in ComposingNormalizer::new_nfc().normalize_iter(letters) {
        match c {
            'ß' => key.push_str("ss"),
            'ς' => key.push('σ'),
            'ſ' => key.push('s'),
            'ﬀ' => key.push_str("ff"),
            'ﬁ' => key.push_str("fi"),
            'ﬂ' => key.push_str("fl"),
            'ﬃ' => key.push_str("ffi"),
            'ﬄ' => key.push_str("ffl"),
            'ﬅ' | 'ﬆ' => key.push_str("st"),
            _ => key.push(c),
        }
    }
    key
}

fn accent(c: char) -> bool {
    matches!(c,
        '\u{0300}'..='\u{036f}' | '\u{1ab0}'..='\u{1aff}' | '\u{1dc0}'..='\u{1dff}' |
        '\u{20d0}'..='\u{20ff}' | '\u{fe20}'..='\u{fe2f}'
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_keys_preserve_distinct_scripts_and_symbols() {
        assert_eq!(search_key("\u{301}\u{301}"), "\u{301}");
        assert_eq!(search_key("마을 フォルダ 🧑‍💻"), "마을 フォルダ 🧑‍💻");
        assert_eq!(search_key("गाँव / Øresund"), "गाँव / øresund");
        assert_eq!(
            search_key("Oﬃce CAFE\u{301} / Straße"),
            "office cafe / strasse"
        );
        assert_eq!(search_key("İSTANBUL Бот Ёж"), "istanbul бот еж");
    }
}
