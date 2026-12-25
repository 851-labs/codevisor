use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

#[test]
fn obj_polygons_keep_negative_indices_normals_and_vertex_colors() {
    let source =
        b"mtllib ../other.mtl\nv 0 0 0 1 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf -4/1 -3//2 3 4 # quad";
    let mesh = Mesh::parse("obj", source).unwrap();
    assert_eq!(mesh.vertices[0].color, [255, 0, 0]);
    assert_eq!(mesh.faces, [[0, 1, 2], [0, 2, 3]]);
    assert!(mesh.vertices[2].position[0] > 0.7);
}

#[test]
fn complex_models_have_an_actionable_error_and_malformed_data_stays_private() {
    let message = |source: &[u8]| match Mesh::parse("ply", source) {
        Ok(_) => panic!("invalid mesh accepted"),
        Err(error) => error.to_string(),
    };
    let too_many = format!(
        "ply\nformat ascii 1.0\nelement vertex {}\n",
        MAX_VERTICES + 1
    );
    assert_eq!(
        message(too_many.as_bytes()),
        "This model is too complex for software rendering."
    );
    assert_eq!(
        message(b"ply\nformat ascii 1.0\nelement vertex private\n"),
        INVALID
    );
    assert!(Mesh::parse("obj", b"v 0 0 0 NaN 0 0\nv 1 1 1").is_err());
}

#[test]
fn invalid_geometry_stops_before_projection() {
    for face in [
        "0 1 2",
        "1 2 4",
        "-4 -3 -2",
        "1",
        "1 2",
        "1 2 99999999999999999999",
    ] {
        let obj = format!("v 0 0 0\nv 1 0 0\nv 1 1 0\nf {face}");
        assert!(Mesh::parse("obj", obj.as_bytes()).is_err());
    }
    for vertices in [
        "",
        "v 1 1 1\nv 1 1 1",
        "v 0 1 NaN\nv 1 2 3",
        "v 0 0 1e38\nv 3 2 1",
    ] {
        assert!(Mesh::parse("obj", vertices.as_bytes()).is_err());
    }
    assert!(Mesh::parse("stl", b"solid\nvertex 0 1 0\nvertex 1 0 0").is_err());
    assert!(Mesh::parse("stl", &[255; 134]).is_err());
}

fn triangle() -> Vec<u8> {
    [0_f32, 0., 0., 1., 0., 0., 0., 0., 1.]
        .into_iter()
        .flat_map(f32::to_le_bytes)
        .collect()
}

#[test]
fn ascii_and_binary_stl_use_positive_z_as_up_even_for_solid_binary_headers() {
    let mut binary = vec![0; 96];
    binary[..5].copy_from_slice(b"solid");
    binary[80] = 1;
    binary.extend(triangle());
    binary.extend([0; 2]);
    let ascii = b"solid t\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 0 1\nendloop\nendsolid";
    for data in [ascii.as_slice(), &binary] {
        let mesh = Mesh::parse("stl", data).unwrap();
        assert_eq!(mesh.faces, [[0, 1, 2]]);
        assert!(mesh.vertices[2].position[1] > 0.7);
    }
}

#[test]
fn ply_handles_color_properties_point_clouds_and_little_endian_faces() {
    let points = b"ply\nformat ascii 1.0\nelement vertex 2\nproperty uchar red\nproperty float x\nproperty float y\nproperty float z\nend_header\n99 0 0 0\n33 0 1 2";
    let mesh = Mesh::parse("ply", points).unwrap();
    assert_eq!(mesh.vertices.len(), 2);
    assert_eq!(mesh.vertices[1].color[0], 33);
    assert!(mesh.faces.is_empty());
    let mut data = b"ply\r\nformat binary_little_endian 1.0\r\nelement vertex 3\r\nproperty float x\r\nproperty float y\r\nproperty float z\r\nelement face 1\r\nproperty list uchar int vertex_indices\r\nend_header\r\n".to_vec();
    data.extend(triangle());
    data.extend([3, 0, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0]);
    assert_eq!(Mesh::parse("ply", &data).unwrap().faces, [[0, 2, 1]]);
    data.pop();
    assert!(Mesh::parse("ply", &data).is_err());
}

fn gltf(bytes: &[u8]) -> Value {
    json!({
        "asset":{"version":"2.0"},
        "scenes":[{"nodes":[0]}],
        "nodes":[{"children":[1],"scale":[2,1,1]},{"mesh":0,"translation":[1,0,0]}],
        "meshes":[{"primitives":[{"attributes":{"POSITION":0},"indices":1}]}],
        "accessors":[
            {"bufferView":0,"componentType":5126,"type":"VEC3","count":3},
            {"bufferView":1,"componentType":5121,"type":"SCALAR","count":3}
        ],
        "bufferViews":[{"buffer":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":3}],
        "buffers":[{"byteLength":bytes.len(),"uri":format!("data:application/octet-stream;base64,{}",STANDARD.encode(bytes))}]
    })
}

fn indexed() -> Vec<u8> {
    let mut vertices = triangle();
    vertices.extend([0, 2, 1]);
    vertices
}

#[test]
fn self_contained_gltf_applies_nested_transforms_and_the_index_buffer() {
    let bytes = indexed();
    let mut doc = gltf(&bytes);
    let mesh = Mesh::parse("gltf", &serde_json::to_vec(&doc).unwrap()).unwrap();
    assert_eq!(mesh.faces, [[0, 2, 1]]);
    let [x, _, z] = mesh.vertices[1].position;
    assert!((x + 2. * z).abs() < 0.001);
    doc["buffers"][0].as_object_mut().unwrap().remove("uri");
    let mut json = serde_json::to_vec(&doc).unwrap();
    json.resize(json.len().next_multiple_of(4), b' ');
    let mut glb = b"glTF".to_vec();
    glb.extend(2u32.to_le_bytes());
    glb.extend((28 + json.len() as u32 + 40).to_le_bytes());
    glb.extend((json.len() as u32).to_le_bytes());
    glb.extend(b"JSON");
    glb.extend(json);
    glb.extend(40u32.to_le_bytes());
    glb.extend(b"BIN\0");
    glb.extend(bytes);
    glb.push(0);
    assert_eq!(Mesh::parse("glb", &glb).unwrap().faces, [[0, 2, 1]]);
    glb.pop();
    assert!(Mesh::parse("glb", &glb).is_err());
}

#[test]
fn scene_cycles_unbounded_counts_bad_indices_and_external_references_fail_closed() {
    for (key, value) in [
        ("/buffers/0/uri", json!("file:///unrelated.bin")),
        ("/nodes/0/children/0", json!(0)),
        ("/nodes/0/children/0", json!(4)),
        ("/accessors/0/count", json!(100_000_000)),
        ("/accessors/0/bufferView", json!(12)),
        ("/bufferViews/0/byteLength", json!(35)),
        ("/bufferViews/1/byteOffset", json!(u64::MAX)),
        ("/accessors/1/componentType", json!(5123)),
    ] {
        let mut doc = gltf(&indexed());
        *doc.pointer_mut(key).unwrap() = value;
        assert!(
            Mesh::parse("gltf", &serde_json::to_vec(&doc).unwrap()).is_err(),
            "{key}"
        );
    }
    let mut bytes = indexed();
    bytes[37] = 255;
    assert!(Mesh::parse("gltf", &serde_json::to_vec(&gltf(&bytes)).unwrap()).is_err());
}
