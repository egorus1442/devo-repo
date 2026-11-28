/**
 * Токены Devo Офис: совпадают с секцией `office` и тенями pill/lift в apps/web/tailwind.config.js.
 * Спокойная светлая палитра, чёрные пилюли, панели без теней, градиентный акцент — дозированно.
 */
export default {
  theme: {
    extend: {
      colors: {
        canvas: '#FBFBFA',
        surface: { DEFAULT: '#FFFFFF', muted: '#F4F3F1', sunken: '#ECEBE8' },
        line: { DEFAULT: '#E7E5E1', strong: '#D5D2CC' },
        ink: { DEFAULT: '#0B0B0C', muted: '#6B655C', subtle: '#9A9288', inverse: '#FBFBFA' },
        office: { canvas: '#FBFBFA', panel: '#F4F3F1', 'panel-strong': '#ECEBE8', ink: '#0B0B0C' },
        status: {
          running: '#1F6FEB',
          'running-soft': '#E4EDFD',
          passed: '#17804A',
          'passed-soft': '#E1F3E9',
          failed: '#C92A38',
          'failed-soft': '#FBE5E7',
          attention: '#A76A05',
          'attention-soft': '#FBEFD9',
          idle: '#8C857A',
          'idle-soft': '#ECEBE8',
        },
      },
      fontFamily: {
        sans: ['Inter Variable', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      fontSize: {
        eyebrow: ['0.6875rem', { lineHeight: '1rem', letterSpacing: '0.09em', fontWeight: '600' }],
        display: ['2.75rem', { lineHeight: '1.04', letterSpacing: '-0.035em', fontWeight: '600' }],
        title: ['1.5rem', { lineHeight: '1.2', letterSpacing: '-0.025em', fontWeight: '600' }],
        heading: ['1rem', { lineHeight: '1.35', letterSpacing: '-0.014em', fontWeight: '600' }],
      },
      borderRadius: { card: '1.25rem', panel: '1.5rem', control: '0.875rem' },
      boxShadow: {
        pill: '0 1px 2px rgba(26, 24, 21, 0.06), 0 0 0 1px rgba(26, 24, 21, 0.08)',
        lift: '0 1px 2px rgba(26, 24, 21, 0.04), 0 8px 24px -12px rgba(26, 24, 21, 0.14)',
      },
      keyframes: {
        'orb-spin': { from: { transform: 'rotate(0deg)' }, to: { transform: 'rotate(360deg)' } },
        'orb-breathe': { '0%, 100%': { transform: 'scale(1)' }, '50%': { transform: 'scale(1.035)' } },
        'rise-in': { from: { opacity: '0', transform: 'translateY(8px)' }, to: { opacity: '1', transform: 'none' } },
        'sheen': { from: { backgroundPosition: '0% 50%' }, to: { backgroundPosition: '200% 50%' } },
      },
      animation: {
        'orb-spin': 'orb-spin 18s linear infinite',
        'orb-spin-fast': 'orb-spin 4s linear infinite',
        'orb-breathe': 'orb-breathe 3.2s ease-in-out infinite',
        'rise-in': 'rise-in 320ms cubic-bezier(0.2, 0.7, 0.2, 1) both',
        sheen: 'sheen 2.4s linear infinite',
      },
    },
  },
  plugins: [],
};
