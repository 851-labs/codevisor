use crate::{screen::Prompt, selection::Adjustment};

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Action {
    Sequence(std::sync::Arc<super::KeySet>),
    Series(std::sync::Arc<super::series::Series>),
    Table(super::Table),
    EndSequence,
    Ignore,
    Unbind,
    Send(String),
    Copy,
    Paste,
    PasteSelection,
    SelectAll,
    Adjust(Adjustment),
    ShowSelection,
    Clear,
    Reload,
    Scroll(ScrollBy),
    Jump(Prompt, u8),
    Font(FontSize),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum ScrollBy {
    Top,
    Bottom,
    PageUp,
    PageDown,
    Pages(f32),
    Lines(i32),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum FontSize {
    Change(f32),
    Set(f32),
    Reset,
}

impl Action {
    pub(super) fn parse(source: &str) -> Option<Self> {
        let (name, arg) = source
            .split_once(':')
            .map_or((source, None), |(name, arg)| (name, Some(arg)));
        Some(match (name, arg) {
            ("ignore", None) => Self::Ignore,
            ("activate_key_table" | "activate_key_table_once", Some(table))
                if super::Table::valid_name(table) =>
            {
                Self::Table(super::Table::Push {
                    name: table.into(),
                    once: name == "activate_key_table_once",
                })
            }
            ("deactivate_key_table", None) => Self::Table(super::Table::Pop),
            ("deactivate_all_key_tables", None) => Self::Table(super::Table::Clear),
            ("end_key_sequence", None) => Self::EndSequence,
            ("unbind", None) => Self::Unbind,
            ("text", Some(text)) => Self::Send(unescape(text)?),
            ("esc", Some(tail)) if !tail.is_empty() => Self::Send(format!("\x1b{tail}")),
            ("csi", Some(tail)) if !tail.is_empty() => Self::Send(format!("\x1b[{tail}")),
            ("copy_to_clipboard", None | Some("plain")) => Self::Copy,
            ("paste_from_clipboard", None) => Self::Paste,
            ("paste_from_selection", None) => Self::PasteSelection,
            ("select_all", None) => Self::SelectAll,
            ("adjust_selection", Some(direction)) => Self::Adjust(match direction {
                "left" => Adjustment::Left,
                "right" => Adjustment::Right,
                "up" => Adjustment::Up,
                "down" => Adjustment::Down,
                "page_up" => Adjustment::PageUp,
                "page_down" => Adjustment::PageDown,
                "home" => Adjustment::Home,
                "end" => Adjustment::End,
                _ => return None,
            }),
            ("scroll_to_selection", None) => Self::ShowSelection,
            ("clear_screen", None) => Self::Clear,
            ("reload_config", None) => Self::Reload,
            ("scroll_to_top", None) => Self::Scroll(ScrollBy::Top),
            ("scroll_to_bottom", None) => Self::Scroll(ScrollBy::Bottom),
            ("scroll_page_up", None) => Self::Scroll(ScrollBy::PageUp),
            ("scroll_page_down", None) => Self::Scroll(ScrollBy::PageDown),
            ("scroll_page_fractional", Some(amount)) => {
                let pages = amount.parse::<f32>().ok()?;
                if !pages.is_finite() || pages == 0.0 || pages.abs() > 1024.0 {
                    return None;
                }
                Self::Scroll(ScrollBy::Pages(pages))
            }
            ("scroll_page_lines", Some(amount)) => {
                let lines = amount.parse::<i32>().ok()?;
                if lines == 0 || lines.unsigned_abs() > 1_000_000 {
                    return None;
                }
                Self::Scroll(ScrollBy::Lines(lines))
            }
            ("jump_to_prompt", Some(amount)) => {
                let count = amount.parse::<i16>().ok()?;
                if count == 0 {
                    return None;
                }
                let prompt = if count > 0 {
                    Prompt::Next
                } else {
                    Prompt::Previous
                };
                Self::Jump(prompt, u8::try_from(count.unsigned_abs()).ok()?)
            }
            ("increase_font_size", Some(amount)) => Self::Font(FontSize::Change(points(amount)?)),
            ("decrease_font_size", Some(amount)) => Self::Font(FontSize::Change(-points(amount)?)),
            ("set_font_size", Some(amount)) => Self::Font(FontSize::Set(points(amount)?)),
            ("reset_font_size", None) => Self::Font(FontSize::Reset),
            _ => return None,
        })
    }

    pub(super) fn repeatable(&self) -> bool {
        match self {
            Self::Series(_) => self.actions().iter().all(Self::repeatable),
            Self::Scroll(_)
            | Self::Jump(..)
            | Self::Adjust(_)
            | Self::Font(FontSize::Change(_)) => true,
            Self::Send(text) => !text.contains(['\n', '\r']),
            _ => false,
        }
    }
}

fn points(value: &str) -> Option<f32> {
    let amount = value.parse::<f32>().ok()?;
    (amount > 0.0 && amount <= 255.0).then_some(amount)
}

fn unescape(input: &str) -> Option<String> {
    let mut result = Vec::with_capacity(input.len());
    let mut bytes = input.bytes();
    while let Some(byte) = bytes.next() {
        if byte != b'\\' {
            result.push(byte);
            continue;
        }
        let value = match bytes.next()? {
            b'n' => b'\n',
            b'r' => b'\r',
            b't' => b'\t',
            c @ (b'"' | b'\'' | b'\\') => c,
            b'x' => {
                let mut digit = || char::from(bytes.next()?).to_digit(16);
                (digit()? * 16 + digit()?) as u8
            }
            b'u' if bytes.next()? == b'{' => {
                let mut code = 0u32;
                let mut count = 0;
                loop {
                    let c = bytes.next()?;
                    if c == b'}' && count > 0 {
                        break;
                    }
                    count += 1;
                    if count > 6 {
                        return None;
                    }
                    code = code * 16 + char::from(c).to_digit(16)?;
                }
                let c = char::from_u32(code)?;
                result.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                continue;
            }
            _ => return None,
        };
        result.push(value);
    }
    String::from_utf8(result)
        .ok()
        .filter(|text| !text.is_empty())
}
