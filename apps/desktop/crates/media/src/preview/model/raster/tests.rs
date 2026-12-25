use super::*;

const FRONT: Camera = Camera {
    yaw: 0.,
    pitch: 0.,
    zoom: 1.,
};

#[test]
fn a_nearer_triangle_hides_a_farther_one_regardless_of_face_order() {
    let mut mesh = Mesh::parse("obj", b"v -1 -1 1 1 0 0\nv 1 -1 1 1 0 0\nv 0 1 1 1 0 0\nv -1 -1 -1 0 0 1\nv 1 -1 -1 0 0 1\nv 0 1 -1 0 0 1\nf 1 2 3\nf 4 5 6").unwrap();
    let frame = mesh.render(FRONT, 96).unwrap();
    let index = frame.width * 48 + frame.width / 2;
    let [b, g, r, a] = frame.pixels[index];
    assert!(r > 100 && b == 0 && g == 0 && a == 255);
    mesh.faces.reverse();
    assert_eq!(mesh.render(FRONT, 96).unwrap().pixels, frame.pixels);
    let back = Camera {
        yaw: std::f32::consts::PI,
        ..FRONT
    };
    let [b, _, r, _] = mesh.render(back, 96).unwrap().pixels[index];
    assert!(b > 100 && r == 0);
}

#[test]
fn zoom_and_drag_change_the_rendered_geometry_and_clip_at_the_edges() {
    let mesh = Mesh::parse("obj", b"v -1 -1 0\nv 1 -1 0\nv 0 1 0\nf 1 2 3").unwrap();
    let filled = |camera| {
        mesh.render(camera, 80)
            .unwrap()
            .pixels
            .iter()
            .filter(|p| p[3] == 255)
            .count()
    };
    let mut camera = FRONT;
    let before = filled(camera);
    camera.scale(2.);
    assert!(filled(camera) > 2 * before);
    camera.scale(1e30);
    assert_eq!(camera.zoom, 6.);
    camera.rotate(0., 10000.);
    assert!(filled(camera) < before);
    camera.scale(0.);
    assert_eq!(camera.zoom, 0.3);
}

#[test]
fn empty_regions_are_transparent_and_cloud_points_remain_visible() {
    let mesh = Mesh::parse("obj", b"v -1 0 0\nv 1 0 0").unwrap();
    let frame = mesh.render(FRONT, 80).unwrap();
    assert_eq!(frame.pixels[0][3], 0);
    assert_eq!(frame.pixels.iter().filter(|p| p[3] > 0).count(), 18);
}

#[test]
fn excessive_overdraw_aborts_before_processing_all_surfaces() {
    let mut mesh = Mesh::parse("obj", b"v -1 -1 0\nv 1 -1 0\nv 0 1 0\nf 1 2 3").unwrap();
    mesh.faces.resize(150_000, [0, 1, 2]);
    assert!(mesh.render(FRONT, 90).is_err());
}
