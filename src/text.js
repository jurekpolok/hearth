export function extractUrls(text) {
  const source = String(text || '').trim();
  if (!source) return [];
  const found = source.match(/https?:\/\/[^\s<>"']+/gi) || [];
  const urls = found.map(cleanUrl).filter(Boolean);
  if (urls.length) return [...new Set(urls)].slice(0, 20);
  if (/^[\w-]{11}$/.test(source)) return [`https://www.youtube.com/watch?v=${source}`];
  return [source];
}

function cleanUrl(url) {
  return url.replace(/[),.;]+$/g, '');
}

export function wantsPlaylist(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.replace(/^www\./, '');
  if (host === 'soundcloud.com' && url.pathname.includes('/sets/')) return true;
  if (url.pathname.includes('/playlist')) return true;
  const list = url.searchParams.get('list');
  const video = url.searchParams.get('v');
  return Boolean(list && !video);
}

export function canonicalUrl(raw) {
  try {
    const url = new URL(raw);
    url.hash = '';
    return url.toString();
  } catch {
    return String(raw || '').trim();
  }
}

export function placeholderTitle(raw) {
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return 'Link';
  }
}

export function humanize(error) {
  const text = String(error || '').replace(/\s+/g, ' ').trim();
  if (!text) return 'Something went wrong.';
  if (/sign in to confirm|not a bot|cookies-from-browser|use --cookies/i.test(text)) {
    return 'YouTube refused the download. Add a cookies file in Room on your phone.';
  }
  if (/private video/i.test(text)) return 'That video is private.';
  if (/video unavailable|has been removed|account associated with this video/i.test(text)) {
    return "That video isn't available.";
  }
  if (/requested format is not available/i.test(text)) {
    return "This source didn't offer a format Hearth can play.";
  }
  if (/unsupported url|unsupported browser/i.test(text)) return "That page isn't one Hearth can play.";
  if (/copyright|blocked it in your country|not available in your country/i.test(text)) {
    return "That video isn't available in this country.";
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|network is unreachable|Temporary failure in name resolution/i.test(text)) {
    return 'The network dropped before the video arrived.';
  }
  if (/ffmpeg/i.test(text) && /not found|could not/i.test(text)) {
    return 'Saving a sharper copy needs ffmpeg. Hearth will use a simpler picture instead.';
  }
  if (/postprocessing|stream #\d+:\d+\s*->/i.test(text)) {
    return 'The picture and sound could not be saved together.';
  }
  const line = text.split('\n').map((part) => part.trim()).filter(Boolean).at(-1) || text;
  return line.slice(0, 180);
}

const VIDEO_HOST = /(?:^|\.)(?:youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|soundcloud\.com|tiktok\.com)$/i;

export function isAudioFilename(name) {
  return /\.(mp3|m4a|wav|ogg|opus)$/i.test(name || '');
}

export function classifyUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return 'video';
  }
  const pathname = url.pathname.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|avif)$/.test(pathname)) return 'image';
  if (/\.pdf$/.test(pathname)) return 'slides';
  if (/\.(pptx?|ppsx?|odp)$/.test(pathname)) return 'slides';
  if (/\.html?$/.test(pathname)) return 'html';
  if (isAudioFilename(pathname)) return 'video';
  const host = url.hostname.replace(/^www\./, '');
  if (VIDEO_HOST.test(host) || wantsPlaylist(raw)) return 'video';
  return 'html';
}

export function kindFromFilename(name) {
  const lower = String(name || '').toLowerCase();
  if (/\.(png|jpe?g|webp|gif|avif)$/.test(lower)) return 'image';
  if (/\.pdf$/.test(lower)) return 'slides';
  if (/\.(pptx?|ppsx?|odp)$/.test(lower)) return 'slides';
  if (/\.html?$/.test(lower)) return 'html';
  if (/\.(mp4|m4v|webm|mov|mkv)$/.test(lower) || isAudioFilename(lower)) return 'video';
  return null;
}

export function entryToUrl(entry, pageUrl) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.webpage_url === 'string' && entry.webpage_url.startsWith('http')) return entry.webpage_url;
  if (typeof entry.url === 'string' && entry.url.startsWith('http')) return entry.url;
  const id = entry.id || entry.url;
  if (!id || typeof id !== 'string') return null;
  let host = '';
  try {
    host = new URL(pageUrl).hostname;
  } catch {
    host = '';
  }
  if (/youtube|youtu\.be/.test(host) || entry.ie_key === 'Youtube') {
    return `https://www.youtube.com/watch?v=${id}`;
  }
  return null;
}
