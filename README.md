# Promptly

Promptly turns a rough prompt into one clearer prompt, then asks you to accept it. It runs on your machine. You bring an API key from OpenAI, Anthropic, Google Gemini, DeepSeek, or Grok, and each click of **Improve this draft** sends that draft once to the provider you picked.

There are three ways to use it:

- **Chrome extension** for writing in the browser
- **Mac app** for any app, opened with Control + Option + P
- **Windows app** for any app, opened with Ctrl + Alt + P

## What an edit does

Paste a draft, pick a goal, and review the suggestion beside the original. Use it, keep the original, or copy it. Promptly checks that code, quoted text, placeholders, links, numbers, and explicit limits from the draft are still present. If a suggestion drops one, it is rejected and your draft stays as you wrote it.

| Goal | What it aims for |
|---|---|
| **Optimize** | Make the requested result easier to produce, using only details from the draft |
| **Clarify** | The smallest edit that makes the draft easier to follow |
| **Add structure** | Group details that are already there |
| **Match my example** | Follow an example included in the draft. It does not invent one |

On the Mac and Windows apps, **Explain changes** is optional. The highlight of what was added and removed is computed on the device. Notes about missing context are labeled as notes, and a technique is shown only when its quote matches the edit.

The Chrome extension can also take a selection from a plain textarea on the current tab, after you turn that on. It reads the selection you make, and it replaces that selection only after you accept the edit.

## Background

I built the first Promptly in college as a hosted service. People signed in with Google, I kept accounts and credit balances in MongoDB, and the service called the models with keys I issued. It had real users. With advancements in AI model environments and workflows I found the purpose lost, so I removed the accounts, the credits, and the server. This repository is that editor, with a Chrome extension and native Mac and Windows apps that share it.

## Install

### Chrome

1. Clone this repository, or download the source ZIP and unzip it.
2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Choose **Load unpacked** and select the folder that contains `manifest.json`.
5. Open Promptly, choose a provider, and save your key. The key is stored in `chrome.storage.local` for that browser profile.

```bash
git clone https://github.com/dpintoryan/Promptly.git
```

`scripts/package.sh` builds `dist/Promptly-3.0.0.zip` for the same unpacked folder.

### Mac

The app requires macOS 14 or later, with Xcode or the Command Line Tools. From the repository root:

```bash
scripts/package-macos.sh
```

That writes `dist/Promptly.app` and a zip beside it. API keys go in the macOS Keychain. Preferences and history stay in local app defaults. Control + Option + P opens the panel from the menu bar.

### Windows

The app requires the [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/), which current Windows 11 installations already include. From the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/package-windows.ps1
```

That writes `dist/Promptly-windows-win-x64` (or `win-arm64` on an ARM machine) and a zip of the same folder. Run `Promptly.exe`. Ctrl + Alt + P opens it, and closing the window leaves it in the tray. API keys are stored with Windows data protection for the current user, under `%LocalAppData%\Promptly`. The editor itself cannot open network connections. The app sends the provider request and refuses any URL outside the five provider endpoints.

## Privacy

Promptly has no account and no Promptly server in this version. A rewrite is sent only after you click Improve, and only to the provider selected in the window. History stays on the device. You can turn history off, clear everything except favorites, and remove one provider’s key without touching the others. Saving a key does not send a test request.

## Develop

```bash
npm install
npm test
```

Tests cover the rewrite checks, provider requests, history, the Chrome popup, and the Mac and Windows editor bridges. `dotnet run --project windows/Promptly.csproj -- --smoke-test` opens the Windows app, checks that the editor is ready, and exits. On a Mac, the app’s `--smoke-test` launch does the same.

The picker in `providers.js` lists model IDs that were current when this version was assembled. You can type any model ID your key is allowed to call.

Notes on the editing rules live in [docs/PROMPT_METHODS.md](docs/PROMPT_METHODS.md). [docs/evaluation/README.md](docs/evaluation/README.md) is the protocol for comparing two builds. This repository does not ship scores from that protocol. [docs/PROMPTLY_UPDATE_PLAN.md](docs/PROMPTLY_UPDATE_PLAN.md) is the brief for leaving the hosted service.

## Layout

```
manifest.json, popup.html, popup.js   Chrome extension
editor.css                             Shared editor styles
providers.js, quality.js, storage.js   Provider calls, literal checks, local history
inline.js                              Optional textarea selection in Chrome
macos/                                 Mac panel, Keychain, and global shortcut
windows/                               Windows tray app, DPAPI keys, and global shortcut
docs/                                  Editing notes and the comparison protocol
```

## License

MIT. See [LICENSE](LICENSE).
