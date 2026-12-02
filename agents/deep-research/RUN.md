# Как запустить и проверить

Все команды — из папки агента `agents/deep-research/` репозитория `office-agents`.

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
curl -s -X POST -H 'content-type: application/json' \
  -d '{"topic":"Найди все способы обороны от дронов и беспилотников на территории Украины и Европы"}' \
  localhost:8080/runs                                 # 202 {"runId":"..."}
curl -s localhost:8080/runs/<runId>                  # status, progress, output
```

Глубина и языки необязательны: `-d '{"topic":"…","depth":"Максимально подробно","languages":"украинский, английский"}'`.
Файлы отчёта (`report.docx`, `report.pdf`) лежат в `DATA_DIR/runs/<runId>/output/`; файла журнала поиска нет.
UI: `http://localhost:8080/ui/` после `npx office-agent build`.

Проверка экрана в `npx office-agent dev`: запустить любую тему → когда результат открыт, первой строкой карточки видна кнопка «Новый запуск» (до сводки и ссылок docx/pdf; ссылки скачиваются) → по нажатию форма пустая, запуск можно повторить без прокрутки. На экране нет пунктов «Что не удалось найти» и «Журнал поисковых вопросов».

## Секреты и время запуска

- `SEARCH_API_KEY` — ключ первого поискового сервиса: Tavily (`tvly-…`) или Serper (40 hex-символов).
- `SEARCH_API_KEY_2` — необязательный второй сервис; тогда вопросы чередуются между двумя.
- `OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN` — шлюз языковой модели (без него работают запасные варианты без модели).

Один запуск занимает 3–4,5 минуты и ограничен 270 с. Без ключа поиска запуск завершается быстро, отчёт честно пишет, что поиск не выполнялся.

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
