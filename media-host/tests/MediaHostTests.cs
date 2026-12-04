// Compile alongside the production MediaHost.cs, without WinRT references.
// Only the Windows API boundary is replaced; Respond and session selection run unchanged.
using System;
using System.Collections.Generic;
using System.Reflection;
using System.Web.Script.Serialization;
using Windows.Media.Control;

class MediaHostTests
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly GlobalSystemMediaTransportControlsSessionManager Manager =
        GlobalSystemMediaTransportControlsSessionManager.Instance;
    static GlobalSystemMediaTransportControlsSession Chrome, Spotify;

    static Dictionary<string, object> Request(string action, int generation, string pin, string handle)
    {
        var request = new Dictionary<string, object> {
            { "action", action }, { "generation", generation }, { "pin", pin }, { "handle", handle }
        };
        var response = typeof(MediaHost).GetMethod("Respond", BindingFlags.NonPublic | BindingFlags.Static)
            .Invoke(null, new object[] { request });
        return Json.Deserialize<Dictionary<string, object>>(Json.Serialize(response));
    }

    static Dictionary<string, object> Read() { return Request("read", 0, "", ""); }
    static Dictionary<string, object> Command(string action, Dictionary<string, object> shown)
    {
        return Request(action, Convert.ToInt32(shown["generation"]), "", "");
    }
    static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
    static void SameSource(Dictionary<string, object> before, Dictionary<string, object> after)
    {
        Check((string)before["sourceId"] == (string)after["sourceId"], "Source changed");
        Check((int)before["generation"] == (int)after["generation"], "Generation changed");
    }

    static void Run(string scenario)
    {
        Chrome = new GlobalSystemMediaTransportControlsSession("Chrome", "Browser track");
        Spotify = new GlobalSystemMediaTransportControlsSession("Spotify", "Spotify track");
        if (scenario == "same-app") Spotify.SourceAppUserModelId = "Chrome";
        Manager.Sessions.Add(Chrome);
        Manager.Sessions.Add(Spotify);
        Manager.Current = Chrome;
        var shown = Read();
        if (scenario == "resume") {
            var paused = Command("pause", shown);
            Check((bool)paused["accepted"] && !(bool)paused["playing"], "Pause failed");
            SameSource(shown, Read());
            Manager.Current = Spotify;
            for (int i = 0; i < 3; i++) SameSource(shown, Read());
            SameSource(shown, Command("play", paused));
            Check(Chrome.Playing && Spotify.Playing, "Resumed the wrong player");
        } else if (scenario == "closed") {
            Command("pause", shown);
            Manager.Sessions.Remove(Chrome);
            // Replace the session before the next poll: app id alone cannot identify the hold.
            Manager.Sessions.Add(new GlobalSystemMediaTransportControlsSession("Chrome", "New browser track") { Playing = false });
            Manager.Current = Spotify;
            var next = Read();
            Check((string)next["title"] == "Spotify track", "No fallback after close");
            Check((int)next["generation"] != (int)shown["generation"], "Stale generation after close");
            Check((string)Read()["title"] == "Spotify track", "Retained a replacement session");
        } else if (scenario == "empty") {
            Command("pause", shown);
            Manager.Sessions.Clear();
            Manager.Current = null;
            Check((string)Read()["status"] == "idle", "Closed sessions remain active");
            Manager.Sessions.Add(Spotify);
            Check((string)Read()["title"] == "Spotify track", "No fallback from empty list");
        } else if (scenario == "rejected" || scenario == "disabled") {
            Chrome.AcceptPause = scenario != "rejected";
            Chrome.Controls.IsPauseEnabled = scenario != "disabled";
            Check(!(bool)Command("pause", shown)["accepted"], "Rejected pause accepted");
            Chrome.Playing = false;
            Manager.Current = Spotify;
            Check((string)Read()["title"] == "Spotify track", "Failed pause retained source");
        } else if (scenario == "stale") {
            Request("pause", -1, "", "");
            Check(Chrome.Playing, "Stale command executed");
            Chrome.Playing = false;
            Manager.Current = Spotify;
            Check((string)Read()["title"] == "Spotify track", "Stale pause retained source");
        } else if (scenario == "explicit") {
            Command("pause", shown);
            var selected = Request("read", 0, "Spotify", "");
            Check((string)selected["title"] == "Spotify track", "Explicit selection ignored");
            Request("pause", (int)selected["generation"], "Spotify", (string)selected["sourceId"]);
            var paused = Request("read", 0, "Spotify", (string)selected["sourceId"]);
            Check(!(bool)paused["playing"], "Explicit source did not pause");
            Request("play", (int)paused["generation"], "Spotify", (string)paused["sourceId"]);
            Check(Spotify.Playing, "Explicit source did not resume");
            Manager.Current = Spotify;
            Check((string)Read()["title"] == "Spotify track", "Auto restored an old hold after explicit selection");
        } else if (scenario == "same-app") {
            Command("pause", shown);
            Manager.Current = Spotify;
            SameSource(shown, Read());
            Command("play", shown);
            Check(Chrome.Playing, "Resumed another session of the same application");
        } else if (scenario == "external") {
            Chrome.Playing = false;
            Check((string)Read()["title"] == "Spotify track", "Auto no longer follows external playback");
        } else throw new Exception("Unknown scenario: " + scenario);
    }

    static int Main(string[] args)
    {
        try { Run(args[0]); Console.WriteLine("PASS " + args[0]); return 0; }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}

