# Как запустить и проверить

Все команды — из папки агента `agents/deep-research/` репозитория `office-agents`, если не сказано иное.
Docker не нужен: БД нет, состояние лежит в `DATA_DIR`.

## Установка

```bash
npm install                      # один раз, в корне репозитория
npx office-agent validate        # манифест, requirements/, запрещённые импорты
npx office-agent build           # собирает dist/handler.js и ui/dist
```

Ключи для локальной разработки кладите в `.env.local` (в git не попадает):
`OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN` и секреты из `agent.json`.

## Запуск

Собранный агент (как в контейнере, без vite). Порт задаётся через `PORT`, каталог прогонов — через `DATA_DIR`:

```bash
set -a; [ -f .env.local ] && . ./.env.local; set +a; PORT=8080 DATA_DIR=.data exec node dist/handler.js
```

Режим разработки (агент на :8080 и UI на :5173): `npx office-agent dev`.

Для оркестратора порт — `PORT=$ORCH_HTTP_PORT` (в примере ниже — 21000).

### Проверка вручную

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

### Секреты и время запуска

- `SEARCH_API_KEY` — ключ первого поискового сервиса: Tavily (`tvly-…`) или Serper (40 hex-символов).
- `SEARCH_API_KEY_2` — необязательный второй сервис; тогда вопросы чередуются между двумя.
- `OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN` — шлюз языковой модели (без него работают запасные варианты без модели).

Один запуск занимает 3–4,5 минуты и ограничен 270 с. Без ключа поиска запуск завершается быстро, отчёт честно пишет, что поиск не выполнялся.

## Тесты

```bash
npm test                         # юнит-тесты (vitest run)
npx office-agent test:acceptance # приёмка по requirements/examples, отчёт acceptance-report.json
```

## Линт

```bash
npm run lint                     # eslint src ui tests
npm run typecheck                # tsc --noEmit
```

## Сброс состояния

Прогоны и загруженные файлы лежат в `DATA_DIR`. Остановите агента и удалите каталог:

```bash
rm -rf .data acceptance-report.json
```

Добавили нового агента — выполните `npm install` в корне, чтобы обновился `package-lock.json`.
