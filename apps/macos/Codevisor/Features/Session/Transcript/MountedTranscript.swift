struct MountedTranscript {
  private var surface: ObjectIdentifier?

  func shows(_ surface: TranscriptPresentationSurface) -> Bool {
    surface.presentation.isInitialTranscriptReady || self.surface == ObjectIdentifier(surface)
  }

  mutating func mount(_ surface: TranscriptPresentationSurface) {
    self.surface = ObjectIdentifier(surface)
  }
}
