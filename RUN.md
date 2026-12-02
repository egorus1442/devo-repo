# Как запустить и проверить

Монорепозиторий `office-agents`. Проект для запуска и проверки — агент `agents/deep-research/`
(подробности — в `agents/deep-research/RUN.md`). Docker не нужен. БД нет.
Команды агента запускаются из `agents/deep-research/`, установка — из корня.

## Установка

```bash
npm install                          # из корня репозитория
cd agents/deep-research
npx office-agent validate            # манифест, requirements/, запрещённые импорты
npx office-agent build               # собирает dist/handler.js и ui/dist
```

Секреты для локального запуска — в `agents/deep-research/.env.local` (в git не попадает).

## Запуск

Из `agents/deep-research/`, без обёртки в `&`/nohup (порт задаёт оркестратор, `ORCH_HTTP_PORT`):

```bash
set -a; [ -f .env.local ] && . ./.env.local; set +a; PORT=$ORCH_HTTP_PORT DATA_DIR=.data exec node dist/handler.js
```

Проверка: `curl -s http://localhost:$ORCH_HTTP_PORT/health`
(без `ORCH_HTTP_PORT` агент слушает `8080`).

## Тесты

Из `agents/deep-research/`:

```bash
npm test                             # vitest, юнит-тесты
npx office-agent test:acceptance     # приёмка, отчёт acceptance-report.json
```

## Линт

Из `agents/deep-research/`:

```bash
npm run lint                         # eslint src ui tests
npm run typecheck                    # tsc --noEmit
```

## Сброс состояния

Остановите агента, затем из `agents/deep-research/`:

```bash
rm -rf .data acceptance-report.json
npx office-agent build               # пересобрать dist/ при необходимости
```

Прогоны и загруженные файлы лежат только в `DATA_DIR` (`.data`); БД, кэшей и томов нет.
