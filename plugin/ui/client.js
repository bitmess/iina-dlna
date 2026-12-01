(function (root) {
  function createClient(bridge, translate) {
    const t = translate || function (key) { return key; };
    const pending = new Map();
    let nextID = Math.floor(Math.random() * 1000000000);
    bridge.onMessage('response', function (response) {
      if (!response) return;
      const request = pending.get(response.id);
      if (!request) return;
      pending.delete(response.id);
      clearTimeout(request.timer);
      if (typeof response.encoded === 'string') {
        try { response = JSON.parse(decodeURIComponent(response.encoded)); }
        catch (_) { request.reject(new Error(t('Invalid plugin response. Reopen the browser window.'))); return; }
      }
      if (response.error) request.reject(new Error(response.error));
      else request.resolve(response.result);
    });
    return {
      request: function (action, payload, timeout) {
        return new Promise(function (resolve, reject) {
          const id = ++nextID;
          const timer = setTimeout(function () {
            pending.delete(id);
            reject(new Error(t('Request timed out. Retry or check the server connection.')));
          }, timeout == null ? ((action === 'discover' || action === 'renderers') ? 10000 : (action === 'play' ? 180000 : 22000)) : timeout);
          pending.set(id, { resolve: resolve, reject: reject, timer: timer });
          try { bridge.postMessage('request', { id: id, action: action, payload: payload || {} }); }
          catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
        });
      }
    };
  }
  if (typeof module !== 'undefined') module.exports = { createClient: createClient };
  else root.DLNAClient = { createClient: createClient };
})(typeof window !== 'undefined' ? window : this);
