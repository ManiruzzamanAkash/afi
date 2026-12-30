// afi-listen.exe: streams what the microphone hears as text, for Afi's "Hey Afi" wake word,
// and speaks Afi's replies. The Windows twin of native/afi-listen.swift, same protocol.
//
// stdout, one JSON object per line:
//   {"t":"ready"}                       listening started
//   {"t":"partial","text":"hey afi"}    the running transcript since the last restart
//   {"t":"spoken"}                      finished speaking
//   {"t":"recognizer","msg":"..."}      a recoverable recognizer problem (logged)
//   {"t":"error","msg":"..."}           something went wrong (no mic, speech off, ...)
// stdin, one command per line:
//   restart | pause | resume | speak {"voice":"...","text":"..."} | hush
//
// Other modes:
//   afi-listen.exe --voices            print the installed voices, one per line
//   afi-listen.exe --file <wav>        transcribe a recording (push to talk) and print it
//
// Recognition uses Windows' speech recognizer (WinRT) for live partial results. When it
// can't run (online speech recognition turned off in Settings), it falls back to the
// offline desktop recognizer (System.Speech).
using System.Globalization;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Text.Json;
using Windows.Media.SpeechRecognition;
using WinRecognizer = Windows.Media.SpeechRecognition.SpeechRecognizer;

namespace AfiListen;

static class Out
{
    static readonly object Gate = new();
    public static void Emit(Dictionary<string, string> obj)
    {
        lock (Gate)
        {
            Console.Out.WriteLine(JsonSerializer.Serialize(obj));
            Console.Out.Flush();
        }
    }
    public static void Emit(string t, string? key = null, string? value = null)
    {
        var d = new Dictionary<string, string> { ["t"] = t };
        if (key != null && value != null) d[key] = value;
        Emit(d);
    }
}

/// <summary>Something that hears. Both engines keep "committed" text plus the current hypothesis.</summary>
interface IHearing : IDisposable
{
    Task StartAsync();
    Task StopAsync();
    void Reset();
}

/// <summary>Builds the running transcript: finished phrases plus the phrase being heard now.</summary>
sealed class Transcript
{
    readonly object gate = new();
    string committed = "";
    public string Partial(string hypothesis)
    {
        lock (gate) return Join(committed, hypothesis);
    }
    public string Commit(string phrase)
    {
        lock (gate)
        {
            committed = Join(committed, phrase);
            // Keep it bounded; the wake machine restarts long transcripts anyway.
            if (committed.Length > 600) committed = committed[^300..];
            return committed;
        }
    }
    public void Clear()
    {
        lock (gate) committed = "";
    }
    static string Join(string a, string b) => string.IsNullOrWhiteSpace(a) ? b.Trim() : string.IsNullOrWhiteSpace(b) ? a.Trim() : $"{a.Trim()} {b.Trim()}";
}

/// <summary>Windows 10/11 speech recognizer: continuous dictation with live hypotheses.</summary>
sealed class WinRtHearing : IHearing
{
    readonly Transcript transcript = new();
    WinRecognizer? recognizer;
    bool running;

    public async Task StartAsync()
    {
        if (running) return;
        recognizer?.Dispose();
        recognizer = new WinRecognizer(new Windows.Globalization.Language("en-US"));
        recognizer.Constraints.Add(new SpeechRecognitionTopicConstraint(SpeechRecognitionScenario.Dictation, "dictation"));
        // Long silences are normal while waiting for "Hey Afi".
        recognizer.Timeouts.InitialSilenceTimeout = TimeSpan.FromDays(1);
        recognizer.Timeouts.EndSilenceTimeout = TimeSpan.FromMilliseconds(800);
        recognizer.ContinuousRecognitionSession.AutoStopSilenceTimeout = TimeSpan.FromDays(1);
        var compiled = await recognizer.CompileConstraintsAsync();
        if (compiled.Status != SpeechRecognitionResultStatus.Success)
            throw new InvalidOperationException($"compile: {compiled.Status}");
        recognizer.HypothesisGenerated += (_, e) => Out.Emit("partial", "text", transcript.Partial(e.Hypothesis.Text));
        recognizer.ContinuousRecognitionSession.ResultGenerated += (_, e) =>
        {
            if (e.Result.Status == SpeechRecognitionResultStatus.Success && !string.IsNullOrWhiteSpace(e.Result.Text))
                Out.Emit("partial", "text", transcript.Commit(e.Result.Text));
        };
        recognizer.ContinuousRecognitionSession.Completed += async (_, e) =>
        {
            // Sessions end on errors or timeouts; keep listening.
            if (!running) return;
            Out.Emit("recognizer", "msg", $"session ended: {e.Status}");
            running = false;
            await Task.Delay(500);
            try { await StartAsync(); } catch (Exception ex) { Out.Emit("recognizer", "msg", ex.Message); }
        };
        await recognizer.ContinuousRecognitionSession.StartAsync();
        running = true;
    }

