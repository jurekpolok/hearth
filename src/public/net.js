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
  const start = () => {
    const token = getToken();
    source = new EventSource(`/api/events${token ? `?token=${encodeURIComponent(token)}` : ''}`);
    source.addEventListener('state', (event) => {
      onStatus?.(true);
      onState(JSON.parse(event.data));
    });
    source.addEventListener('progress', (event) => {
      if (!onProgress) return;
      try {
        onProgress(JSON.parse(event.data));
      } catch { /* ignore a bad progress frame */ }
    });
    source.onerror = async () => {
      const token = getToken();
      if (!token) {
        source.close();
        onStatus?.(false);
        return;
      }
      onStatus?.(false);
      try {
        const response = await fetch('/api/state', { headers: { Authorization: `Bearer ${token}` } });
        if (response.status === 401) {
          source.close();
          onStatus?.('auth');
        }
      } catch { /* the browser retries the stream */ }
    };
  };
  start();
  return {
    restart() {
      source?.close();
      start();
    },
    close() {
      source?.close();
    },
  };
}
