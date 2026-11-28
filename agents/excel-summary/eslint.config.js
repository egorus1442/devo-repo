// Правила ТЗ 1.3 лежат в SDK: в src/ запрещены fetch, axios и process.env,
// в ui/ — импорты не из @office/office-ui и свои CSS. `office-agent validate` применяет тот же конфиг.
export { default } from '@office/agent-sdk/eslint';
