using System.Net;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace Promptly;

internal static class Program
{
    const int AttachParentProcess = -1;

    [DllImport("kernel32.dll")]
    static extern bool AttachConsole(int processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern IntPtr FindWindow(string? className, string windowName);

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool ShowWindow(IntPtr hWnd, int command);

    [STAThread]
    static void Main(string[] args)
    {
        var smoke = args.Contains("--smoke-test");
        if (smoke) AttachConsole(AttachParentProcess);
        Mutex? mutex = null;
        var created = true;
        if (!smoke) mutex = new Mutex(true, @"Local\Promptly.Windows", out created);
        if (!created)
        {
            mutex?.Dispose();
            var existing = FindWindow(null, "Promptly");
            if (existing != IntPtr.Zero)
            {
                ShowWindow(existing, 9);
                SetForegroundWindow(existing);
            }
            return;
        }
        ApplicationConfiguration.Initialize();
        Application.Run(new EditorForm(smoke));
        mutex?.ReleaseMutex();
        mutex?.Dispose();
        if (smoke) Environment.Exit(1);
    }
}

internal sealed class EditorForm : Form
{
    const int HotkeyId = 1;
    const uint ModControl = 0x0002;
    const uint ModAlt = 0x0001;
    const uint KeyP = 0x50;
    const int HotkeyMessage = 0x0312;
    const string EditorUri = "https://promptly.local/index.html";

    static readonly HttpClient Http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(60)
    };

    static readonly HashSet<string> Providers = new(StringComparer.Ordinal)
    {
        "openai", "anthropic", "gemini", "deepseek", "grok"
    };
    static readonly HashSet<string> PreferenceNames = new(StringComparer.Ordinal)
    {
        "promptly_provider", "promptly_model", "promptly_models", "promptly_history", "promptly_remember"
    };
    static readonly Dictionary<string, string> Sources = new(StringComparer.Ordinal)
    {
        ["visual"] = "https://docs.cloud.google.com/vertex-ai/generative-ai/docs/image/img-gen-prompt-guide",
        ["clarity"] = "https://developers.openai.com/api/docs/guides/prompt-engineering",
        ["instructionStudy"] = "https://arxiv.org/abs/2211.01910",
        ["structure"] = "https://arxiv.org/abs/2307.03172",
        ["example"] = "https://arxiv.org/abs/2005.14165"
    };

    readonly bool smoke;
    readonly WebView2 web = new() { Dock = DockStyle.Fill };
    readonly Dictionary<string, CancellationTokenSource> requests = new();
    readonly string smokeData;
    readonly NotifyIcon? tray;
    string? preferenceError;
    JsonObject preferences = new();
    IntPtr previousWindow;
    bool quit;
    bool smokeFinished;
    bool polling;
    System.Windows.Forms.Timer? smokePoll;
    System.Windows.Forms.Timer? smokeLimit;

