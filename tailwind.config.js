/** Tailwind wird lokal gebaut (npm run build:css) – kein CDN, die App läuft auch offline.
    Farben mit Variablen kommen aus public/css/themes.css (Farbthemen); feste Farben haben eine feste Bedeutung, z. B. Grün = erledigt. */
const theme = name => `rgb(var(--${name}) / <alpha-value>)`;
const scale = name => Object.fromEntries([50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map(n => [n, theme(`${name}-${n}`)]));

module.exports = {
  darkMode: 'class',
  content: ['./public/**/*.html', './public/js/**/*.js'],
  theme: {
    extend: {
      colors: {
        slate: scale('slate'),
        main: scale('main'),
        accent: { DEFAULT: theme('accent'), hover: theme('accent-hover') },
        'on-accent': theme('on-accent'),
        page: theme('page'),
        panel: theme('panel'),
        // Balken „In Arbeit“
        work: { DEFAULT: 'rgb(var(--work))', line: 'rgb(var(--work-line))', done: 'rgb(var(--work-done))' },
        'on-work': 'rgb(var(--on-work))'
      }
    }
  }
};
