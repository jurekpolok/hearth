import assert from 'node:assert/strict';
import test from 'node:test';
import { describeWeather, weatherKind } from '../src/weather.js';

test('describeWeather maps WMO codes to a short line', () => {
  assert.equal(describeWeather(0), 'Clear');
  assert.equal(describeWeather(1), 'Mainly clear');
  assert.equal(describeWeather(2), 'Partly cloudy');
  assert.equal(describeWeather(3), 'Cloudy');
  assert.equal(describeWeather(45), 'Fog');
  assert.equal(describeWeather(48), 'Fog');
  assert.equal(describeWeather(61), 'Rain');
  assert.equal(describeWeather(80), 'Rain');
  assert.equal(describeWeather(71), 'Snow');
  assert.equal(describeWeather(85), 'Snow');
  assert.equal(describeWeather(95), 'Storm');
  assert.equal(describeWeather(99), 'Storm');
  assert.equal(describeWeather(Number.NaN), '');
  assert.equal(describeWeather(7), '');
});

test('weather words map to icons', () => {
  assert.equal(weatherKind('Clear'), 'sun');
  assert.equal(weatherKind('Mainly clear'), 'sun');
  assert.equal(weatherKind('Partly cloudy'), 'partly');
  assert.equal(weatherKind('Cloudy'), 'cloud');
  assert.equal(weatherKind('Fog'), 'fog');
  assert.equal(weatherKind('Rain'), 'rain');
  assert.equal(weatherKind('Snow'), 'snow');
  assert.equal(weatherKind('Storm'), 'storm');
  assert.equal(weatherKind(''), '');
});
