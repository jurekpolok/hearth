export function weatherKind(label) {
  switch (label) {
    case 'Clear':
    case 'Mainly clear':
      return 'sun';
    case 'Partly cloudy':
      return 'partly';
    case 'Cloudy':
      return 'cloud';
    case 'Fog':
      return 'fog';
    case 'Rain':
      return 'rain';
    case 'Snow':
      return 'snow';
    case 'Storm':
      return 'storm';
    default:
      return '';
  }
}
