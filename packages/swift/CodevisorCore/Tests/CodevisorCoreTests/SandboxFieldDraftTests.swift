import CodevisorClient
import Foundation
import Testing

@testable import CodevisorCore

@Suite("Sandbox fields while they are filled in")
struct SandboxFieldDraftTests {
  @Test("The image installation step follows the profile's operating system")
  func imageInstall() throws {
    let json = #"""
      [
        {"key":"platform","type":"choice","required":false,"label":"OS","default":"linux"},
        {"key":"image","type":"string","required":false,"label":"Image","section":"advanced",
         "visibleWhen":{"key":"platform","value":"linux"},"supportsImageInstall":true}
      ]
      """#
    let fields = try JSONDecoder().decode([ServerSandboxField].self, from: Data(json.utf8))
    var draft = SandboxFieldDraft(fields: fields, values: [:])
    #expect(fields[0].supportsImageInstall == nil)
    #expect(fields[1].supportsImageInstall == true)
    #expect(!draft.isReplaced(fields[1]))
    draft.text["platform"] = "win32"
    #expect(draft.isReplaced(fields[1]))
  }

  @Test("Changing operating systems omits Linux sizing and restores it when switching back")
  func platformFields() throws {
    let json = #"""
      [
        {"key":"platform","type":"choice","required":false,"label":"OS","default":"linux"},
        {"key":"vcpus","type":"choice","required":false,"label":"Size","visibleWhen":{"key":"platform","value":"linux"}}
      ]
      """#
    let fields = try JSONDecoder().decode([ServerSandboxField].self, from: Data(json.utf8))
    var draft = SandboxFieldDraft(fields: fields, values: ["vcpus": .string("8")])
    #expect(!draft.isReplaced(fields[1]))
    draft.text["platform"] = "darwin"
    #expect(draft.isFilled(fields))
    #expect(draft.isReplaced(fields[1]))
    #expect(draft.values(for: fields) == ["platform": .string("darwin")])
    draft.text["platform"] = "linux"
    #expect(draft.values(for: fields)["vcpus"] == .string("8"))
  }

  @Test("An empty optional field says so, and one with a default or an example shows that instead")
  func emptyPrompts() {
    let optional = ServerSandboxField(key: "snapshot", label: "Snapshot", type: .string, placeholder: "us")
    let defaulted = ServerSandboxField(key: "image", label: "Image", type: .string, defaultValue: .string("debian"))
    let required = ServerSandboxField(key: "url", label: "URL", type: .url, required: true, placeholder: "https://…")
    let bare = ServerSandboxField(key: "token", label: "Token", type: .secret, required: true)

    #expect(optional.emptyPrompt == "Optional")
    #expect(defaulted.emptyPrompt == "debian")
    #expect(required.emptyPrompt == "https://…")
    #expect(bare.emptyPrompt.isEmpty)
  }

  @Test("A field another field replaces is left out only while that field is filled in")
  func replacedFields() {
    let snapshot = ServerSandboxField(key: "snapshot", label: "Snapshot", type: .string)
    let cpu = ServerSandboxField(key: "cpu", label: "CPUs", type: .number, replacedBy: "snapshot")
    var draft = SandboxFieldDraft(fields: [snapshot, cpu], values: ["cpu": .number(4)])

    let whileEmpty = draft.isReplaced(cpu)
    draft.text["snapshot"] = "  "
    let whileBlank = draft.isReplaced(cpu)
    draft.text["snapshot"] = "base"
    let whileSet = draft.isReplaced(cpu)
    draft.text["snapshot"] = ""

    #expect(!whileEmpty && !whileBlank)
    #expect(whileSet)
    #expect(!draft.isReplaced(snapshot))
    #expect(draft.text["cpu"] == "4")
  }

  @Test("Advanced settings show only changes that affect the current profile")
  func overrides() {
    let template = ServerSandboxField(key: "template", label: "Template", type: .string, section: .advanced)
    let image = ServerSandboxField(
      key: "image", label: "Image", type: .string, section: .advanced, defaultValue: .string("base"),
      replacedBy: "template")
    let fields = [template, image]
    var draft = SandboxFieldDraft(fields: fields, values: [:])
    #expect(draft.customFields(in: fields).isEmpty)
    draft.text["image"] = "my-image"
    draft.text["template"] = "gpu"
    #expect(draft.customFields(in: fields) == [template])
    draft.text["template"] = " "
    #expect(draft.customFields(in: fields) == [image])
    draft.text["image"] = ""
    #expect(draft.customFields(in: fields).isEmpty)
  }

  @MainActor
  @Test("GPU cost follows the selected model and count, leaving an unpriced saved model selectable")
  func gpuCost() async {
    let model = SandboxSettingsModel()
    let gpu = ServerSandboxField(key: "gpu", label: "GPU model", type: .string)
    let vendor = ServerSandboxVendor(
      id: "runpod", displayName: "Runpod", sandboxNoun: "Pod", platform: "linux", tested: true,
      providerFields: [], profileFields: [gpu])
    let provider = ServerSandboxProvider(id: "work", vendor: vendor.id)
    var draft = SandboxProfileDraft(provider: provider, vendor: vendor)
    draft.fields.text = ["gpu": "a", "gpuCount": "2"]
    #expect(model.gpuHourlyRate(in: draft) == nil)

    await model.loadProfileOptions(of: provider.id, from: PricedCatalog())
    #expect(model.gpuHourlyRate(in: draft) == 1.78)
    draft.fields.text["gpuCount"] = "1"
    #expect(model.gpuHourlyRate(in: draft) == 0.89)
    draft.fields.text["gpu"] = "retired"
    #expect(model.gpuHourlyRate(in: draft) == nil)
    let offered = model.offered(gpu, in: draft)
    #expect(offered.type == .choice)
    #expect(offered.choices?.map(\.value) == ["a", "retired"])
  }
}

private struct PricedCatalog: SandboxClienting {
  func sandboxProfileOptions(id: String) async throws -> SandboxProfileOptions {
    let json = #"{"maximums":{},"choices":{"gpu":[{"value":"a","label":"GPU A","hourlyRateUSD":0.89}]}}"#
    return try JSONDecoder().decode(SandboxProfileOptions.self, from: Data(json.utf8))
  }
}
