# Как запустить и проверить

Репозиторий — npm-workspace (`packages/*`, `agents/*`), Node.js ≥ 22. Команды выполняются из корня.

```bash
npm install                                   # один раз; обновляет package-lock.json при новых зависимостях
npm run build -w @office/agent-sdk -w @office/office-ui   # сборка SDK и UI-кита (нужна для typecheck/тестов агентов)
npm run lint                                  # eslint по всем workspace
npm test                                      # юнит-тесты (vitest) по всем workspace
npm run validate:all                          # манифесты, requirements/, запрещённые импорты во всех агентах
```

## Агент `deep-research` (`agents/deep-research/`)

```bash
cd agents/deep-research
npm run typecheck                             # tsc --noEmit
npm run lint                                  # eslint src ui tests
npm test                                      # vitest run (сети и LLM не нужны: фейковые провайдеры и модель)
npx office-agent validate                     # проверка манифеста и правил SDK
npx office-agent build                        # dist/handler.js и ui/dist
PORT=<порт> DATA_DIR=.data node dist/handler.js   # запуск собранного агента
npx office-agent test:acceptance              # приёмка по requirements/examples (нужны LLM и ключ поиска, ~15 минут)
```

Ключи для локального запуска — в `agents/deep-research/.env.local` (в git не попадает):
`SEARCH_API_KEY` (Tavily `tvly-…` или Serper, 40 hex), необязательный `SEARCH_API_KEY_2`, `OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN`.
Подробности и примеры `curl` — в `agents/deep-research/RUN.md`.