    public EditorForm(bool smoke)
    {
        this.smoke = smoke;
        smokeData = Path.Combine(Path.GetTempPath(), "Promptly-smoke-" + Guid.NewGuid().ToString("N"));
        Text = "Promptly";
        ClientSize = new Size(520, 700);
        MinimumSize = new Size(420, 520);
        StartPosition = FormStartPosition.CenterScreen;
        ShowInTaskbar = !smoke;
        Opacity = smoke ? 0 : 1;
        Controls.Add(web);
        var dark = AppsUseDarkTheme();
        web.DefaultBackgroundColor = dark ? Color.FromArgb(20, 18, 16) : Color.FromArgb(244, 241, 234);
        var icon = LoadIcon();
        if (icon != null) Icon = icon;
        if (!smoke)
        {
            tray = new NotifyIcon
            {
                Icon = icon ?? SystemIcons.Application,
                Visible = true,
                Text = "Promptly"
            };
            var menu = new ContextMenuStrip();
            menu.Items.Add("Show Promptly", null, (_, _) => Summon());
            menu.Items.Add("Quit Promptly", null, (_, _) => { quit = true; Close(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += (_, _) => Summon();
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (!RegisterHotKey(Handle, HotkeyId, ModControl | ModAlt, KeyP) && smoke)
        {
            Console.WriteLine("Ctrl+Alt+P registration failed.");
            FinishSmoke(false);
        }
        else if (smoke) Console.WriteLine("PROMPTLY_NATIVE_SMOKE_PASS");
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        if (smokeFinished) return;
        try
        {
            await StartAsync();
        }
        catch (WebView2RuntimeNotFoundException)
        {
            const string message = "Install the Microsoft Edge WebView2 runtime, then open Promptly again.";
            if (smoke) { Console.WriteLine(message); FinishSmoke(false); }
            else MessageBox.Show(this, message, "Promptly");
        }
        catch (Exception ex)
        {
            if (smoke) { Console.WriteLine(ex.Message); FinishSmoke(false); }
            else MessageBox.Show(this, ex.Message, "Promptly");
        }
    }

    async Task StartAsync()
    {
        LoadPreferences();
        var editor = ResolveEditor();
        var dataFolder = smoke
            ? smokeData
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Promptly", "WebView2");
        Directory.CreateDirectory(dataFolder);
        var environment = await CoreWebView2Environment.CreateAsync(null, dataFolder);
        await web.EnsureCoreWebView2Async(environment);
        var settings = web.CoreWebView2.Settings;
        settings.IsWebMessageEnabled = true;
        settings.AreDevToolsEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.AreDefaultScriptDialogsEnabled = true;
        settings.AreHostObjectsAllowed = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        web.CoreWebView2.SetVirtualHostNameToFolderMapping("promptly.local", editor, CoreWebView2HostResourceAccessKind.Deny);
        web.CoreWebView2.NavigationStarting += (_, args) =>
        {
            if (!string.Equals(args.Uri, EditorUri, StringComparison.OrdinalIgnoreCase)) args.Cancel = true;
        };
        web.CoreWebView2.NewWindowRequested += (_, args) => args.Handled = true;
        web.CoreWebView2.WebMessageReceived += OnMessage;
        if (smoke)
        {
            web.CoreWebView2.NavigationCompleted += (_, args) =>
            {
                if (!args.IsSuccess || !string.Equals(web.CoreWebView2.Source, EditorUri, StringComparison.OrdinalIgnoreCase))
                {
                    FinishSmoke(false);
                    return;
                }
                smokePoll = new System.Windows.Forms.Timer { Interval = 100 };
                smokePoll.Tick += PollSmoke;
                smokePoll.Start();
                smokeLimit = new System.Windows.Forms.Timer { Interval = 20000 };
                smokeLimit.Tick += (_, _) => FinishSmoke(false);
                smokeLimit.Start();
            };
        }
        web.CoreWebView2.Navigate(EditorUri);
    }

    async void PollSmoke(object? sender, EventArgs e)
    {
        if (polling || smokeFinished || web.CoreWebView2 == null) return;
        polling = true;
        try
        {
            var raw = await web.CoreWebView2.ExecuteScriptAsync("""
                (() => {
                  const el = id => document.getElementById(id);
                  if (!el('provider')?.options.length || el('improve')?.disabled !== false) return 'wait';
                  if (el('demo') || el('example') || el('tryExample')) return 'fail';
                  return el('draft')?.value === '' && el('review')?.hidden ? 'pass' : 'fail';
                })()
                """);
            var state = string.IsNullOrEmpty(raw) || raw == "null" ? "fail" : JsonSerializer.Deserialize<string>(raw);
            if (state == "pass") FinishSmoke(true);
            else if (state == "fail") FinishSmoke(false);
        }
        catch
        {
            FinishSmoke(false);
        }
        finally
        {
            polling = false;
        }
    }

    void FinishSmoke(bool passed)
    {
        if (!smoke || smokeFinished) return;
        smokeFinished = true;
        smokePoll?.Stop();
        smokeLimit?.Stop();
        UnregisterHotKey(Handle, HotkeyId);
        Console.WriteLine(passed ? "PROMPTLY_SMOKE_PASS" : "PROMPTLY_SMOKE_FAIL");
        Environment.Exit(passed ? 0 : 1);
    }

    protected override void WndProc(ref Message message)
    {
        if (message.Msg == HotkeyMessage && message.WParam == HotkeyId && !smoke) Summon();
        base.WndProc(ref message);
    }

    void Summon()
    {
        var front = GetForegroundWindow();
        if (front != IntPtr.Zero && front != Handle) previousWindow = front;
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (!quit && !smoke && e.CloseReason == CloseReason.UserClosing)
        {
            e.Cancel = true;
            previousWindow = IntPtr.Zero;
            Hide();
            return;
        }
        if (IsHandleCreated) UnregisterHotKey(Handle, HotkeyId);
        if (tray != null) { tray.Visible = false; tray.Dispose(); }
        base.OnFormClosing(e);
    }

    void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        JsonNode? message;
        try { message = JsonNode.Parse(args.WebMessageAsJson); }
        catch { return; }
        var reply = JsonText(message, "reply");
        if (reply == null) return;
        if (!string.Equals(args.Source, EditorUri, StringComparison.OrdinalIgnoreCase))
        {
            Fail(reply, "Untrusted request.");
            return;
        }
        try { Dispatch(reply, message!); }
        catch (InvalidOperationException ex) { Fail(reply, ex.Message); }
        catch { Fail(reply, "Promptly could not complete that action."); }
    }

    void Dispatch(string reply, JsonNode message)
    {
        switch (JsonText(message, "op"))
        {
            case "readPreferences":
                var names = StringList(message["names"]);
                if (!PreferenceNames.IsSupersetOf(names)) throw new InvalidOperationException("Invalid preferences request.");
                if (preferenceError != null) throw new InvalidOperationException(preferenceError);
                var values = new JsonObject();
                if (!smoke)
                {
                    foreach (var name in names)
                        if (preferences[name] != null) values[name] = preferences[name]!.DeepClone();
                }
                Reply(reply, values);
                break;
            case "writePreferences":
                if (smoke || message["values"] is not JsonObject incoming || !PreferenceNames.IsSupersetOf(incoming.Select(pair => pair.Key)))
                    throw new InvalidOperationException("Invalid preferences request.");
                foreach (var (name, value) in incoming) preferences[name] = value?.DeepClone();
                SavePreferences();
                Reply(reply, true);
                break;
            case "keyGet":
                Reply(reply, Map(smoke ? new Dictionary<string, string>() : ReadKeys()));
                break;
            case "keySet":
                if (smoke) throw new InvalidOperationException("Disabled in smoke test.");
                if (message["keys"] is not JsonObject rawKeys) throw new InvalidOperationException("Could not access provider keys.");
                WriteKeys(ObjectToMap(rawKeys, "Could not access provider keys."));
                Reply(reply, true);
                break;
            case "copy":
                CopyText(Required(message, "text"));
                Reply(reply, true);
                break;
            case "returnWithCopy":
                CopyText(Required(message, "text"));
                var target = previousWindow;
                previousWindow = IntPtr.Zero;
                if (target == IntPtr.Zero || !IsWindow(target))
                    throw new InvalidOperationException("Copied. Switch to your app and press Ctrl+V.");
                Hide();
                if (!ReturnFocus(target))
                    throw new InvalidOperationException("Copied, but could not return focus. Switch to your app and press Ctrl+V.");
                Reply(reply, true);
                break;
            case "source":
                var id = Required(message, "id");
                if (smoke || !Sources.TryGetValue(id, out var url) || !ContainsFocus)
                    throw new InvalidOperationException("Invalid source request.");
                BeginInvoke(() =>
                {
                    var open = MessageBox.Show(this, url, "Open source in your browser?", MessageBoxButtons.OKCancel) == DialogResult.OK;
                    if (open) System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true });
                    Reply(reply, open);
                });
                break;
            case "cancel":
                var requestId = Required(message, "id");
                if (requests.Remove(requestId, out var cancel)) cancel.Cancel();
                Reply(reply, true);
                break;
            case "fetch":
                if (smoke) throw new InvalidOperationException("Invalid provider request.");
                var fetchId = Required(message, "id");
                if (requests.ContainsKey(fetchId)) throw new InvalidOperationException("Invalid provider request.");
                var request = ProviderRequest(message);
                var token = new CancellationTokenSource();
                requests[fetchId] = token;
                _ = SendProvider(reply, fetchId, request, token);
                break;
            default:
                throw new InvalidOperationException("Unknown operation.");
        }
    }

    async Task SendProvider(string reply, string id, HttpRequestMessage request, CancellationTokenSource token)
    {
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token.Token);
            timeout.CancelAfter(TimeSpan.FromSeconds(60));
            using var response = await Http.SendAsync(request, timeout.Token);
            if ((int)response.StatusCode is >= 300 and < 400)
            {
                Ui(() => Fail(reply, "Provider redirect refused."));
                return;
            }
            var bytes = await response.Content.ReadAsByteArrayAsync(timeout.Token);
            JsonNode? data = null;
            if (bytes.Length > 0)
            {
                try { data = JsonNode.Parse(bytes); }
                catch { data = null; }
            }
            var payload = new JsonObject { ["status"] = (int)response.StatusCode, ["data"] = data };
            Ui(() => Reply(reply, payload));
        }
        catch
        {
            Ui(() => Fail(reply, "Provider request failed or was cancelled."));
        }
        finally
        {
            request.Dispose();
            Ui(() =>
            {
                if (requests.TryGetValue(id, out var current) && current == token) requests.Remove(id);
                token.Dispose();
            });
        }
    }

    void Ui(Action action)
    {
        if (IsDisposed) return;
        if (InvokeRequired) BeginInvoke(action);
        else action();
    }

    void Reply(string reply, JsonNode? value)
    {
        Post(new JsonObject { ["reply"] = reply, ["ok"] = true, ["value"] = value });
    }

    void Reply(string reply, bool value) => Reply(reply, JsonValue.Create(value));

    void Fail(string reply, string error) => Post(new JsonObject { ["reply"] = reply, ["ok"] = false, ["error"] = error });

    void Post(JsonObject payload)
    {
        if (web.CoreWebView2 == null || smokeFinished) return;
        web.CoreWebView2.PostWebMessageAsJson(payload.ToJsonString());
    }

    void LoadPreferences()
    {
        if (smoke) return;
        var path = PreferencePath();
        if (!File.Exists(path)) return;
        try
        {
            if (JsonNode.Parse(File.ReadAllText(path)) is not JsonObject stored)
                throw new InvalidOperationException("Could not read preferences.");
            var kept = new JsonObject();
            foreach (var (name, value) in stored)
                if (PreferenceNames.Contains(name)) kept[name] = value?.DeepClone();
            preferences = kept;
        }
        catch (InvalidOperationException) { throw; }
        catch { preferenceError = "Could not read preferences."; }
    }

    void SavePreferences()
    {
        AtomicWrite(PreferencePath(), Encoding.UTF8.GetBytes(preferences.ToJsonString()));
    }

    static Dictionary<string, string> ReadKeys()
    {
        var path = KeyPath();
        if (!File.Exists(path)) return new Dictionary<string, string>();
        try
        {
            var plain = ProtectedData.Unprotect(File.ReadAllBytes(path), null, DataProtectionScope.CurrentUser);
            var keys = JsonSerializer.Deserialize<Dictionary<string, string>>(plain) ?? new Dictionary<string, string>();
            if (!Providers.IsSupersetOf(keys.Keys)) throw new InvalidOperationException("Could not access provider keys.");
            return keys;
        }
        catch (InvalidOperationException) { throw; }
        catch { throw new InvalidOperationException("Could not access provider keys."); }
    }

    static void WriteKeys(Dictionary<string, string> keys)
    {
        if (!Providers.IsSupersetOf(keys.Keys)) throw new InvalidOperationException("Could not access provider keys.");
        var path = KeyPath();
        var kept = keys.Where(pair => pair.Value.Length > 0).ToDictionary(pair => pair.Key, pair => pair.Value);
        if (kept.Count == 0)
        {
            if (File.Exists(path)) File.Delete(path);
            return;
        }
        var plain = JsonSerializer.SerializeToUtf8Bytes(kept);
        AtomicWrite(path, ProtectedData.Protect(plain, null, DataProtectionScope.CurrentUser));
    }

    static HttpRequestMessage ProviderRequest(JsonNode message)
    {
        var raw = Required(message, "url");
        var body = Required(message, "body");
        if (body.Length > 1_500_000) throw new InvalidOperationException("Invalid provider request.");
        var headers = message["headers"] is JsonObject headerObject
            ? ObjectToMap(headerObject, "Invalid provider request.")
            : throw new InvalidOperationException("Invalid provider request.");
        HashSet<string> allowed;
        switch (raw)
        {
            case "https://api.openai.com/v1/chat/completions":
            case "https://api.deepseek.com/v1/chat/completions":
            case "https://api.x.ai/v1/chat/completions":
                allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "content-type", "authorization" };
                break;
            case "https://api.anthropic.com/v1/messages":
                allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "content-type", "x-api-key", "anthropic-version" };
                break;
            default:
                const string prefix = "https://generativelanguage.googleapis.com/v1beta/models/";
                const string suffix = ":generateContent";
                if (!raw.StartsWith(prefix, StringComparison.Ordinal) || !raw.EndsWith(suffix, StringComparison.Ordinal))
                    throw new InvalidOperationException("Invalid provider request.");
                var model = raw[prefix.Length..^suffix.Length];
                if (model.Length == 0 || model is "." or ".." || model.Any(c => !IsModelChar(c)))
                    throw new InvalidOperationException("Invalid provider request.");
                allowed = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "content-type", "x-goog-api-key" };
                break;
        }
        if (!headers.Keys.All(allowed.Contains) || headers.Values.Any(value => value.Any(char.IsControl)))
            throw new InvalidOperationException("Invalid provider request.");
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri)) throw new InvalidOperationException("Invalid provider request.");
        var request = new HttpRequestMessage(HttpMethod.Post, uri);
        var content = new ByteArrayContent(Encoding.UTF8.GetBytes(body));
        request.Content = content;
        foreach (var (name, value) in headers)
        {
            if (!content.Headers.TryAddWithoutValidation(name, value))
                request.Headers.TryAddWithoutValidation(name, value);
        }
        return request;
    }

    static string ResolveEditor()
    {
        var bundled = Path.Combine(AppContext.BaseDirectory, "editor");
        if (File.Exists(Path.Combine(bundled, "index.html"))) return bundled;
        DirectoryInfo? dir = new(AppContext.BaseDirectory);
        while (dir != null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "windows", "index.html")) && File.Exists(Path.Combine(dir.FullName, "popup.js")))
                return StageEditor(dir.FullName);
            dir = dir.Parent;
        }
        throw new InvalidOperationException("The bundled Promptly editor is missing.");
    }

    static string StageEditor(string repo)
    {
        var stage = Path.Combine(Path.GetTempPath(), "Promptly-dev-editor");
        Directory.CreateDirectory(stage);
        void Copy(string source, string name) => File.Copy(source, Path.Combine(stage, name), true);
        Copy(Path.Combine(repo, "windows", "index.html"), "index.html");
        foreach (var name in new[] { "desktop.js", "review.js", "review-ui.js" })
            Copy(Path.Combine(repo, "macos", name), name);
        foreach (var name in new[] { "storage.js", "providers.js", "quality.js", "popup.js", "editor.css" })
            Copy(Path.Combine(repo, name), name);
        return stage;
    }

    static Bitmap? iconSource;

    static Icon? LoadIcon()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "promptly.png");
        if (!File.Exists(path))
        {
            DirectoryInfo? dir = new(AppContext.BaseDirectory);
            while (dir != null && !File.Exists(path))
            {
                var candidate = Path.Combine(dir.FullName, "icons", "icon128.png");
                if (File.Exists(candidate)) path = candidate;
                dir = dir.Parent;
            }
        }
        if (!File.Exists(path)) return null;
        iconSource = new Bitmap(path);
        return Icon.FromHandle(iconSource.GetHicon());
    }

    static bool AppsUseDarkTheme()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
            return key?.GetValue("AppsUseLightTheme") is int light && light == 0;
        }
        catch { return false; }
    }

    static void CopyText(string text)
    {
        try { Clipboard.SetText(text); }
        catch { throw new InvalidOperationException("Could not copy the text."); }
    }

    static bool ReturnFocus(IntPtr target)
    {
        var current = GetCurrentThreadId();
        var targetThread = GetWindowThreadProcessId(target, out _);
        var frontThread = GetWindowThreadProcessId(GetForegroundWindow(), out _);
        AttachThreadInput(current, frontThread, true);
        AttachThreadInput(current, targetThread, true);
        var moved = SetForegroundWindow(target);
        AttachThreadInput(current, targetThread, false);
        AttachThreadInput(current, frontThread, false);
        return moved;
    }

    static void AtomicWrite(string path, byte[] bytes)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var temporary = path + ".tmp";
        File.WriteAllBytes(temporary, bytes);
        File.Move(temporary, path, true);
    }

    static string PreferencePath() => Path.Combine(AppFolder(), "preferences.json");
    static string KeyPath() => Path.Combine(AppFolder(), "keys.bin");
    static string AppFolder() => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Promptly");

    static JsonObject Map(Dictionary<string, string> values)
    {
        var obj = new JsonObject();
        foreach (var (key, value) in values) obj[key] = value;
        return obj;
    }

    static Dictionary<string, string> ObjectToMap(JsonObject obj, string error)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var (key, value) in obj)
        {
            if (value == null || value.GetValueKind() != JsonValueKind.String)
                throw new InvalidOperationException(error);
            map[key] = value.GetValue<string>();
        }
        return map;
    }

    static List<string> StringList(JsonNode? node)
    {
        if (node is not JsonArray array) throw new InvalidOperationException("Invalid preferences request.");
        return array.Select(item => item?.GetValue<string>() ?? throw new InvalidOperationException("Invalid preferences request.")).ToList();
    }

    static string Required(JsonNode node, string name) => JsonText(node, name) ?? throw new InvalidOperationException("Invalid request.");

    static string? JsonText(JsonNode? node, string name)
    {
        var value = node?[name];
        return value != null && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;
    }

    static bool IsModelChar(char c) => char.IsAsciiLetterOrDigit(c) || c is '-' or '.' or '_';

    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint source, uint target, bool attach);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
}
