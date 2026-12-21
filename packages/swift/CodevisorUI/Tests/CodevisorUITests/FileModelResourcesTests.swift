import Foundation
import Testing

@testable import CodevisorUI

struct FileModelResourcesTests {
  @Test func modelsResolveOnlyLocalCompanionsInTheirDirectory() {
    let resources = FileModelResources(path: "/work/scene.gltf", format: .gltf, text: nil)
    #expect(resources.companion("/asset/scene.bin") == "/work/scene.bin")
    #expect(resources.companion("/asset/textures/base color.PNG") == "/work/textures/base color.PNG")
    #expect(resources.companion("/asset/../private.png") == nil)
    #expect(resources.companion("/asset/readme.txt") == nil)
    #expect(resources.companion("/other/file.bin") == nil)
  }

  @Test func windowsModelsRejectBackslashTraversal() {
    let resources = FileModelResources(path: #"C:\work\mesh.obj"#, format: .obj, text: nil)
    #expect(resources.companion("/asset/materials/mesh.mtl") == #"C:\work\materials\mesh.mtl"#)
    #expect(resources.companion(#"/asset/..\private.png"#) == nil)
  }

  @Test func deviceCopiesHaveNoAccessToNearbyFiles() {
    let file = ViewableFile(deviceFile: URL(filePath: "/temp/file"), name: "Model", mimeType: "model/gltf+json")
    #expect(FileDocumentLocation.name(file.target) == "Model.gltf")
    let resources = FileModelResources(path: file.target, format: .gltf, text: nil)
    #expect(resources.companion("/asset/texture.png") == nil)
  }
}
