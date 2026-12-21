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
            self?.request?.append(buffer)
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
        emit(["t": "ready"])
    }

    func stop() {
        guard running else { return }
        running = false
        restartTimer?.invalidate()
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
        if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        request = req
        let gen = generation
        task = recognizer.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self, gen == self.generation else { return }
            if let result = result {
                emit(["t": "partial", "text": result.bestTranscription.formattedString])
                if result.isFinal { self.restart() }
            } else if error != nil {
                // Tasks end on long silence or errors; just start another.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.restart() }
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