    public async Task StopAsync()
    {
        if (!running || recognizer == null) return;
        running = false;
        try { await recognizer.ContinuousRecognitionSession.CancelAsync(); } catch { /* already stopped */ }
    }

    public void Reset() => transcript.Clear();

    public void Dispose() => recognizer?.Dispose();
}

/// <summary>The offline desktop recognizer (SAPI). Rougher, but needs no online setting.</summary>
sealed class SapiHearing : IHearing
{
    readonly Transcript transcript = new();
    readonly SpeechRecognitionEngine engine;
    bool running;

    public SapiHearing()
    {
        var culture = SpeechRecognitionEngine.InstalledRecognizers().FirstOrDefault(r => r.Culture.Name.StartsWith("en"))?.Culture
                      ?? SpeechRecognitionEngine.InstalledRecognizers().FirstOrDefault()?.Culture
                      ?? throw new InvalidOperationException("No speech recognizer is installed. Add one in Settings > Time & language > Speech.");
        engine = new SpeechRecognitionEngine(culture);
        var wake = new Choices("hey afi", "hi afi", "afi", "okay afi");
        engine.LoadGrammar(new Grammar(new GrammarBuilder(wake)) { Name = "wake", Weight = 1f, Priority = 1 });
        engine.LoadGrammar(new DictationGrammar { Name = "dictation" });
        engine.SetInputToDefaultAudioDevice();
        engine.SpeechHypothesized += (_, e) => Out.Emit("partial", "text", transcript.Partial(e.Result.Text));
        engine.SpeechRecognized += (_, e) => Out.Emit("partial", "text", transcript.Commit(e.Result.Text));
    }

    public Task StartAsync()
    {
        if (!running) engine.RecognizeAsync(RecognizeMode.Multiple);
        running = true;
        return Task.CompletedTask;
    }

    public Task StopAsync()
    {
        if (running) engine.RecognizeAsyncCancel();
        running = false;
        return Task.CompletedTask;
    }

    public void Reset() => transcript.Clear();

    public void Dispose() => engine.Dispose();
}

sealed class Voice : IDisposable
{
    readonly SpeechSynthesizer synth = new();
    int gen;

    public Voice()
    {
        synth.SetOutputToDefaultAudioDevice();
        synth.SpeakCompleted += (_, e) =>
        {
            if (!e.Cancelled && (int)e.UserState! == gen) Out.Emit("spoken");
        };
    }

    public static IEnumerable<string> Names()
    {
        using var s = new SpeechSynthesizer();
        return s.GetInstalledVoices().Where(v => v.Enabled).Select(v => $"{v.VoiceInfo.Name}\t{v.VoiceInfo.Culture?.Name}\t{v.VoiceInfo.Gender}").ToList();
    }

    public void Speak(string voice, string text)
    {
        Hush();
        var match = synth.GetInstalledVoices().FirstOrDefault(v => v.Enabled && v.VoiceInfo.Name.Equals(voice, StringComparison.OrdinalIgnoreCase));
        if (match != null) synth.SelectVoice(match.VoiceInfo.Name);
        var p = new Prompt(text);
        var mine = ++gen;
        synth.SpeakCompleted += Once;
        synth.SpeakAsync(p);
        void Once(object? _, SpeakCompletedEventArgs e)
        {
            if (e.Prompt != p) return;
            synth.SpeakCompleted -= Once;
            if (!e.Cancelled && mine == gen) Out.Emit("spoken");
        }
    }

