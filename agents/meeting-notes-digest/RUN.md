# Как запустить и проверить

Все команды — из папки агента `agents/meeting-notes-digest/` репозитория `office-agents`.

```bash
npm install                      # один раз, в корне репозитория
npx office-agent validate        # манифест, requirements/, запрещённые импорты
npm test                         # юнит-тесты
npx office-agent test:acceptance # приёмка по requirements/examples, отчёт acceptance-report.json
npx office-agent dev             # агент на :8080 и UI (vite) на :5173
```

Ключи для локальной разработки кладите в `.env.local` (в git не попадает):
`OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN` и секреты из `agent.json`.

## Проверка вручную

Агент слушает порт `8080` (`PORT` меняет порт, `DATA_DIR` — каталог прогонов).

```bash
curl -s localhost:8080/health
curl -s -F text=привет localhost:8080/runs           # {"runId":"..."}
curl -s localhost:8080/runs/<runId>                  # status, progress, output
```

Файловое поле отправляется как файл: `curl -F file=@note.txt -F text=привет localhost:8080/runs`.
UI: `http://localhost:8080/ui/` после `npx office-agent build`.

## Запуск собранного агента

Без vite, как в контейнере: `npx office-agent build`, затем

```bash
PORT=8080 DATA_DIR=.data node dist/handler.js
```

## Сброс состояния

Прогоны и загруженные файлы лежат в `DATA_DIR`. Остановите агента и удалите каталог:

```bash
rm -rf .data acceptance-report.json
```

Добавили нового агента — выполните `npm install` в корне, чтобы обновился `package-lock.json`.
