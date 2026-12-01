export const PORT = 4737;
export const MIN_FREE_BYTES = 500 * 1024 * 1024;
export const MAX_ITEMS = 80;
export const MAX_LISTS = 40;
export const MAX_PLAYLIST = 40;
export const STREAM_FORMAT = 'b[ext=mp4]/b[ext=webm]/b';

export function downloadFormat(hasFfmpeg) {
  // Highest resolution still wins. The picture and the sound have to share a file:
  // WebM video with WebM audio, or MP4 video with M4A. Mixing VP9 with AAC cannot be saved.
  return hasFfmpeg ? 'bv*[ext=webm]+ba[ext=webm]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b' : 'b';
}
