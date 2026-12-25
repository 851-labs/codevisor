use super::{Node, Point};

#[derive(Clone, Copy)]
pub(super) struct Transform([Point; 4]);

impl Transform {
    pub const IDENTITY: Self = Self([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [0.; 3]]);

    fn vector(self, [x, y, z]: Point) -> Point {
        let [a, b, c, _] = self.0;
        std::array::from_fn(|i| x * a[i] + y * b[i] + z * c[i])
    }

    pub fn point(self, p: Point) -> Point {
        let result = self.vector(p);
        std::array::from_fn(|i| result[i] + self.0[3][i])
    }

    pub fn combine(self, node: &Node) -> Self {
        let [a, b, c, t] = local(node);
        Self([
            self.vector(a),
            self.vector(b),
            self.vector(c),
            self.point(t),
        ])
    }
}

fn local(node: &Node) -> [Point; 4] {
    if let Some(matrix) = node.matrix {
        return std::array::from_fn(|i| std::array::from_fn(|j| matrix[i * 4 + j]));
    }
    let [x, y, z, w] = node.rotation.unwrap_or([0., 0., 0., 1.]);
    let [a, b, c] = node.scale.unwrap_or([1.; 3]);
    [
        [
            1. - 2. * (y * y + z * z),
            2. * (x * y + z * w),
            2. * (x * z - y * w),
        ]
        .map(|v| a * v),
        [
            2. * (x * y - z * w),
            1. - 2. * (x * x + z * z),
            2. * (y * z + x * w),
        ]
        .map(|v| b * v),
        [
            2. * (x * z + y * w),
            2. * (y * z - x * w),
            1. - 2. * (x * x + y * y),
        ]
        .map(|v| c * v),
        node.translation.unwrap_or([0.; 3]),
    ]
}
