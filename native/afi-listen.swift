// afi-listen: streams what the microphone hears as text, for Afi's "Hey Afi" wake word.
// Uses Apple's on-device speech recognizer when available; audio never leaves the Mac.
//
// stdout, one JSON object per line:
//   {"t":"ready"}                       listening started
//   {"t":"partial","text":"hey afi"}    the running transcript of the current utterance
//   {"t":"error","msg":"..."}           something went wrong (permissions, no mic, ...)
// stdin, one command per line:
//   restart   start a fresh transcript
//   pause     stop listening (e.g. while Afi is talking, so it doesn't hear itself)
//   resume    start listening again with a fresh transcript
//   speak {"voice":"Samantha","text":"..."}   say text; emits {"t":"spoken"} when done
//   hush      stop speaking now
//
// Afi speaks through this same audio engine with Apple's voice processing (echo
// cancellation) on, so the microphone hears the user rather than Afi's own voice.
// That's what lets "stop" or "got it" cut Afi off mid-sentence.
import AVFoundation
import Foundation
import Speech

func emit(_ obj: [String: String]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let line = String(data: data, encoding: .utf8) {
        print(line)
        fflush(stdout)
    }
}

final class Listener {
    private let engine = AVAudioEngine()
    private let recognizer: SFSpeechRecognizer
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var generation = 0
    private var running = false
    private var restartTimer: Timer?
    private var onDevice = true
    private var consecutiveErrors = 0
    private var peak: Float = 0
    private var levelTimer: Timer?
    private let player = AVAudioPlayerNode()
    private let synth = AVSpeechSynthesizer()
    private var speakGen = 0
    private var playerFormat: AVAudioFormat?
    // Watchdog: when macOS's audio service restarts (coreaudiod), or the mic changes, the
    // engine keeps running but hears nothing but zeros, forever. Real microphones always
    // pick up a little noise, so long exact silence or no audio at all means the mic is
    // gone. Then this helper exits and Afi starts a fresh one.
    private var lastBuffer = Date()
    private var silentSince: Date?
    private var engineTouched = Date()
    private let fakeSilence = ProcessInfo.processInfo.environment["AFI_LISTEN_FAKE_SILENCE"] == "1"

