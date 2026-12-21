import Foundation

enum FileModelFormat: String, Sendable {
  case glb, gltf, obj, stl, ply, fbx, usd, usda, usdc, usdz
  case threeMF = "3mf"

  init?(name: String) {
    self.init(rawValue: (name as NSString).pathExtension.lowercased())
  }

  init?(mimeType: String) {
    switch mimeType.lowercased() {
    case "model/gltf+json": self = .gltf
    case "model/gltf-binary": self = .glb
    case "model/obj": self = .obj
    case "model/stl": self = .stl
    case "model/3mf": self = .threeMF
    case "model/vnd.usdz+zip": self = .usdz
    default: return nil
    }
  }
}
