use super::{Entry, Model, Tree, entry::ROW_STEP, scope};
use gpui::{Bounds, Context, DragMoveEvent, ExternalPaths, Pixels, Point, Task, Window, px};
use std::{sync::Arc, time::Duration};

pub(super) const GUTTER: Pixels = px(10.);
const DELAY: Duration = Duration::from_millis(700);

pub(super) struct Hover {
    entry: Arc<Entry>,
    _delay: Task<()>,
}

fn row(bounds: Bounds<Pixels>, offset: Pixels, point: Point<Pixels>) -> Option<usize> {
    if point.x < bounds.left() + GUTTER
        || point.x >= bounds.right() - GUTTER
        || point.y < bounds.top()
        || point.y >= bounds.bottom()
    {
        return None;
    }
    let top = point.y - bounds.top() - offset;
    (top >= px(0.)).then(|| (top / ROW_STEP).floor() as usize)
}

fn closed_folder(model: &Model, index: usize) -> Option<&Arc<Entry>> {
    let row = model.rows.get(index)?;
    let entry = &row.entry;
    if model.searching
        || !entry.is_directory
        || entry.is_symbolic_link
        || model.open.contains(&entry.path)
    {
        return None;
    }
    Some(entry)
}

fn can_expand(model: &Model, index: usize, original: &Arc<Entry>) -> bool {
    if !closed_folder(model, index).is_some_and(|current| Arc::ptr_eq(current, original))
        || scope::relative(&model.root, &original.path).is_none()
    {
        return false;
    }
    let mut depth = model.rows[index].depth;
    for ancestor in model.rows[..index].iter().rev() {
        if depth == 0 {
            break;
        }
        if ancestor.depth < depth {
            if ancestor.entry.is_symbolic_link {
                return false;
            }
            depth = ancestor.depth;
        }
    }
    depth == 0
}

impl Tree {
    fn row_under_pointer(&self, point: Point<Pixels>) -> Option<usize> {
        if self.busy || self.form.is_some() || self.picker.is_some() {
            return None;
        }
        let scroll = self.scroll.0.borrow();
        let handle = &scroll.base_handle;
        row(handle.bounds(), handle.offset().y, point)
    }

    pub(super) fn drag_files(
        &mut self,
        event: &DragMoveEvent<ExternalPaths>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(entry) = self
            .row_under_pointer(event.event.position)
            .and_then(|index| closed_folder(&self.model, index))
        else {
            self.hover = None;
            return;
        };
        if self
            .hover
            .as_ref()
            .is_some_and(|h| Arc::ptr_eq(&h.entry, entry))
        {
            return;
        }
        if event.drag(cx).paths().is_empty() || !self.interactive(window, cx) {
            self.hover = None;
            return;
        }
        let entry = entry.clone();
        let delay = cx.spawn_in(window, async move |weak, cx| {
            cx.background_executor().timer(DELAY).await;
            let _ = cx.update(|window, cx| {
                let _ = weak.update(cx, |this, cx| this.expand_hovered(window, cx));
            });
        });
        self.hover = Some(Hover {
            entry,
            _delay: delay,
        });
    }

    fn expand_hovered(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(hover) = self.hover.take() else {
            return;
        };
        if cx.has_active_drag()
            && self.focus.is_rendered(window)
            && self.interactive(window, cx)
            && self
                .row_under_pointer(window.mouse_position())
                .is_some_and(|index| can_expand(&self.model, index, &hover.entry))
        {
            self.toggle(hover.entry.path.clone(), cx);
        }
    }
}

#[cfg(test)]
mod tests;