    init(recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
        engine.attach(player)
        _ = engine.mainMixerNode // voice processing needs the output side too
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.configurationChanged()
        }
    }

    /// The input or output device changed under the engine (a headset, the default mic, or
    /// the audio service restarting). Start the engine again on whatever is there now.
    private func configurationChanged() {
        guard running, !synth.isSpeaking, Date().timeIntervalSince(engineTouched) > 1 else { return }
        emit(["t": "recognizer", "msg": "Audio devices changed; restarting the microphone."])
        player.stop()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        playerFormat = nil
        if startEngine() == nil { giveUp("The microphone couldn't restart after an audio change.") }
        restart()
    }

    private func giveUp(_ why: String) {
        emit(["t": "recognizer", "msg": "\(why) Starting the listener again."])
        exit(3)
    }

    private func checkAlive() {
        guard running else { return }
        let now = Date()
        if now.timeIntervalSince(engineTouched) < 3 { return } // just (re)started
        if now.timeIntervalSince(lastBuffer) > 10 { giveUp("No sound from the microphone for 10 seconds.") }
        if peak == 0 {
            if silentSince == nil { silentSince = now }
            if now.timeIntervalSince(silentSince!) > 15 { giveUp("The microphone has been completely silent for 15 seconds.") }
        } else {
            silentSince = nil
        }
    }

    func start() {
        guard !running else { return }
        guard let format = startEngine() else { return }
        running = true
        newTask()
        emit(["t": "ready", "onDevice": String(recognizer.supportsOnDeviceRecognition), "device": format.description,
              "echoCancel": String(engine.inputNode.isVoiceProcessingEnabled)])
        levelTimer?.invalidate()
        levelTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            emit(["t": "level", "peak": String(format: "%.4f", self.peak)])
            self.checkAlive()
            self.peak = 0
        }
    }

    /// Voice processing (echo cancellation) is only on while Afi itself is talking.
    /// Left on, macOS applies it to the whole mic, so people on Zoom or Meet heard
    /// the user much quieter, and other apps' sound was turned down.
    private func setVoiceProcessing(_ on: Bool) {
        let input = engine.inputNode
        guard input.isVoiceProcessingEnabled != on else { return }
        engineTouched = Date()
        let wasRunning = running
        if wasRunning {
            player.stop()
            engine.stop()
            input.removeTap(onBus: 0)
        }
        do {
            try input.setVoiceProcessingEnabled(on)
            if on, #available(macOS 14.0, *) {
                input.voiceProcessingOtherAudioDuckingConfiguration =
                    AVAudioVoiceProcessingOtherAudioDuckingConfiguration(enableAdvancedDucking: false, duckingLevel: .min)
            }
        } catch {
            emit(["t": "recognizer", "msg": "Echo cancellation unavailable: \(error.localizedDescription)"])
        }
        playerFormat = nil // the output graph changes; reconnect the player on next use
        if wasRunning { _ = startEngine() }
        emit(["t": "echo", "on": String(input.isVoiceProcessingEnabled)])
    }

    /// Install the mic tap and start the engine; returns the input format.
    private func startEngine() -> AVAudioFormat? {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else {
            emit(["t": "error", "msg": "No microphone found."])
            return nil
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self = self else { return }
            if self.fakeSilence { buffer.floatChannelData.map { $0[0].update(repeating: 0, count: Int(buffer.frameLength)) } }
            DispatchQueue.main.async { self.lastBuffer = Date() }
            // With voice processing on, the input can have many channels; the cleaned-up
            // voice is channel 0, and the recognizer wants mono.
            self.request?.append(self.mono(buffer) ?? buffer)
            // Track the loudest sample, reported every few seconds so problems can be diagnosed.
            if let ch = buffer.floatChannelData?[0] {
                for i in 0..<Int(buffer.frameLength) { self.peak = max(self.peak, abs(ch[i])) }
            }
        }
        engineTouched = Date()
        lastBuffer = Date()
        silentSince = nil
        engine.prepare()
        do {
            try engine.start()
        } catch {
            emit(["t": "error", "msg": "Couldn't start the microphone: \(error.localizedDescription)"])
            return nil
        }
        return format
    }

    func stop() {
        guard running else { return }
        hush()
        running = false
        restartTimer?.invalidate()
        levelTimer?.invalidate()
        endTask()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
    }

    private func mono(_ buf: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard buf.format.channelCount > 1, let src = buf.floatChannelData?[0],
              let fmt = AVAudioFormat(standardFormatWithSampleRate: buf.format.sampleRate, channels: 1),
              let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: buf.frameLength),
              let dst = out.floatChannelData?[0] else { return nil }
        out.frameLength = buf.frameLength
        dst.update(from: src, count: Int(buf.frameLength))
        return out
    }

    // MARK: speaking

    func speak(voice: String, text: String) {
        hush(keepEchoCancel: true)
        if !running { start() }
        setVoiceProcessing(true)
        speakGen += 1
        let gen = speakGen
        let utterance = AVSpeechUtterance(string: text)
        if let v = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.name == voice || $0.identifier == voice }) {
            utterance.voice = v
        }
        var pending = 0
        var written = false
        synth.write(utterance) { [weak self] buffer in
            guard let pcm = buffer as? AVAudioPCMBuffer else { return }
            DispatchQueue.main.async {
                guard let self = self, gen == self.speakGen else { return }
                if pcm.frameLength == 0 {
                    written = true
                    if pending == 0 { self.finished(gen) }
                    return
                }
                guard let floatBuf = self.toFloat(pcm) else { return }
                if self.playerFormat != floatBuf.format {
                    self.player.stop()
                    self.engine.disconnectNodeOutput(self.player)
                    self.engine.connect(self.player, to: self.engine.mainMixerNode, format: floatBuf.format)
                    self.playerFormat = floatBuf.format
                }
                pending += 1
                self.player.scheduleBuffer(floatBuf) {
                    DispatchQueue.main.async {
                        pending -= 1
                        if written && pending == 0 { self.finished(gen) }
                    }
                }
                if !self.player.isPlaying { self.player.play() }
            }
        }
    }

    func hush(keepEchoCancel: Bool = false) {
        speakGen += 1
        synth.stopSpeaking(at: .immediate)
        player.stop()
        if !keepEchoCancel { setVoiceProcessing(false) }
    }

    private func finished(_ gen: Int) {
        guard gen == speakGen else { return }
        setVoiceProcessing(false)
        emit(["t": "spoken"])
    }

    /// The synthesizer often produces 16-bit samples; the player node wants Float32.
    private func toFloat(_ buf: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buf.format.commonFormat == .pcmFormatFloat32 && !buf.format.isInterleaved { return buf }
        guard let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: buf.format.sampleRate,
                                      channels: buf.format.channelCount, interleaved: false),
              let conv = AVAudioConverter(from: buf.format, to: fmt),
              let out = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: buf.frameLength) else { return nil }
        do { try conv.convert(to: out, from: buf) } catch { return nil }
        return out
    }

    func restart() {
        guard running else { return }
        endTask()
        newTask()
    }

    private func endTask() {
        generation += 1
        task?.cancel()
        request?.endAudio()
        task = nil
        request = nil
    }

    private func newTask() {
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        // Teach the recognizer the wake word; "Afi" isn't a dictionary word.
        req.contextualStrings = ["Hey Afi", "Afi", "Hi Afi"]
        if onDevice && recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        let gen = generation
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self, gen == self.generation else { return }
            if let result = result {
                self.consecutiveErrors = 0
                emit(["t": "partial", "text": result.bestTranscription.formattedString])
                if result.isFinal { self.restart() }
            } else if let error = error {
                let ns = error as NSError
                self.consecutiveErrors += 1
                emit(["t": "recognizer", "msg": "\(ns.domain) \(ns.code): \(ns.localizedDescription)", "onDevice": String(self.onDevice)])
                // If on-device recognition keeps failing (e.g. its model isn't downloaded), use Apple's server instead.
                if self.consecutiveErrors >= 3 && self.onDevice { self.onDevice = false }
                // Tasks end on long silence or errors; start another, backing off if errors repeat.
                let delay = min(5.0, 0.3 * Double(self.consecutiveErrors))
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { self.restart() }
            }
        }
        // Recognition tasks have a time limit; keep them short so listening never stops.
        restartTimer?.invalidate()
        restartTimer = Timer.scheduledTimer(withTimeInterval: 50, repeats: false) { [weak self] _ in self?.restart() }
    }
}

