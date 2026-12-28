use desktop_syntax::{BOLD, FOREGROUND, ITALIC, Span};
use gpui::{App, Context, FontStyle, FontWeight, HighlightStyle, Hsla, rgb};
use gpui_component::{
    ActiveTheme,
    input::{EditorState, TextDecoration, TextDecorationCollection},
};
use std::ops::Range;

const RGB: u32 = 0x00ff_ffff;

#[derive(Default)]
pub(super) struct Highlights {
    pub(super) spans: Option<Vec<Span>>,
    pub(super) captions: Vec<Range<usize>>,
}

pub(super) struct Layers {
    captions: TextDecorationCollection,
    tokens: TextDecorationCollection,
    defaults: TextDecorationCollection,
}

impl Layers {
    pub(super) fn new(editor: &mut EditorState, cx: &mut Context<EditorState>) -> Self {
        Self {
            captions: editor.create_decorations_collection(vec![], cx),
            tokens: editor.create_decorations_collection(vec![], cx),
            defaults: editor.create_decorations_collection(vec![], cx),
        }
    }

    pub(super) fn paint(
        &self,
        bytes: Option<usize>,
        highlights: &Highlights,
        keep_tracked: bool,
        cx: &mut App,
    ) {
        let foreground = if cfg!(target_os = "macos") {
            let rgb = rgb(if cx.theme().is_dark() {
                0xdddddf
            } else {
                0x262626
            });
            Hsla::from(rgb).alpha(cx.theme().foreground.a)
        } else {
            cx.theme().foreground
        };
        self.defaults.set(defaults(bytes, foreground), cx);
        if keep_tracked {
            return;
        }
        let theme = cx.theme();
        let link = theme.highlight_theme.style.syntax.style("link_text");
        let tokens = highlights.tokens(bytes, theme.is_dark(), foreground);
        self.captions.set(highlights.labels(link), cx);
        self.tokens.set(tokens, cx);
    }
}

pub(super) fn defaults(bytes: Option<usize>, foreground: Hsla) -> Vec<TextDecoration> {
    let Some(len) = bytes else {
        return vec![];
    };
    let style = HighlightStyle {
        color: Some(foreground.alpha(1.)),
        font_weight: Some(FontWeight::NORMAL),
        font_style: Some(FontStyle::Normal),
        ..Default::default()
    };
    vec![TextDecoration::new(0..len, style)]
}

impl Highlights {
    pub(super) fn tokens(
        &self,
        bytes: Option<usize>,
        dark: bool,
        foreground: Hsla,
    ) -> Vec<TextDecoration> {
        let Some(len) = bytes else {
            return vec![];
        };
        let fade = (!foreground.is_opaque()).then_some(1. - foreground.a);
        let mut marks = Vec::new();
        let mut cursor = 0;
        for span in self.spans.iter().flatten() {
            let paint = if dark { span.dark } else { span.light };
            if span.range.is_empty() || paint & (FOREGROUND | BOLD | ITALIC) == 0 {
                continue;
            }
            if fade.is_some() && cursor < span.range.start {
                marks.push(TextDecoration::new(
                    cursor..span.range.start,
                    style(0, fade),
                ));
            }
            push(&mut marks, span.range.clone(), style(paint, fade));
            cursor = span.range.end;
        }
        if fade.is_some() && cursor < len {
            marks.push(TextDecoration::new(cursor..len, style(0, fade)));
        }
        marks
    }

    pub(super) fn labels(&self, link: Option<HighlightStyle>) -> Vec<TextDecoration> {
        let Some(style) = link else {
            return Vec::new();
        };
        self.captions
            .iter()
            .map(|range| TextDecoration::new(range.clone(), style))
            .collect()
    }
}

fn style(paint: u32, fade: Option<f32>) -> HighlightStyle {
    let color = (paint & FOREGROUND != 0).then(|| rgb(paint & RGB).into());
    HighlightStyle {
        color,
        font_weight: (paint & BOLD != 0).then_some(FontWeight::BOLD),
        font_style: (paint & ITALIC != 0).then_some(FontStyle::Italic),
        fade_out: if color.is_some() { None } else { fade },
        ..Default::default()
    }
}

fn push(marks: &mut Vec<TextDecoration>, range: Range<usize>, style: HighlightStyle) {
    if let Some(last) = marks.last_mut()
        && last.range.end == range.start
        && last.style == style
    {
        last.range.end = range.end;
    } else {
        marks.push(TextDecoration::new(range, style));
    }
}
