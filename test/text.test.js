import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyUrl, extractUrls, humanize, wantsPlaylist } from '../src/text.js';

test('extractUrls finds links and a bare YouTube id', () => {
  assert.deepEqual(extractUrls('see https://youtu.be/dQw4w9WgXcQ, and https://example.com/a.'), [
    'https://youtu.be/dQw4w9WgXcQ',
    'https://example.com/a',
  ]);
  assert.deepEqual(extractUrls('dQw4w9WgXcQ'), ['https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
  assert.deepEqual(extractUrls('   '), []);
});

test('wantsPlaylist ignores a watch url that also has a list', () => {
  assert.equal(wantsPlaylist('https://www.youtube.com/playlist?list=PLxxxxxxxx'), true);
  assert.equal(wantsPlaylist('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLxxxxxxxx'), false);
  assert.equal(wantsPlaylist('https://soundcloud.com/artist/sets/night'), true);
  assert.equal(wantsPlaylist('not a url'), false);
});

test('classifyUrl sorts pages, pictures, decks, and videos', () => {
  assert.equal(classifyUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'video');
  assert.equal(classifyUrl('https://cdn.example/photo.PNG'), 'image');
  assert.equal(classifyUrl('https://cdn.example/deck.pdf'), 'slides');
  assert.equal(classifyUrl('https://cdn.example/talk.pptx'), 'slides');
  assert.equal(classifyUrl('https://news.example/story'), 'html');
});

test('humanize turns a YouTube cookie wall into a room hint', () => {
  assert.match(humanize('ERROR: Sign in to confirm you’re not a bot. Use --cookies'), /cookies file/);
  assert.equal(humanize('Video unavailable'), "That video isn't available.");
  assert.equal(humanize(''), 'Something went wrong.');
  assert.equal(humanize('ERROR: Postprocessing: Stream #1:0 -> #0:1 (copy)'), 'The picture and sound could not be saved together.');
});
