export function scheduleMinute(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function ranges({ start, end }) {
  const from = scheduleMinute(start);
  const to = scheduleMinute(end);
  return from < to ? [[from, to]] : [[from, 1440], [0, to]];
}

export function overlaps(left, right) {
  return ranges(left).some(([start, end]) =>
    ranges(right).some(([otherStart, otherEnd]) => start < otherEnd && end > otherStart));
}

export function scheduleOccurrence(slots, now) {
  const minute = now.getHours() * 60 + now.getMinutes();
  const slot = slots.find((entry) => ranges(entry).some(([start, end]) => minute >= start && minute < end));
  if (!slot) return null;
  const day = new Date(now);
  if (minute < scheduleMinute(slot.start)) day.setDate(day.getDate() - 1);
  return { slot, key: `${slot.id}:${day.getFullYear()}-${day.getMonth()}-${day.getDate()}` };
}
