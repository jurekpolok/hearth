const key = 'hearth.token';

export function getToken() {
  return localStorage.getItem(key) || '';
}

export function setToken(token) {
  if (token) localStorage.setItem(key, token);
  else localStorage.removeItem(key);
}

export async function command(path, body) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, {
    method: 'POST',
    headers,
    body: JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Request failed');
    error.status = response.status;
    throw error;
  }
  return data;
}

export function connect(onState, onStatus, onProgress) {
  let source;
  let watchdog;
  const stop = () => {
    clearTimeout(watchdog);
    source?.close();
    source = null;
  };
  const start = () => {
    const token = getToken();
    const stream = new EventSource(`/api/events${token ? `?token=${encodeURIComponent(token)}` : ''}`);
    source = stream;
    let checking = false;
    const seen = () => {
      clearTimeout(watchdog);
      // Let the browser reconnect first, then replace a stream that has gone silent.
      watchdog = setTimeout(() => {
        stop();
        onStatus?.(false);
        start();
      }, 45_000);
      onStatus?.(true);
    };
    stream.addEventListener('state', (event) => {
      if (source !== stream) return;
      onState(JSON.parse(event.data));
      seen();
    });
    stream.addEventListener('heartbeat', () => { if (source === stream) seen(); });
    stream.addEventListener('progress', (event) => {
      if (!onProgress || source !== stream) return;
      try {
        onProgress(JSON.parse(event.data));
      } catch { /* ignore a bad progress frame */ }
    });
    stream.onerror = async () => {
      if (source !== stream) return;
      onStatus?.(false);
      if (!token || checking) return;
      checking = true;
      try {
        const response = await fetch('/api/state', { headers: { Authorization: `Bearer ${token}` } });
        if (response.status === 401 && source === stream && stream.readyState !== EventSource.OPEN) {
          stop();
          onStatus?.('auth');
        }
      } catch {
        // The stream reconnects independently of this authorization check.
      } finally {
        checking = false;
      }
    };
  };
  start();
  return {
    restart() {
      stop();
      start();
    },
    close: stop,
  };
}