    public bool Speaking => synth.State == SynthesizerState.Speaking;

    public void Hush()
    {
        gen++;
        synth.SpeakAsyncCancelAll();
    }

    public void Dispose() => synth.Dispose();
}

static class Program
{
    static async Task<int> Main(string[] args)
    {
        Console.OutputEncoding = System.Text.Encoding.UTF8;
        if (args.Length >= 1 && args[0] == "--voices")
        {
            foreach (var v in Voice.Names()) Console.WriteLine(v);
            return 0;
        }
        if (args.Length >= 2 && args[0] == "--file") return TranscribeFile(args[1]);
        if (args.Length >= 2 && args[0] == "--say")
        {
            // Speak once and exit; used by tests and as a check that voices work.
            using var once = new Voice();
            Console.SetOut(new StringWriter()); // the "spoken" event isn't wanted here
            once.Speak(args.Length >= 3 ? args[2] : "", args[1]);
            await Task.Delay(100);
            while (once.Speaking) await Task.Delay(100);
            return 0;
        }

        IHearing hearing;
        var engine = "winrt";
        try
        {
            hearing = new WinRtHearing();
            await hearing.StartAsync();
        }
        catch (Exception ex)
        {
            // 0x80045509: "online speech recognition" is off in Windows privacy settings.
            Out.Emit("recognizer", "msg", $"Windows speech recognizer unavailable ({ex.Message}); using the offline recognizer. For better accuracy turn on Settings > Privacy & security > Speech > Online speech recognition.");
            try
            {
                hearing = new SapiHearing();
                await hearing.StartAsync();
                engine = "sapi";
            }
            catch (Exception ex2)
            {
                Out.Emit("error", "msg", $"Couldn't start listening: {ex2.Message.TrimEnd('.')}. Check that a microphone is connected and that Afi may use it in Settings > Privacy & security > Microphone.");
                return 1;
            }
        }

        using var voice = new Voice();
        Out.Emit(new Dictionary<string, string> { ["t"] = "ready", ["engine"] = engine, ["echoCancel"] = "false" });

        // Commands arrive on stdin; when Afi quits, stdin closes and so do we.
        string? line;
        while ((line = await Console.In.ReadLineAsync()) != null)
        {
            var cmd = line.Trim();
            try
            {
                if (cmd.StartsWith("speak "))
                {
                    var obj = JsonSerializer.Deserialize<Dictionary<string, string>>(cmd[6..]) ?? new();
                    voice.Speak(obj.GetValueOrDefault("voice", ""), obj.GetValueOrDefault("text", ""));
                    continue;
                }
                switch (cmd)
                {
                    case "hush": voice.Hush(); break;
                    case "restart": hearing.Reset(); break;
                    case "pause": voice.Hush(); await hearing.StopAsync(); break;
                    case "resume": hearing.Reset(); await hearing.StartAsync(); break;
                }
            }
            catch (Exception ex)
            {
                Out.Emit("recognizer", "msg", $"{cmd}: {ex.Message}");
            }
        }
        await hearing.StopAsync();
        hearing.Dispose();
        return 0;
    }

    static int TranscribeFile(string wav)
    {
        try
        {
            var culture = SpeechRecognitionEngine.InstalledRecognizers().FirstOrDefault(r => r.Culture.Name.StartsWith("en"))?.Culture ?? CultureInfo.CurrentCulture;
            using var engine = new SpeechRecognitionEngine(culture);
            engine.LoadGrammar(new DictationGrammar());
            engine.SetInputToWaveFile(wav);
            var parts = new List<string>();
            RecognitionResult? r;
            while ((r = engine.Recognize()) != null) parts.Add(r.Text);
            Console.WriteLine(string.Join(" ", parts).Trim());
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Speech recognition failed: {ex.Message}");
            return 1;
        }
    }
}
