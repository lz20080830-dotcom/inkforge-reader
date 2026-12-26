/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          50: '#f5f6f8',
          100: '#e9ecf0',
          200: '#d1d7e0',
          300: '#a9b3c2',
          400: '#7b879c',
          500: '#586478',
          600: '#424c5c',
          700: '#313845',
          800: '#242933',
          900: '#1c1f26',
          950: '#121419',
        },
        brand: {
          DEFAULT: '#223047',
          hover: '#192436',
          soft: '#e8edf4',
        },
        paper: {
          DEFAULT: '#faf7f1',
          soft: '#f2ece0',
          card: '#fffefa',
          line: '#e5ddd0',
          deep: '#d4c8b4',
        },
        seal: {
          DEFAULT: '#c24531',
          hover: '#a83826',
          soft: '#f8eae6',
        },
        jade: {
          DEFAULT: '#2f6d56',
          soft: '#e7f2ed',
        },
      },
      fontFamily: {
        sans: [
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Microsoft YaHei UI"',
          '"Microsoft YaHei"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        serif: [
          '"Noto Serif SC"',
          '"Source Han Serif SC"',
          '"Songti SC"',
          '"STSong"',
          '"SimSun"',
          'Georgia',
          'serif',
        ],
      },
      boxShadow: {
        soft: '0 6px 24px -6px rgba(34, 48, 71, 0.1), 0 2px 6px rgba(34, 48, 71, 0.04)',
        card: '0 1px 2px rgba(34, 48, 71, 0.04), 0 4px 12px -4px rgba(34, 48, 71, 0.06)',
        book: '0 14px 28px -10px rgba(24, 32, 46, 0.34), 0 4px 10px -2px rgba(24, 32, 46, 0.16), inset 0 0 0 1px rgba(255, 255, 255, 0.08)',
        float: '0 18px 48px -12px rgba(22, 28, 38, 0.24), 0 4px 14px -4px rgba(22, 28, 38, 0.1)',
      },
    },
  },
  plugins: [],
};
