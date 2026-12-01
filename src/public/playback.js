// Picks the TV media URL. A finished download replaces the live stream once.
// A refreshed stream address waits until the one on screen actually fails.
export function playbackSource({ fileUrl = '', streamUrl = '', appliedSrc = '', appliedNonce = '', playNonce = 0 } = {}) {
  const nonce = String(playNonce);
  const playing = Boolean(appliedSrc) && appliedNonce === nonce;
  if (playing && fileUrl && appliedSrc !== fileUrl) return { src: fileUrl, swap: true };
  if (playing && appliedSrc && (appliedSrc === fileUrl || appliedSrc === streamUrl || (!fileUrl && streamUrl))) {
    return { src: appliedSrc, swap: false };
  }
  return { src: fileUrl || streamUrl || '', swap: false };
}

// A saved file is tried again in place. A newer stream address is used before the item is re-queued.
export function playbackRecovery({ fileUrl = '', streamUrl = '', currentSrc = '', download = '', reloads = 0 } = {}) {
  if (reloads >= 4) return { action: 'stay' };
  const onFile = Boolean(fileUrl) && currentSrc === fileUrl;
  if (download === 'done' && fileUrl && !onFile) return { action: 'use', src: fileUrl };
  if (download === 'done' && onFile && reloads < 2) return { action: 'reload', src: fileUrl };
  if (streamUrl && currentSrc !== streamUrl) return { action: 'use', src: streamUrl };
  if (download !== 'done' && reloads < 2) return { action: 'retry' };
  return { action: 'stay' };
}
