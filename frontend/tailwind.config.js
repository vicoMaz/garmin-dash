/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        garmin: {
          blue: '#007AC1',
          dark: '#1a1a2e',
          card: '#16213e',
          border: '#0f3460',
        },
      },
    },
  },
  plugins: [require('@tailwindcss/typography')],
}
