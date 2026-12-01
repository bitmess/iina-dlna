// Supervised helper process + private loopback administration. Never expose session
// credentials to the WebView, preferences, logs, or process arguments.
function createServiceBridge(api, options) {
  let session = null;
  let starting = null;
  let heartbeat = null;
  let generation = 0;
  let cancelStartup = null;

  function publicStatus(value) {
    const source = value || {};
    return {
      running: source.running === true,
      server: source.server === true,
      renderer: source.renderer === true,
      name: typeof source.name === 'string' ? source.name : 'IINA DLNA',
      port: Number.isSafeInteger(source.port) ? source.port : null,
      shares: Array.isArray(source.shares) ? source.shares.map(item => ({
        id: item.id, title: item.title, size: item.size, mimeType: item.mimeType, url: item.url
      })) : []
    };
  }
  function clear() {
    if (heartbeat !== null) clearInterval(heartbeat);
    heartbeat = null;
    session = null;
    if (options.onStopped) options.onStopped();
  }
  // IINA's HTTP completions can arrive off-main. Schedule before any native API use.
  const mainQueue = () => new Promise(resolve => setTimeout(resolve, 0));

  async function request(payload) {
    if (!session) throw new Error('DLNA service is not running.');
    const current = session;
    let response;
    try {
      response = await api.http.post(current.endpoint + '/session', {
        headers: { Authorization: 'Bearer ' + current.token },
        data: { request: JSON.stringify(payload) }
      });
    } catch (error) {
      if (error && (error.text || error.data)) response = error;
      else {
        await mainQueue();
        throw new Error('Unable to communicate with the DLNA service.');
      }
    }
    await mainQueue();
    let result;
    try { result = response.data || JSON.parse(response.text); }
    catch (_) { throw new Error('The DLNA service returned invalid data.'); }
    if (!response || response.statusCode < 200 || response.statusCode >= 300 || result.error) {
      const message = options.translate ? options.translate(result.errorCode || result.error, result.errorParams, result.error) : result.error;
      throw new Error(message || 'Unable to communicate with the DLNA service.');
    }
    return result;
  }

  async function start(config) {
    if (!config || typeof config.server !== 'boolean' || typeof config.renderer !== 'boolean' ||
        typeof config.name !== 'string' || !config.name.trim() || config.name.length > 128 || /[\x00-\x1f\x7f]/.test(config.name)) {
      throw new Error('Invalid DLNA service configuration.');
    }
    if (!config.server && !config.renderer) throw new Error('Select at least one DLNA service role.');
    if (starting) return starting;
    if (session) {
      if (session.config.server !== config.server || session.config.renderer !== config.renderer) throw new Error('Stop the service before changing its roles.');
      return publicStatus(await request({ action: 'status' }));
    }
    const ownGeneration = ++generation;
    starting = new Promise((resolve, reject) => {
      let buffer = '', ready = false, abandoned = false;
      const timeout = setTimeout(() => {
        abandoned = true;
        starting = null;
        reject(new Error('DLNA service startup timed out.'));
      }, 10000);
      cancelStartup = () => { abandoned = true; fail('Unable to start the DLNA service.'); };
      function fail(message) {
        if (ready) return;
        clearTimeout(timeout);
        starting = null;
        reject(new Error(message || 'Unable to start the DLNA service.'));
      }
      function processEvent(event) {
        if (ownGeneration !== generation) return;
        if (event.event === 'ready' && !ready) {
          if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(event.endpoint || '') ||
              !Number.isSafeInteger(Number((event.endpoint || '').split(':').pop())) ||
              Number(event.endpoint.split(':').pop()) < 1 || Number(event.endpoint.split(':').pop()) > 65535 ||
              typeof event.token !== 'string' || event.token.length < 32) {
            fail('The DLNA service returned invalid data.'); return;
          }
          ready = true;
          cancelStartup = null;
          clearTimeout(timeout);
          session = { endpoint: event.endpoint, token: event.token, config };
          starting = null;
          if (abandoned) { stop().catch(() => {}); return; }
          heartbeat = setInterval(() => { request({ action: 'heartbeat' }).catch(() => {}); }, 15000);
          resolve(publicStatus(event.status));
        } else if (event.event === 'rendererCommand' && session && !abandoned) {
          if (typeof event.id === 'string' && event.id.length <= 128 && typeof event.command === 'string') {
            Promise.resolve(options.onCommand && options.onCommand(event)).catch(() => {});
          }
        } else if (event.event === 'stopped') clear();
        else if (event.error && !ready) fail(event.errorCode || event.error);
      }
      const stdout = chunk => {
        buffer += String(chunk);
        if (buffer.length > 1048576) { buffer = ''; fail('The DLNA service returned invalid data.'); return; }
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          if (!line.trim()) continue;
          let event;
          try { event = JSON.parse(line); } catch (_) { fail('The DLNA service returned invalid data.'); continue; }
          setTimeout(() => processEvent(event), 0);
        }
      };
      let process;
      try { process = api.utils.exec(options.findHelper(), ['serve', JSON.stringify(config)], null, stdout, null); }
      catch (_) { fail('Unable to start the DLNA service.'); return; }
      Promise.resolve(process).then(() => {
        // Drain stdout callbacks already scheduled from the final read before exit.
        setTimeout(() => {
          if (ownGeneration !== generation) return;
          if (!ready) fail('Unable to start the DLNA service.');
          clear();
        }, 0);
      }, () => { fail('Unable to start the DLNA service.'); if (ownGeneration === generation) clear(); });
    });
    const pendingStart = starting;
    pendingStart.then(() => { if (starting === pendingStart) starting = null; }, () => { if (starting === pendingStart) starting = null; });
    return pendingStart;
  }

  async function stop() {
    if (starting && !session && cancelStartup) cancelStartup();
    if (!session) return publicStatus();
    try { await request({ action: 'stop' }); }
    finally { clear(); }
    return publicStatus();
  }
  return {
    start, stop, request,
    status: async () => session ? publicStatus(await request({ action: 'status' })) : publicStatus(),
    isRunning: () => session !== null
  };
}
module.exports = { createServiceBridge };