namespace Windows.Foundation
{
    enum AsyncStatus { Started, Completed }
    interface IAsyncOperation<T> { AsyncStatus Status { get; } T GetResults(); void Cancel(); void Close(); }
    class Completed<T> : IAsyncOperation<T>
    {
        readonly T value;
        public Completed(T value) { this.value = value; }
        public AsyncStatus Status { get { return AsyncStatus.Completed; } }
        public T GetResults() { return value; }
        public void Cancel() { }
        public void Close() { }
    }
}

namespace Windows.Storage.Streams
{
    class RandomAccessStream : IDisposable
    {
        public ulong Size { get { return 0; } }
        public object GetInputStreamAt(ulong position) { return null; }
        public void Dispose() { }
    }
    class Thumbnail
    {
        public Windows.Foundation.IAsyncOperation<RandomAccessStream> OpenReadAsync()
        { return new Windows.Foundation.Completed<RandomAccessStream>(new RandomAccessStream()); }
    }
    class DataReader : IDisposable
    {
        public DataReader(object stream) { }
        public Windows.Foundation.IAsyncOperation<uint> LoadAsync(uint size)
        { return new Windows.Foundation.Completed<uint>(size); }
        public void ReadBytes(byte[] bytes) { }
        public void Dispose() { }
    }
}

namespace Windows.Media.Control
{
    enum GlobalSystemMediaTransportControlsSessionPlaybackStatus { Playing, Paused }
    class PlaybackControls
    {
        public bool IsPlayEnabled = true, IsPauseEnabled = true, IsNextEnabled = true,
            IsPreviousEnabled = true, IsPlaybackPositionEnabled;
    }
    class PlaybackInfo
    {
        public GlobalSystemMediaTransportControlsSessionPlaybackStatus PlaybackStatus;
        public PlaybackControls Controls;
        public double? PlaybackRate;
    }
    class GlobalSystemMediaTransportControlsSessionMediaProperties
    {
        public string Title, Artist = "Test artist", AlbumTitle = "Test album";
        public Windows.Storage.Streams.Thumbnail Thumbnail { get { return null; } }
    }
    class GlobalSystemMediaTransportControlsSessionTimelineProperties
    {
        public TimeSpan StartTime, EndTime, MinSeekTime, MaxSeekTime, Position;
        public DateTimeOffset LastUpdatedTime;
    }
    class GlobalSystemMediaTransportControlsSession
    {
        public string SourceAppUserModelId;
        public bool Playing = true, AcceptPause = true;
        public PlaybackControls Controls = new PlaybackControls();
        readonly string title;
        public GlobalSystemMediaTransportControlsSession(string app, string title)
        { SourceAppUserModelId = app; this.title = title; }
        public PlaybackInfo GetPlaybackInfo()
        {
            return new PlaybackInfo { Controls = Controls, PlaybackStatus = Playing
                ? GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing
                : GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused };
        }
        public Windows.Foundation.IAsyncOperation<GlobalSystemMediaTransportControlsSessionMediaProperties> TryGetMediaPropertiesAsync()
        {
            return new Windows.Foundation.Completed<GlobalSystemMediaTransportControlsSessionMediaProperties>(
                new GlobalSystemMediaTransportControlsSessionMediaProperties { Title = title });
        }
        public GlobalSystemMediaTransportControlsSessionTimelineProperties GetTimelineProperties() { return null; }
        public Windows.Foundation.IAsyncOperation<bool> TryPlayAsync()
        { Playing = true; return new Windows.Foundation.Completed<bool>(true); }
        public Windows.Foundation.IAsyncOperation<bool> TryPauseAsync()
        { if (AcceptPause) Playing = false; return new Windows.Foundation.Completed<bool>(AcceptPause); }
        public Windows.Foundation.IAsyncOperation<bool> TrySkipNextAsync() { return new Windows.Foundation.Completed<bool>(true); }
        public Windows.Foundation.IAsyncOperation<bool> TrySkipPreviousAsync() { return new Windows.Foundation.Completed<bool>(true); }
        public Windows.Foundation.IAsyncOperation<bool> TryChangePlaybackPositionAsync(long ticks) { return new Windows.Foundation.Completed<bool>(true); }
    }
    class GlobalSystemMediaTransportControlsSessionManager
    {
        public static readonly GlobalSystemMediaTransportControlsSessionManager Instance = new GlobalSystemMediaTransportControlsSessionManager();
        public List<GlobalSystemMediaTransportControlsSession> Sessions = new List<GlobalSystemMediaTransportControlsSession>();
        public GlobalSystemMediaTransportControlsSession Current;
        public static Windows.Foundation.IAsyncOperation<GlobalSystemMediaTransportControlsSessionManager> RequestAsync()
        { return new Windows.Foundation.Completed<GlobalSystemMediaTransportControlsSessionManager>(Instance); }
        public GlobalSystemMediaTransportControlsSession GetCurrentSession() { return Current; }
        public List<GlobalSystemMediaTransportControlsSession> GetSessions() { return Sessions; }
    }
}
