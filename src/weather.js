export { weatherKind } from './public/weather-kind.js';

export function describeWeather(code) {
  const value = Number(code);
  if (!Number.isFinite(value)) return '';
  if (value === 0) return 'Clear';
  if (value === 1) return 'Mainly clear';
  if (value === 2) return 'Partly cloudy';
  if (value === 3) return 'Cloudy';
  if (value === 45 || value === 48) return 'Fog';
  if ((value >= 51 && value <= 67) || (value >= 80 && value <= 82)) return 'Rain';
  if ((value >= 71 && value <= 77) || value === 85 || value === 86) return 'Snow';
  if (value >= 95) return 'Storm';
  return '';
}

export async function geocode(name, fetchImpl = fetch) {
  return (await searchPlaces(name, fetchImpl))[0] || null;
}

export async function searchPlaces(query, fetchImpl = fetch) {
  if (query.length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=6&language=en&format=json`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('City search is unavailable. Try again.');
  const data = await response.json();
  return (data.results || [])
    .filter(({ name, latitude, longitude }) => name && Number.isFinite(latitude) && Number.isFinite(longitude))
    .map(({ name, admin2, admin1, country, latitude, longitude }) => ({
      name: [...new Set([name, admin2, admin1, country].filter(Boolean))].join(', '),
      latitude,
      longitude,
    }));
}

export function convertTemperature(temp, units) {
  return units === 'f' ? temp * 9 / 5 + 32 : (temp - 32) * 5 / 9;
}

export async function ipPlace(fetchImpl = fetch) {
  const response = await fetchImpl('https://get.geojs.io/v1/ip/geo.json');
  if (!response.ok) return null;
  const data = await response.json();
  const latitude = Number(data.latitude);
  const longitude = Number(data.longitude);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { name: data.city || '', latitude, longitude };
}

export async function currentWeather(place, units, fetchImpl = fetch) {
  const unit = units === 'f' ? 'fahrenheit' : 'celsius';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,weather_code&temperature_unit=${unit}&timezone=auto`;
  const response = await fetchImpl(url);
  if (!response.ok) return null;
  const data = await response.json();
  const temp = Number(data.current?.temperature_2m);
  if (!Number.isFinite(temp)) return null;
  return { temp: Math.round(temp), label: describeWeather(data.current?.weather_code), at: Date.now() };
}
