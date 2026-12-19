import preset from './tailwind-preset.js';

// Свои CSS агентам запрещены, поэтому стили кита покрывают и классы экранов агентов.
export default {
  presets: [preset],
  content: ['./src/**/*.{ts,tsx}', '../../agents/*/ui/**/*.{ts,tsx}', '../../template/ui/**/*.{ts,tsx}'],
};
