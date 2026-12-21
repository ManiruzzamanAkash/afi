// afi-speech: transcribe a WAV file with Apple's built-in speech recognizer.
// Usage: afi-speech <file.wav> [locale]   Prints the text on stdout.
// Runs on-device when the Mac supports it, so audio stays local.
import Foundation
import Speech

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 2 else { fail("usage: afi-speech <file.wav> [locale]") }
let url = URL(fileURLWithPath: args[1])
let locale = args.count >= 3 ? Locale(identifier: args[2]) : Locale.current

let auth = DispatchSemaphore(value: 0)
var status = SFSpeechRecognizer.authorizationStatus()
if status == .notDetermined {
    SFSpeechRecognizer.requestAuthorization { s in status = s; auth.signal() }
    auth.wait()
}
guard status == .authorized else {
    fail("Speech Recognition is not allowed. Turn it on for Afi in System Settings > Privacy & Security > Speech Recognition.")
}

guard let recognizer = SFSpeechRecognizer(locale: locale) ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")),
      recognizer.isAvailable else { fail("Speech recognizer unavailable for this language.") }

let request = SFSpeechURLRecognitionRequest(url: url)
request.shouldReportPartialResults = false
if recognizer.supportsOnDeviceRecognition { request.requiresOnDeviceRecognition = true }

var finished = false
recognizer.recognitionTask(with: request) { result, error in
    if let result = result, result.isFinal {
        print(result.bestTranscription.formattedString)
        finished = true
        exit(0)
    }
    if let error = error {
        let ns = error as NSError
        // "No speech detected" is an empty result, not a failure.
        if ns.code == 1110 { print(""); exit(0) }
        fail("Recognition failed: \(error.localizedDescription)")
    }
}

let deadline = Date().addingTimeInterval(60)
while !finished && Date() < deadline {
    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
}
fail("Recognition timed out.")
