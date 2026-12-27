use super::{Kind, Line, Row, TranscriptPane};
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, px};

impl TranscriptPane {
    pub fn prepare_frame(
        &mut self,
        worked: Option<&str>,
        tools: bool,
        above_bottom: u16,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview(),
            "Expected a worktree preview."
        );
        if !self.has_snapshot() {
            return Ok(false);
        }
        if let Some(item) = worked {
            let header = activity(&self.rows, item)?;
            if matches!(
                header.kind,
                Kind::Header {
                    expanded: false,
                    ..
                }
            ) {
                let id = header.id.clone();
                self.toggle(&id, cx);
                return Ok(false);
            }
            if let Some(request) = header.worked_request() {
                ensure!(
                    !self.errors.contains_key(&request),
                    "Activity could not be loaded."
                );
                self.load(request, cx);
                return Ok(false);
            }
            if tools {
                let mut groups = self
                    .rows
                    .iter()
                    .filter_map(Line::message)
                    .filter(|row| {
                        row.turn.item.id.eq_ignore_ascii_case(item)
                            && matches!(row.kind, Kind::Group { .. })
                    })
                    .peekable();
                ensure!(
                    groups.peek().is_some(),
                    "This activity has no grouped tools."
                );
                if let Some(row) = groups.find(|row| {
                    matches!(
                        row.kind,
                        Kind::Group {
                            expanded: false,
                            ..
                        }
                    )
                }) {
                    let id = row.id.clone();
                    self.toggle(&id, cx);
                    return Ok(false);
                }
            }
        }
        if self.list.viewport_bounds().size.height == px(0.) {
            return Ok(false);
        }
        if above_bottom == 0 {
            if !self.list.is_following_tail() && !self.rows.is_empty() {
                self.follow_latest(cx);
                return Ok(false);
            }
        } else {
            let max = self.list.max_offset_for_scrollbar().y;
            let current = self.list.scroll_px_offset_for_scrollbar().y;
            let delta = adjustment(max.into(), current.into(), above_bottom);
            if delta.abs() > 0.5 {
                self.list.scroll_by(px(delta));
                cx.notify();
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn adjustment(max: f32, offset: f32, distance: u16) -> f32 {
    (max - f32::from(distance)).max(0.) + offset
}

fn activity<'a>(rows: &'a [Line], item: &str) -> Result<&'a Row> {
    let mut matches = rows.iter().filter_map(Line::message).filter(|row| {
        row.turn.item.id.eq_ignore_ascii_case(item) && matches!(row.kind, Kind::Header { .. })
    });
    let header = matches
        .next()
        .context("No matching activity in this chat.")?;
    ensure!(matches.next().is_none(), "Ambiguous activity in this chat.");
    ensure!(
        matches!(
            header.kind,
            Kind::Header {
                expandable: true,
                ..
            }
        ),
        "This activity is not expandable."
    );
    Ok(header)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_distance_is_relative_to_the_latest_measured_bottom() {
        assert_eq!(adjustment(400., -400., 140), -140.);
        assert_eq!(adjustment(400., -260., 140), 0.);
        assert_eq!(adjustment(500., -260., 140), 100.);
        assert_eq!(adjustment(60., -60., 140), -60.);
        assert_eq!(adjustment(0., 0., 140), 0.);
    }
}
