// Built-in scenes. A pick keeps one on screen. With no pick, a list of your own
// screensavers plays, and these scenes play when that list is empty.
export const SCENE_SECONDS = 60;

export const SCENES = [
  { id: 'arcs', title: 'Liquid · arcs', file: 'arcs.html' },
  { id: 'cross', title: 'Liquid · cross', file: 'cross.html' },
  { id: 'edge', title: 'Liquid · edge', file: 'edge.html' },
  { id: 'teal', title: 'Field · teal', file: 'teal.html' },
  { id: 'dunes', title: 'Dust · dunes', file: 'dunes.html' },
];

export function sceneById(id) {
  return SCENES.find((scene) => scene.id === id) || null;
}

export function sceneUrl(scene) {
  return `/scenes/${scene.file}`;
}

export function presentScene(scene) {
  const url = sceneUrl(scene);
  return {
    id: `scene-${scene.id}`,
    sceneId: scene.id,
    mediaKey: `scene-${scene.id}`,
    kind: 'html',
    title: scene.title,
    author: '',
    status: 'ready',
    download: 'skipped',
    playable: true,
    screensaver: true,
    builtin: true,
    pageSeconds: SCENE_SECONDS,
    hold: false,
    pageUrl: url,
    sourceUrl: url,
    audioOnly: false,
    fileName: null,
  };
}

export function screensaverItems({ stage, idle, playlist, screensavers, scenes, saverPick } = {}) {
  const playlistOwn = (playlist?.items || []).filter((item) => item?.screensaver && item.playable && !item.audioOnly);
  const libraryOwn = (screensavers || []).filter((item) => item?.playable && !item.audioOnly);
  let own = [];
  let pick = null;
  if (stage === 'audio') {
    if (playlist?.saverPick || playlistOwn.length) {
      own = playlistOwn;
      pick = playlist.saverPick || null;
    } else {
      own = libraryOwn;
      pick = saverPick || null;
    }
  } else if (stage === 'saver' && idle) {
    own = libraryOwn;
    pick = saverPick || null;
  } else {
    return [];
  }
  return activeScenes(own, scenes, pick);
}

export function activeScenes(own, builtin, pick = null) {
  const pictures = (own || []).filter((item) => item?.playable && !item.audioOnly);
  const scenes = (builtin || []).filter((item) => item?.playable);
  if (typeof pick === 'string' && pick.startsWith('scene:')) {
    const scene = scenes.find((item) => item.sceneId === pick.slice(6));
    if (scene) return [scene];
  }
  if (typeof pick === 'string' && pick.startsWith('item:')) {
    const item = pictures.find((entry) => entry.id === pick.slice(5));
    if (item) return [item];
  }
  return pictures.length ? pictures : scenes;
}
