import AVFoundation

/// Wright's voice without a microphone, for a muted talk (D310). It has a sound engine with an output only: this file never names
/// the input, because asking an engine for it is what opens the microphone (`Microphone.swift` is the one place that does).
final class Speaker: @unchecked Sendable {
  private let engine = AVAudioEngine(), lost: () -> Void
  private var watch: NSObjectProtocol?

  /// Plays what `mouth` says from now on, on the Mac's sound output. `lost`: it can't any more.
  init?(_ mouth: Mouth, lost: @escaping () -> Void) {
    self.lost = lost
    let voice = mouth.source()
    do {
      try step {
        engine.attach(voice)
        engine.connect(voice, to: engine.mainMixerNode, format: Mouth.format)
        engine.prepare()
        try engine.start()
      }
    } catch { return nil }
    // macOS stops an engine when the output changes; it can usually start again as it is.
    watch = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in self?.changed() }
  }
  private func changed() {
    guard !engine.isRunning else { return }
    do { try step { engine.prepare(); try engine.start() } } catch { lost() }
  }
}
