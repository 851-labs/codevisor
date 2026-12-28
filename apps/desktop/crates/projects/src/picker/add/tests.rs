use super::AddProject;
use crate::{
    catalog::Recent,
    picker::{Entry, Page, ProjectPicker},
    routes::Routes,
};
use desktop_core::Client;
use desktop_ui::column;
use gpui::{
    Bounds, Context, Entity, Modifiers, Pixels, Render, ScrollHandle, Task, TestAppContext,
    VisualTestContext, Window, div, point, prelude::*, px, size,
};

struct Sheet {
    picker: Entity<ProjectPicker>,
    add: Entity<AddProject>,
    width: Pixels,
    limit: Pixels,
    panel: ScrollHandle,
}

impl Render for Sheet {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let height = self.picker.read(cx).preferred_height(cx);
        div().size_full().flex().items_center().child(
            column()
                .id("panel")
                .track_scroll(&self.panel)
                .w(self.width)
                .when_some(height, |panel, height| panel.h(px(height)))
                .max_h(self.limit)
                .overflow_hidden()
                .child(self.picker.clone()),
        )
    }
}

fn mount(app: &mut TestAppContext) -> (Entity<Sheet>, &mut VisualTestContext) {
    app.update(gpui_component::init);
    app.add_window_view(|window, cx| {
        let client = Client::new("https://recent.invalid", None).unwrap();
        let picker = cx.new(|cx| {
            ProjectPicker::unloaded(client, Some("local".into()), Entry::Combined, window, cx)
        });
        let add = cx.new(|cx| {
            let picker = picker.read(cx);
            let mut add = AddProject::from_cache(
                picker.routes.current.clone(),
                picker.routes.choices(),
                Some(picker.catalog.clone()),
                window,
                cx,
            );
            let folders = (0..9)
                .map(|index| Recent {
                    path: format!("/folder-{index}"),
                    name: format!("Folder {index}"),
                })
                .collect();
            add.recent.replace(folders, add.catalog.as_deref());
            add
        });
        picker.update(cx, |picker, cx| picker.show_add(add.clone(), window, cx));
        cx.observe(&picker, |_, _, cx| cx.notify()).detach();
        Sheet {
            picker,
            add,
            width: px(480.),
            limit: px(500.),
            panel: ScrollHandle::new(),
        }
    })
}

struct Layout {
    panel: Bounds<Pixels>,
    viewport: Bounds<Pixels>,
    first: Bounds<Pixels>,
    second: Bounds<Pixels>,
    fifth: Bounds<Pixels>,
}

fn layout(sheet: &Entity<Sheet>, cx: &mut VisualTestContext) -> Layout {
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let sheet = sheet.read(cx);
        let grid = &sheet.add.read(cx).scroll;
        Layout {
            panel: sheet.panel.bounds(),
            viewport: grid.bounds(),
            first: grid.bounds_for_item(0).unwrap(),
            second: grid.bounds_for_item(1).unwrap(),
            fifth: grid.bounds_for_item(4).unwrap(),
        }
    })
}

#[test]
fn the_sheet_fits_its_contents_and_shrinks_the_grid_only_when_constrained() {
    let mut app = TestAppContext::single();
    let (sheet, cx) = mount(&mut app);
    let wide = layout(&sheet, cx);
    assert_eq!(wide.panel.size, size(px(480.), px(324.)));
    assert_eq!(wide.viewport.size, size(px(440.), px(216.)));
    assert_eq!(wide.viewport.left() - wide.panel.left(), px(20.));
    assert_eq!(wide.panel.right() - wide.viewport.right(), px(20.));
    assert_eq!(wide.viewport.top() - wide.panel.top(), px(48.));
    assert_eq!(wide.first.left() - wide.viewport.left(), px(8.));
    assert_eq!(wide.first.top() - wide.viewport.top(), px(8.));
    assert_eq!(wide.first.size, size(px(103.), px(108.)));
    assert_eq!(wide.second.left() - wide.first.right(), px(4.));
    assert_eq!(wide.fifth.top() - wide.first.bottom(), px(4.));
    assert_eq!(wide.fifth.left(), wide.first.left());

    let add = sheet.read_with(cx, |sheet, _| sheet.add.clone());
    add.update(cx, |add, cx| {
        add.add_error = Some("Unable to add this folder".into());
        cx.notify();
    });
    let error = layout(&sheet, cx);
    assert!(error.panel.size.height > wide.panel.size.height);
    assert_eq!(error.viewport.size, wide.viewport.size);

    sheet.update(cx, |sheet, cx| {
        sheet.limit = px(300.);
        cx.notify();
    });
    let small = layout(&sheet, cx);
    assert_eq!(small.panel.size.height, px(300.));
    assert!(small.viewport.size.height < wide.viewport.size.height);
    assert!(small.viewport.size.height >= small.first.size.height);
}

