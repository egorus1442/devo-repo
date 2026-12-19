import { defineConfig } from 'vitest/config';

// Отдельный конфиг: vite.config.ts собирает UI с root=ui и тестам не подходит.
export default defineConfig({ test: { environment: 'node', include: ['tests/**/*.test.ts'] } });
