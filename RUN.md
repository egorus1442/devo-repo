# Как запустить и проверить

Монорепозиторий `office-agents` (npm workspaces, Node >= 22). Единственный агент — `agents/deep-research`;
подробности и ручная проверка — в `agents/deep-research/RUN.md`. БД и Docker не нужны.

## Установка

```bash
npm install                                  # в корне репозитория
cd agents/deep-research
npx office-agent validate                    # манифест, requirements/, запрещённые импорты
npx office-agent build                       # dist/handler.js и ui/dist
```

Ключи (`OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN`, `SEARCH_API_KEY`) — в `agents/deep-research/.env.local` (не в git). Без них агент работает на запасных вариантах.

## Запуск

Из `agents/deep-research/`, порт задаётся `PORT` (в окружении job — `$ORCH_HTTP_PORT`):

```bash
set -a; [ -f .env.local ] && . ./.env.local; set +a; PORT=$ORCH_HTTP_PORT DATA_DIR=.data exec node dist/handler.js
curl -s http://localhost:$ORCH_HTTP_PORT/health
```

## Тесты

Из `agents/deep-research/`:

```bash
npm test                          # vitest, юнит-тесты
npx office-agent test:acceptance  # приёмка по requirements/examples (acceptance-report.json)
```

## Линт

```bash
cd agents/deep-research && npm run lint      # eslint src ui tests
cd agents/deep-research && npm run typecheck # tsc --noEmit
```

## Сброс состояния

Остановить агента, затем из `agents/deep-research/`:

```bash
rm -rf .data acceptance-report.json
```

После этого заново выполнить «Установку» (`npm install`, `build`).