#[test]
fn the_footer_matches_the_native_button_positions_and_sizes() {
    let mut app = TestAppContext::single();
    let (sheet, cx) = mount(&mut app);
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let panel = sheet.read(cx).panel.bounds();
        for (x, width) in [(20., 126.), (154., 141.), (329., 70.), (407., 53.)] {
            let button = Bounds::new(
                point(panel.left() + px(x), panel.top() + px(276.)),
                size(px(width), px(28.)),
            );
            let bounds = button.scale(window.scale_factor());
            assert!(
                window
                    .painted_quads()
                    .iter()
                    .any(|quad| quad.bounds == bounds),
                "missing footer button at {button:?}"
            );
        }
    });
}

#[test]
fn tiles_select_gutters_clear_and_keyboard_navigation_follows_the_resized_list() {
    let mut app = TestAppContext::single();
    let (sheet, cx) = mount(&mut app);
    let add = sheet.read_with(cx, |sheet, _| sheet.add.clone());
    let wide = layout(&sheet, cx);
    let inside = point(wide.first.left() + px(5.), wide.first.center().y);
    cx.simulate_click(inside, Modifiers::none());
    add.read_with(cx, |add, _| {
        assert_eq!(add.recent.selected(), Some("/folder-0"));
    });
    let gutter = point(wide.first.left() + px(1.), wide.first.center().y);
    cx.simulate_click(gutter, Modifiers::none());
    add.read_with(cx, |add, _| assert!(add.recent.selected().is_none()));

    sheet.update(cx, |sheet, cx| {
        sheet.width = px(300.);
        cx.notify();
    });
    let compact = layout(&sheet, cx);
    assert_eq!(compact.viewport.size.width, px(260.));
    assert_eq!(compact.second.right(), compact.viewport.right() - px(8.));
    cx.simulate_keystrokes("home down down");
    let scrolled = layout(&sheet, cx);
    add.read_with(cx, |add, _| {
        assert_eq!(add.recent.selected(), Some("/folder-4"));
        let offset = add.scroll.offset().y;
        assert!(scrolled.fifth.top() + offset >= scrolled.viewport.top());
        assert!(scrolled.fifth.bottom() + offset <= scrolled.viewport.bottom());
    });
}

#[test]
fn a_busy_sheet_fits_the_machine_picker_and_keeps_the_chosen_folder() {
    let mut app = TestAppContext::single();
    let (sheet, cx) = mount(&mut app);
    let plain = layout(&sheet, cx);
    let add = sheet.read_with(cx, |sheet, _| sheet.add.clone());
    let mut peer = Routes::new(
        Client::new("https://peer.invalid", None).unwrap(),
        Some("peer".into()),
    );
    peer.current.name = Some("Work".into());
    add.update(cx, |add, cx| {
        add.target.name = Some("This Mac".into());
        add.recent.select(Some("/folder-0"));
        add.adding = Some(Task::ready(()));
        add.set_targets(vec![add.target.clone(), peer.current.clone()], cx);
    });
    let busy = layout(&sheet, cx);
    assert_eq!(busy.viewport.size, plain.viewport.size);
    assert!(busy.viewport.top() - busy.panel.top() > plain.viewport.top() - plain.panel.top());
    cx.simulate_click(busy.second.center(), Modifiers::none());
    cx.simulate_keystrokes("down escape");
    sheet.read_with(cx, |sheet, cx| {
        assert!(matches!(sheet.picker.read(cx).page, Page::Add(_)));
        assert_eq!(sheet.add.read(cx).recent.selected(), Some("/folder-0"));
    });
}

#[test]
fn escaping_recents_restores_the_full_height_project_list() {
    let mut app = TestAppContext::single();
    let (sheet, cx) = mount(&mut app);
    let recent = layout(&sheet, cx);
    cx.simulate_keystrokes("escape");
    cx.update(|window, cx| {
        window.draw(cx).clear(cx);
        let sheet = sheet.read(cx);
        let picker = sheet.picker.read(cx);
        assert!(matches!(picker.page, Page::Projects));
        assert_eq!(sheet.panel.bounds().size.height, px(450.));
        assert!(sheet.panel.bounds().size.height > recent.panel.size.height);
    });
}
