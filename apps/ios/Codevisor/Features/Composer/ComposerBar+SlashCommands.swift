import ACPKit
import CodevisorCore
import CodevisorUI
import Foundation
import SwiftUI

extension ComposerBar {
  static let slashMenuMaxHeight: CGFloat = 286

  var slashToken: ComposerSlashToken? {
    guard controller.offersSlashCommands else { return nil }
    return ComposerSlashToken(in: text, selection: selection)
  }

  var slashMatches: [ComposerSlashItem] {
    guard let token = slashToken else { return [] }
    return ComposerSlashItem.matches(token, controller: controller, isSideChat: isSideChat) {
      withAnimation(Motion.quick(reduceMotion: reduceMotion)) { controller.toggleGoalComposer() }
    } fork: {
      Task {
        guard let forked = await controller.fork() else { return }
        await environment.workspaceSync.refreshFromServer(
          serverId: forked.serverId, client: environment.machines.client(for: forked.serverId)
        )
        await openChat?(forked)
      }
    }
  }

  var isLoadingSlashCommands: Bool {
    slashToken != nil && controller.isConnectingToHarness
  }

  var showsSlashCommandPopup: Bool {
    isLoadingSlashCommands || !slashMatches.isEmpty
  }

  var slashPaletteHeight: CGFloat {
    if isLoadingSlashCommands { return slashMenuContentHeight > 0 ? slashMenuContentHeight : 48 }
    if slashMenuContentHeight > 0 { return min(slashMenuContentHeight, Self.slashMenuMaxHeight) }
    let rows = CGFloat(slashMatches.count)
    return min(rows * 44 + max(0, rows - 1) * 2 + 12, Self.slashMenuMaxHeight)
  }

  @ViewBuilder
  var slashCommandPopup: some View {
    if isLoadingSlashCommands {
      HStack(spacing: 10) {
        ProgressView()
        Text("Connecting to harness…")
          .font(.callout)
          .foregroundStyle(.secondary)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 48)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        slashMenuContentHeight = $0
      }
      .composerGlassSurface(
        shape: cardStyle.shape,
        id: .commandPalette,
        in: glassNamespace
      )
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Connecting to harness")
    } else {
      ScrollView {
        VStack(spacing: 2) {
          ForEach(slashMatches) { command in
            slashCommandRow(command)
          }
        }
        .padding(6)
        .onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          slashMenuContentHeight = $0
        }
      }
      .frame(height: slashPaletteHeight)
      .clipShape(cardStyle.shape)
      .composerGlassSurface(
        shape: cardStyle.shape,
        id: .commandPalette,
        in: glassNamespace
      )
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Commands and skills")
      .accessibilityHint("Double tap an item to insert or run it")
    }
  }

  private func slashCommandRow(_ command: ComposerSlashItem) -> some View {
    Button {
      acceptSlashCommand(command)
    } label: {
      HStack(spacing: 10) {
        Text(command.title)
          .fontWeight(.medium)
          .lineLimit(1)
          .layoutPriority(1)
        Text(command.description)
          .lineLimit(1)
          .foregroundStyle(.secondary)
        Spacer(minLength: 0)
        if let source = command.source {
          Text(source.paletteLabel)
            .lineLimit(1)
            .foregroundStyle(.tertiary)
            .layoutPriority(1)
        }
      }
      .font(.callout)
      .padding(.horizontal, 12)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .pointerHighlight(RoundedRectangle(cornerRadius: 12))
    .accessibilityLabel(
      [command.title, command.description, command.source?.paletteLabel ?? ""]
        .filter { !$0.isEmpty }
        .joined(separator: ", ")
    )
  }

  func submitOrAcceptSlashCommand() {
    guard !isLoadingSlashCommands else { return }
    if let command = slashMatches.first {
      acceptSlashCommand(command)
    } else {
      submitComposer()
    }
  }

  func acceptSlashCommand(_ command: ComposerSlashItem) {
    guard let range = slashToken?.range else { return }
    let replacement = command.action == nil ? "\(command.title) " : ""
    let edit = TranscriptQuotedPromptEdit(range: range, replacement: TranscriptQuotedPrompt(text: replacement))
    pendingTextEdit = edit
    draft = edit.applied(to: draft)
    controller.composerPrompt = draft
    selection = NSRange(location: range.location + (replacement as NSString).length, length: 0)
    command.action?()
  }

  private var isSideChat: Bool {
    controller.serverSession.map { environment.workspaces.isSideChat($0.id) } ?? false
  }
}