func authorize() -> Bool {
    let sem = DispatchSemaphore(value: 0)
    var speechOK = SFSpeechRecognizer.authorizationStatus() == .authorized
    if SFSpeechRecognizer.authorizationStatus() == .notDetermined {
        SFSpeechRecognizer.requestAuthorization { s in speechOK = (s == .authorized); sem.signal() }
        sem.wait()
    }
    if !speechOK {
        emit(["t": "error", "msg": "Speech Recognition is off for Afi. Turn it on in System Settings > Privacy & Security > Speech Recognition."])
        return false
    }
    var micOK = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
    if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
        AVCaptureDevice.requestAccess(for: .audio) { ok in micOK = ok; sem.signal() }
        sem.wait()
    }
    if !micOK {
        emit(["t": "error", "msg": "Microphone access is off for Afi. Turn it on in System Settings > Privacy & Security > Microphone."])
        return false
    }
    return true
}

guard authorize() else { exit(1) }

let localeArg = CommandLine.arguments.count >= 2 ? CommandLine.arguments[1] : "en-US"
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeArg)) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else {
    emit(["t": "error", "msg": "Speech recognition isn't available for this language."])
    exit(1)
}

let listener = Listener(recognizer: recognizer)
listener.start()

// Read commands from stdin on a background thread; act on the main thread.
DispatchQueue.global().async {
    while let line = readLine() {
        let cmd = line.trimmingCharacters(in: .whitespaces)
        DispatchQueue.main.async {
            if cmd.hasPrefix("speak "),
               let data = cmd.dropFirst(6).data(using: .utf8),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
                listener.speak(voice: obj["voice"] ?? "", text: obj["text"] ?? "")
                return
            }
            switch cmd {
            case "hush": listener.hush()
            case "restart": listener.restart()
            case "pause": listener.stop()
            case "resume": listener.start()
            default: break
            }
        }
    }
    // Afi quit: stop too.
    exit(0)
}

RunLoop.main.run()
