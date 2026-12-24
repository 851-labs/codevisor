use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::point;
use serde_json::json;
use std::fmt::Write;

fn pdf(width: u32, height: u32, content: &str) -> String {
    let mut result = String::from("%PDF-1.4\n");
    let mut xref = String::from("0000000000 65535 f \n");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Resources << >> /Contents 4 0 R >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{}\nendstream",
            content.len(),
            content
        ),
    ];
    for (index, object) in objects.iter().enumerate() {
        writeln!(xref, "{:010} 00000 n ", result.len()).unwrap();
        writeln!(result, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let offset = result.len();
    writeln!(
        result,
        "xref\n0 5\n{xref}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF"
    )
    .unwrap();
    STANDARD.encode(result)
}

#[test]
fn corner_geometry_follows_active_display_and_scale() {
    let detail = serde_json::from_value(json!({"identifier":"phone","displays":[
        {"name":"primary","width":1200,"height":2700,"scale":3,"cornerRadii":[40,32],"hasDigitizer":true},
        {"name":"inside","width":1800,"height":1500,"scale":2,"cornerRadii":[],"hasDigitizer":true}
    ]})).unwrap();
    let profile = Profile::build(detail, HashMap::new());
    let mut state = DeviceState::default();
    let outer = profile.current(&state).unwrap();
    assert_eq!(outer.screen.size, size(400., 900.));
    assert_eq!(outer.radius / outer.screen.size.width, 0.1);
    state.display = Some("inside".into());
    let inside = profile.current(&state).unwrap();
    assert_eq!(inside.radius, 0.);
    assert_eq!(inside.screen.size, size(900., 750.));
    state.postures = vec!["closed".into(), "open".into()];
    state.mountings.insert("inside".into(), -1);
    assert_eq!(state.turns(), 3);
    assert_eq!(profile.fold_size(&state), Some(size(762., 912.)));
}

#[test]
fn chrome_loads_the_display_override_and_turns_the_bezel_buttons_and_mask_together() {
    let detail = serde_json::from_value(json!({
        "identifier":"phone","chromeIdentifier":"default","displays":[
            {"name":"primary","width":84,"height":160,"scale":2,"hasDigitizer":true,
            "cornerRadii":[4],"chromeIdentifier":"case",
            "mask":pdf(42,80,"0 0 42 74 re f")}
        ]
    }))
    .unwrap();
    let response = serde_json::from_value(json!({
        "identifier":"case",
        "definition":{
            "images":{"topLeft":"cap","top":"rail","sizing":{"leftWidth":5,"rightWidth":7,"topHeight":6,"bottomHeight":8}},
            "inputs":[{"name":"power","image":"key","imageDown":"down","anchor":"right","align":"trailing",
                "offsets":{"normal":{"x":-3,"y":-10},"rollover":{"x":-1,"y":-10}}}]
        },
        "images":{
            "cap":pdf(5,6,"0 0 1 rg 0 0 5 6 re f"),
            "rail":pdf(1,6,"1 0 0 rg 0 0 1 6 re f"),
            "key":pdf(16,6,"0 0 16 6 re f"),
            "down":pdf(16,6,"1 1 1 rg 0 0 16 6 re f")
        }
    })).unwrap();
    let profile = Profile::build(detail, HashMap::from([("case".into(), response)]));
    let face = profile.current(&DeviceState::default()).unwrap();
    assert_eq!(face.canvas, size(59., 94.));
    assert_eq!(face.screen, Rect::new(point(5., 6.), size(42., 80.)));
    let button = &face.buttons[0];
    assert_eq!(button.normal, Rect::new(point(51., 68.), size(6., 16.)));
    assert_eq!(button.rollover.right(), 59.);
    assert_eq!(
        button.pressed.as_ref().unwrap().as_bytes(0).unwrap()[0],
        255
    );
    let pixels = face.frame.as_ref().unwrap().as_bytes(0).unwrap();
    assert_eq!(&pixels[..4], &[255, 0, 0, 255]);
    assert_eq!(&pixels[72..76], &[0, 0, 255, 255]);
    let turned = face.turned(1);
    assert_eq!(turned.screen, Rect::new(point(8., 5.), size(80., 42.)));
    assert_eq!(
        turned.buttons[0].normal,
        Rect::new(point(10., 51.), size(16., 6.))
    );
    let mask = turned.cutout.as_ref().unwrap().as_bytes(0).unwrap();
    assert_eq!(mask[3], 0);
    assert_eq!(mask[159 * 4 + 3], 255);
}

#[test]
fn padded_bezels_keep_their_visible_outline_and_sensor_art_through_rotation() {
    let detail = serde_json::from_value(json!({
        "identifier":"phone","chromeIdentifier":"case","displays":[
            {"name":"primary","width":24,"height":40,"scale":2,"hasDigitizer":true,
             "cornerRadii":[],"mask":pdf(12,20,"0 0 12 18 re f")}
        ]
    }))
    .unwrap();
    let response = serde_json::from_value(json!({
        "identifier":"case",
        "definition":{"images":{"composite":"front","sizing":{
            "leftWidth":2,"rightWidth":2,"topHeight":2,"bottomHeight":2
        }}},
        "images":{"front":pdf(16,24,
            "0 0 0 rg 1 1 14 22 re f 1 0 0 rg 6 20 4 2 re f")}
    }))
    .unwrap();
    let profile = Profile::build(detail, HashMap::from([("case".into(), response)]));
    let face = profile.current(&DeviceState::default()).unwrap();
    assert_eq!(face.outline, Rect::new(point(1., 1.), size(14., 22.)));
    let mask = face.cutout.as_ref().unwrap().as_bytes(0).unwrap();
    assert_eq!(&mask[12 * 4..13 * 4], &[0, 0, 255, 255]);
    assert_eq!(&mask[24 * 6 * 4..(24 * 6 + 1) * 4], &[0; 4]);
    let turned = face.turned(1);
    assert_eq!(turned.outline, Rect::new(point(1., 1.), size(22., 14.)));
    let mask = turned.cutout.as_ref().unwrap().as_bytes(0).unwrap();
    let sensor = (12 * 40 + 39) * 4;
    assert_eq!(&mask[sensor..sensor + 4], &[0, 0, 255, 255]);
}

#[test]
fn chrome_ignores_unreferenced_art_and_prefers_segmented_edges_without_resize_rects() {
    let response: Response = serde_json::from_value(json!({
        "identifier":"outer",
        "definition":{
            "images":{"composite":"body","top":"edge"},
            "inputs":null, "resizeRects":null
        },
        "images":{
            "body":pdf(10,10,"1 0 0 rg 0 0 10 10 re f"),
            "edge":pdf(1,1,"0 0 1 rg 0 0 1 1 re f"),
            "other":pdf(1,1,"0 0 1 1 re f")
        }
    }))
    .unwrap();
    let art = Assets::decode(&response.definition, response.images);
    assert!(art.dimensions("other").is_none());
    let bezel = art.bezel(&response.definition, size(10., 10.)).unwrap();
    assert_eq!(bezel.get_pixel(10, 0).0, [255, 0, 0, 255]);
    assert_eq!(bezel.get_pixel(10, 10)[3], 0);
}

#[test]
fn a_missing_inner_bezel_never_borrows_the_cover_artwork() {
    let detail = serde_json::from_value(json!({
        "identifier":"phone","chromeIdentifier":"default","displays":[
            {"name":"primary","width":100,"height":200,"scale":2,"cornerRadii":[],"hasDigitizer":true},
            {"name":"inner","width":300,"height":200,"scale":2,"cornerRadii":[],"hasDigitizer":true,"chromeIdentifier":"fold"}
        ]
    })).unwrap();
    let response = serde_json::from_value(json!({
        "identifier":"default",
        "definition":{"images":{"top":"edge"}},
        "images":{"edge":pdf(1,1,"0 0 1 1 re f")}
    }))
    .unwrap();
    let profile = Profile::build(detail, HashMap::from([("default".into(), response)]));
    let mut state = DeviceState::default();
    assert!(profile.current(&state).unwrap().frame.is_some());
    state.display = Some("inner".into());
    let inner = profile.current(&state).unwrap();
    assert!(inner.frame.is_none());
    assert_eq!(inner.canvas, size(162., 112.));
}

#[test]
fn composite_stretches_only_the_plain_spans_and_keeps_transparent_margins() {
    let response: Response = serde_json::from_value(json!({
        "identifier":"outer",
        "definition":{
            "images":{"composite":"body"},
            "resizeRects":[
                {"type":"upperLeft","centerPoint":{"x":-3,"y":2},"size":{"width":2,"height":4}},
                {"type":"lowerRight","centerPoint":{"x":3,"y":-2},"size":{"width":2,"height":4}}
            ]
        },
        "images":{"body":pdf(20,20,"0 0 1 rg 1 1 18 18 re f 1 0 0 rg 8 1 4 18 re f")}
    }))
    .unwrap();
    let art = Assets::decode(&response.definition, response.images);
    let margin = art
        .image(&response.definition.images.composite)
        .unwrap()
        .margins();
    assert_eq!(
        (margin.left, margin.right, margin.top, margin.bottom),
        (1., 1., 1., 1.)
    );
    let output = art.bezel(&response.definition, size(60., 100.)).unwrap();
    assert_eq!(output.dimensions(), (120, 200));
    assert_eq!(output.get_pixel(0, 0)[3], 0);
    assert_eq!(output.get_pixel(60, 100).0, [255, 0, 0, 255]);
    assert_eq!(output.get_pixel(119, 100)[3], 0);
}
