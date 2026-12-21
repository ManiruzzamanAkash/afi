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

    init(recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
    }

    func start() {
        guard !running else { return }
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else {
            emit(["t": "error", "msg": "No microphone found."])
            return
        }
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self = self else { return }
            self.request?.append(buffer)
            // Track the loudest sample, reported every few seconds so problems can be diagnosed.
            if let ch = buffer.floatChannelData?[0] {
                for i in 0..<Int(buffer.frameLength) { self.peak = max(self.peak, abs(ch[i])) }
            }
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            emit(["t": "error", "msg": "Couldn't start the microphone: \(error.localizedDescription)"])
            return
        }
        running = true
        newTask()
        emit(["t": "ready", "onDevice": String(recognizer.supportsOnDeviceRecognition), "device": format.description])
        levelTimer?.invalidate()
        levelTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            guard let self = self else { return }
            emit(["t": "level", "peak": String(format: "%.4f", self.peak)])
            self.peak = 0
        }
    }

    func stop() {
        guard running else { return }
        running = false
        restartTimer?.invalidate()
        levelTimer?.invalidate()
        endTask()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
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
            switch cmd {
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
