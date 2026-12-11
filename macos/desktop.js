'use strict';
// Bridge only the services the bundled editor uses. No Chrome runtime or server.
(() => {
  const send = message => window.webkit.messageHandlers.promptly.postMessage(message);
  const keyName = 'promptly_api_keys';
  window.promptlyDesktop = Object.freeze({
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
