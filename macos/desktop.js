'use strict';
// Bridge only the services the bundled editor uses. No Chrome runtime or server.
// macOS replies through WKScriptMessageHandlerWithReply. Windows replies on chrome.webview.
(() => {
  const webkit = window.webkit?.messageHandlers?.promptly;
  const webview = window.chrome?.webview;
  if (!webkit && !webview) return;
  const pending = new Map();
  if (!webkit) {
    webview.addEventListener('message', event => {
      const message = event.data;
      const wait = message && pending.get(message.reply);
      if (!wait) return;
      pending.delete(message.reply);
      if (message.ok) wait.resolve(message.value);
      else wait.reject(new Error(message.error || 'Promptly could not complete that action.'));
    });
  }
  const send = message => {
    if (webkit) return webkit.postMessage(message);
    const reply = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      pending.set(reply, {resolve, reject});
      webview.postMessage({...message, reply});
    });
  };
  const keyName = 'promptly_api_keys';
  window.promptlyDesktop = Object.freeze({
    pasteKeys: webkit ? '⌘V' : 'Ctrl+V',
    storage: {
      async get(defaults) {
        const names = Object.keys(defaults).filter(k => k !== keyName && k !== 'promptly_inline');
        const [values, keys] = await Promise.all([
          send({op:'readPreferences',names}),
          Object.hasOwn(defaults,keyName) ? send({op:'keyGet'}) : null,
        ]);
        return {...defaults, ...values, ...(keys ? {[keyName]:keys} : {})};
      },
      async set(input) {
        const {[keyName]:keys, ...values} = input;
        if (keys) await send({op:'keySet', keys});
        if (Object.keys(values).length) await send({op:'writePreferences',values});
      },
    },
    returnWithCopy: text => send({op:'returnWithCopy',text}),
    source: id => send({op:'source',id}),
    async copy(text) { if (!await send({op:'copy',text})) throw new Error('Could not copy the suggestion.'); },
    async fetch(url, {method,headers,body,signal}) {
      if (method !== 'POST') throw new Error('Unsupported provider method.');
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const cancel = () => { send({op:'cancel',id}).catch(() => {}); };
      signal.addEventListener('abort',cancel,{once:true});
      try {
        const result = await send({op:'fetch',id,url,headers,body});
        signal.throwIfAborted();
        return {ok:result.status >= 200 && result.status < 300, status:result.status, json:async () => result.data};
      } finally { signal.removeEventListener('abort',cancel); }
    },
  });
})();
