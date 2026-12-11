import AppKit
import Carbon.HIToolbox
import LocalAuthentication
import Security
import WebKit

private enum Failure: Error { case invalid, keychain }

private enum Vault {
    static let providers: Set<String> = ["openai", "anthropic", "gemini", "deepseek", "grok"]
    static var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "Promptly.macOS.provider-keys",
         kSecAttrAccount as String: "providers"]
    }

    static func get() throws -> [String: String] {
        // Probe for existence without requesting secret data or allowing UI.
        var probe = query
        let context = LAContext()
        context.interactionNotAllowed = true
        probe[kSecUseAuthenticationContext as String] = context
        let status = SecItemCopyMatching(probe as CFDictionary, nil)
        if status == errSecItemNotFound { return [:] }
        guard status == errSecSuccess || status == errSecInteractionNotAllowed else { throw Failure.keychain }
        var read = query
        read[kSecReturnData as String] = true
        var item: CFTypeRef?
        guard SecItemCopyMatching(read as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data else { throw Failure.keychain }
        return try JSONDecoder().decode([String: String].self, from: data)
    }

    static func set(_ keys: [String: String]) throws {
        guard providers.isSuperset(of: keys.keys) else { throw Failure.invalid }
        let nonempty = keys.filter { !$0.value.isEmpty }
        if nonempty.isEmpty {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.keychain }
            return
        }
        let value = [kSecValueData as String: try JSONEncoder().encode(nonempty)]
        var status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
        if status == errSecItemNotFound {
            var add = query.merging(value) { _, new in new }
            add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            status = SecItemAdd(add as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw Failure.keychain }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

private func providerRequest(_ message: [String: Any]) throws -> URLRequest {
    guard let raw = message["url"] as? String, let url = URL(string: raw),
          let headers = message["headers"] as? [String: String], let body = message["body"] as? String else { throw Failure.invalid }
    let allowed: Set<String>
    switch raw {
    case "https://api.openai.com/v1/chat/completions", "https://api.deepseek.com/v1/chat/completions", "https://api.x.ai/v1/chat/completions":
        allowed = ["content-type", "authorization"]
    case "https://api.anthropic.com/v1/messages":
        allowed = ["content-type", "x-api-key", "anthropic-version"]
    default:
        let prefix = "https://generativelanguage.googleapis.com/v1beta/models/", suffix = ":generateContent"
        guard raw.hasPrefix(prefix), raw.hasSuffix(suffix) else { throw Failure.invalid }
        let model = raw.dropFirst(prefix.count).dropLast(suffix.count)
        guard !model.isEmpty, model != ".", model != "..", model.utf8.allSatisfy({
            (65...90).contains($0) || (97...122).contains($0) || (48...57).contains($0) || [45,46,95].contains($0)
        }) else { throw Failure.invalid }
        allowed = ["content-type", "x-goog-api-key"]
    }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.httpShouldHandleCookies = false
    request.httpBody = Data(body.utf8)
    for (key, value) in headers {
        guard allowed.contains(key.lowercased()), !value.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { throw Failure.invalid }
        request.setValue(value, forHTTPHeaderField: key)
    }
    return request
}

@MainActor
private final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private let smoke = CommandLine.arguments.contains("--smoke-test")
    private let index = Bundle.main.resourceURL?.appendingPathComponent("editor/index.html")
    private var window: NSPanel!
    private var previousApp: NSRunningApplication?
    private var statusItem: NSStatusItem?
    private var hotKey: EventHotKeyRef?
    private var hotKeyHandler: EventHandlerRef?
    private static let shortcut = EventHotKeyID(signature: 0x50726D50, id: 1) // PrmP
    private var web: WKWebView!
    private let vaultQueue = DispatchQueue(label: "Promptly.Keychain")
    private var tasks: [String: URLSessionDataTask] = [:]
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 60
        config.timeoutIntervalForResource = 60
        return URLSession(configuration: config, delegate: NoRedirect(), delegateQueue: nil)
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let index, FileManager.default.fileExists(atPath: index.path) else {
            if smoke { finishSmoke(false) }
            let alert = NSAlert(); alert.messageText = "The bundled Promptly editor is missing."; alert.runModal()
            NSApp.terminate(nil); return
        }
        let menu = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let item = NSMenuItem(); menu.addItem(item); let sub = NSMenu(title: title); item.submenu = sub; return sub
        }
        submenu("Promptly").addItem(withTitle: "Quit Promptly", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("Edit")
        for (title, key) in [("Cut", "x"), ("Copy", "c"), ("Paste", "v"), ("Select All", "a")] {
            let action = title == "Select All" ? "selectAll:" : title.lowercased() + ":"
            edit.addItem(withTitle: title, action: NSSelectorFromString(action), keyEquivalent: key)
        }
        NSApp.mainMenu = menu
        let config = WKWebViewConfiguration()
        if smoke { config.websiteDataStore = .nonPersistent() }
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "promptly")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self; web.uiDelegate = self
        window = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 480, height: 560),
                         styleMask: [.titled, .closable, .resizable, .utilityWindow], backing: .buffered, defer: false)
        window.isFloatingPanel = true; window.level = .floating
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.title = "Promptly"; window.contentView = web; window.center(); window.isReleasedWhenClosed = false
        window.delegate = self
        let status = registerShortcut()
        if smoke {
            guard status == noErr, hotKey != nil, hotKeyHandler != nil else {
                print("Control+Option+P registration failed: \(status)"); finishSmoke(false)
            }
            // Exercise ordering without taking keyboard focus or displaying an editor.
            window.alphaValue = 0
            showPanel(); window.performClose(nil)
            guard !window.isVisible, !window.isReleasedWhenClosed,
                  !applicationShouldTerminateAfterLastWindowClosed(NSApp) else { finishSmoke(false) }
            showPanel()
            guard window.isVisible, window.canBecomeKey, window.isFloatingPanel, window.level == .floating,
                  window.collectionBehavior.contains([.canJoinAllSpaces, .fullScreenAuxiliary]),
                  window.contentView === web else { finishSmoke(false) }
            window.orderOut(nil)
            print("PROMPTLY_NATIVE_SMOKE_PASS")
            DispatchQueue.main.asyncAfter(deadline: .now() + 20) { self.finishSmoke(false) }
        } else {
            installStatusItem(shortcutAvailable: status == noErr)
            showPanel() // Initial launch is not a summon; there is no return target yet.
        }
        web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
    }

    private func registerShortcut() -> OSStatus {
        var kind = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let target = GetApplicationEventTarget()
        let status = InstallEventHandler(target, { _, event, context in
            guard let event, let context else { return OSStatus(eventNotHandledErr) }
            var id = EventHotKeyID()
            let result = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                                           nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
            return MainActor.assumeIsolated {
                guard result == noErr, id.signature == App.shortcut.signature, id.id == App.shortcut.id else {
                    return OSStatus(eventNotHandledErr)
                }
                let app = Unmanaged<App>.fromOpaque(context).takeUnretainedValue()
                if !app.smoke { app.summon() }
                return noErr
            }
        }, 1, &kind, Unmanaged.passUnretained(self).toOpaque(), &hotKeyHandler)
        guard status == noErr else { return status }
        return RegisterEventHotKey(UInt32(kVK_ANSI_P), UInt32(controlKey | optionKey), Self.shortcut, target, 0, &hotKey)
    }

    private func installStatusItem(shortcutAvailable: Bool) {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem = item; item.button?.title = "Promptly"
        let menu = NSMenu()
        if !shortcutAvailable { menu.addItem(withTitle: "Control+Option+P unavailable", action: nil, keyEquivalent: "") }
        menu.addItem(withTitle: "Show Promptly", action: #selector(summon), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit Promptly", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q").target = NSApp
        item.menu = menu
    }

    @objc private func summon() {
        let front = NSWorkspace.shared.frontmostApplication
        previousApp = front == .current ? nil : front
        showPanel()
    }

    private func showPanel() {
        if smoke { window.orderBack(nil); return }
        NSApp.activate(); window.makeKeyAndOrderFront(nil)
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        previousApp = nil; sender.orderOut(nil); return false
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !smoke, window != nil { summon() }; return false
    }

    func applicationWillTerminate(_ notification: Notification) {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        if let hotKeyHandler { RemoveEventHandler(hotKeyHandler) }
    }

    private func isEditor(_ url: URL?) -> Bool {
        guard let url, let index, url.isFileURL, (url.host ?? "").isEmpty else { return false }
        return url.standardizedFileURL.path == index.standardizedFileURL.path
    }
    private func trusted(_ frame: WKFrameInfo) -> Bool {
        frame.isMainFrame && frame.securityOrigin.protocol == "file" && frame.securityOrigin.host.isEmpty && isEditor(frame.request.url) && isEditor(web.url)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.targetFrame?.isMainFrame == true && isEditor(action.request.url) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        guard trusted(frame), !smoke else { completionHandler(false); return }
        let alert = NSAlert(); alert.messageText = "Promptly"; alert.informativeText = message
        alert.addButton(withTitle: "OK"); alert.addButton(withTitle: "Cancel")
        alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard message.webView === web, trusted(message.frameInfo), let m = message.body as? [String: Any] else {
            reply(nil, "Untrusted request."); return
        }
        switch m["op"] as? String {
        case "readPreferences", "writePreferences":
            let names: Set<String> = ["promptly_provider", "promptly_model", "promptly_models", "promptly_history", "promptly_remember"]
            let defaults = UserDefaults.standard
            if m["op"] as? String == "readPreferences", let requested = m["names"] as? [String], names.isSuperset(of: requested) {
                var values: [String: Any] = [:]
                if !smoke { for name in requested {
                    if let data = defaults.data(forKey: name) { values[name] = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) }
                } }
                reply(values, nil)
            } else if !smoke, m["op"] as? String == "writePreferences", let values = m["values"] as? [String: Any], names.isSuperset(of: values.keys) {
                do {
                    let encoded = try values.mapValues { try JSONSerialization.data(withJSONObject: $0, options: .fragmentsAllowed) }
                    for (name, data) in encoded { defaults.set(data, forKey: name) }
                    reply(true, nil)
                } catch { reply(nil, "Could not save preferences.") }
            } else { reply(nil, "Invalid preferences request.") }
        case "keyGet", "keySet":
            let read = m["op"] as? String == "keyGet"
            if smoke { if read { reply([String: String](), nil) } else { reply(nil, "Disabled in smoke test.") }; return }
            let keys = m["keys"] as? [String: String]
            vaultQueue.async {
                do {
                    let result: [String: String]
                    if read { result = try Vault.get() } else {
                        guard let keys else { throw Failure.invalid }; try Vault.set(keys); result = [:]
                    }
                    DispatchQueue.main.async { reply(result, nil) }
                } catch { DispatchQueue.main.async { reply(nil, "Could not access provider keys.") } }
            }
        case "copy", "returnWithCopy":
            guard !smoke, let text = m["text"] as? String else { reply(nil, "Invalid clipboard request."); return }
            NSPasteboard.general.clearContents()
            let copied = NSPasteboard.general.setString(text, forType: .string)
            guard m["op"] as? String == "returnWithCopy" else { reply(copied, nil); return }
            guard copied else { reply(nil, "Could not copy the text."); return }
            guard let target = previousApp, !target.isTerminated else {
                reply(nil, "Copied. Switch to your app and press Command+V."); return
            }
            NSApp.yieldActivation(to: target)
            guard target.activate(from: .current, options: []) else {
                reply(nil, "Copied, but could not return focus. Switch to your app and press Command+V."); return
            }
            previousApp = nil; window.orderOut(nil); reply(true, nil)
        case "source":
            let sources = ["visual": "https://docs.cloud.google.com/vertex-ai/generative-ai/docs/image/img-gen-prompt-guide",
                           "clarity": "https://developers.openai.com/api/docs/guides/prompt-engineering",
                           "instructionStudy": "https://arxiv.org/abs/2211.01910", "structure": "https://arxiv.org/abs/2307.03172", "example": "https://arxiv.org/abs/2005.14165"]
            guard !smoke, let id = m["id"] as? String, let raw = sources[id], let url = URL(string: raw),
                  window.isKeyWindow, window.attachedSheet == nil else { reply(nil, "Invalid source request."); return }
            let alert = NSAlert(); alert.messageText = "Open source in your browser?"; alert.informativeText = raw
            alert.addButton(withTitle: "Open"); alert.addButton(withTitle: "Cancel")
            alert.beginSheetModal(for: window) { result in
                reply(result == .alertFirstButtonReturn && NSWorkspace.shared.open(url), nil)
            }
        case "cancel":
            guard let id = m["id"] as? String else { reply(nil, "Invalid request ID."); return }
            tasks[id]?.cancel(); reply(true, nil)
        case "fetch":
            guard !smoke, let id = m["id"] as? String, !id.isEmpty, tasks[id] == nil,
                  let request = try? providerRequest(m) else { reply(nil, "Invalid provider request."); return }
            let task = session.dataTask(with: request) { data, response, error in
                let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0, options: .fragmentsAllowed) }
                DispatchQueue.main.async {
                    self.tasks.removeValue(forKey: id)
                    guard error == nil, let http = response as? HTTPURLResponse else { reply(nil, "Provider request failed or was cancelled."); return }
                    guard !(300..<400).contains(http.statusCode) else { reply(nil, "Provider redirect refused."); return }
                    reply(["status": http.statusCode, "data": json ?? NSNull()], nil)
                }
            }
            tasks[id] = task; task.resume()
        default: reply(nil, "Unknown operation.")
        }
    }

    private func finishSmoke(_ passed: Bool) -> Never {
        print(passed ? "PROMPTLY_SMOKE_PASS" : "PROMPTLY_SMOKE_FAIL")
        exit(passed ? EXIT_SUCCESS : EXIT_FAILURE)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard smoke, isEditor(web.url) else { return }
        pollEditor()
    }
    private func pollEditor() {
        // Only fixed test code and public example content; never inspect keys or user drafts.
        web.evaluateJavaScript("""
            (() => {
              const el = id => document.getElementById(id);
              if (!el('provider')?.options.length || el('improve')?.disabled !== false) return 'wait';
              const example = el('example'), demo = el('demo');
              if (!example?.hidden || !demo) return 'fail';
              demo.click();
              if (example.hidden || demo.getAttribute('aria-expanded') !== 'true') return 'fail';
              el('tryExample').click();
              const edit = el('suggestion').value;
              if (!el('explanation').hidden) return 'fail';
              el('explain').click();
              if (el('explanation').hidden || el('review').hidden || !edit.includes('under 80 words') || !el('changes').querySelector('ins')) return 'fail';
              el('use').click();
              return el('review').hidden && el('draft').value === edit ? 'pass' : 'fail';
            })()
            """) { value, error in
                guard error == nil, let state = value as? String else { self.finishSmoke(false) }
                if state == "wait" { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.pollEditor() } }
                else { self.finishSmoke(state == "pass") }
        }
    }
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = App()
    application.setActivationPolicy(CommandLine.arguments.contains("--smoke-test") ? .accessory : .regular)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
