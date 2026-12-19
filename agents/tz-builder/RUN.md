# Как запустить и проверить

Все команды — из папки агента `agents/tz-builder/` репозитория `office-agents`, если не сказано иное.
Docker не нужен: БД нет, состояние лежит в `DATA_DIR`.

## Установка

```bash
npm install                      # один раз, в корне репозитория
npx office-agent validate        # манифест, requirements/, запрещённые импорты
npx office-agent build           # собирает dist/handler.js и ui/dist
```

Ключи для локальной разработки кладите в `.env.local` (в git не попадает):

```bash
OFFICE_LLM_URL=…                 # шлюз языковой модели
OFFICE_AGENT_TOKEN=…             # токен агента для шлюза
OFFICE_RAG_URL=…                 # необязательно: RAG-сервис платформы
TELEGRAM_BOT_TOKEN=…             # необязательно: см. «Telegram»
TELEGRAM_ALLOWED_USERS=…
```

Без `OFFICE_LLM_URL` агент не сможет вести интервью (все шаги идут на `smart`). Без `OFFICE_RAG_URL` `ctx.rag` автоматически работает локально: поиск по ключевым словам, данные в служебной папке прогона (в лог пишется предупреждение). Для проверки настоящего RAG задайте `OFFICE_RAG_URL` на стенде платформы.

## Запуск

Режим разработки (агент на :8080 и UI на :5173):

```bash
npx office-agent dev
```

Собранный агент (как в контейнере, без vite). Порт задаётся через `PORT`, каталог прогонов — через `DATA_DIR`:

```bash
set -a; [ -f .env.local ] && . ./.env.local; set +a; PORT=8080 DATA_DIR=.data exec node dist/handler.js
```

UI: `http://localhost:8080/ui/` после `npx office-agent build`.

### Проверка вручную

Интервью — это диалог: прогон встаёт в `needs_input` после каждого вопроса, ответ уходит в `POST /runs/<runId>/reply`.

```bash
curl -s localhost:8080/health
curl -s -X POST -H 'content-type: application/json' \
  -d '{"task":"Хочу агента, который отвечает клиентам интернет-магазина, где их заказ"}' \
  localhost:8080/runs                                 # 202 {"runId":"..."}
curl -s localhost:8080/runs/<runId>                    # status: needs_input, вопрос id=answer
curl -s -X POST -H 'content-type: application/json' \
  -d '{"answers":{"answer":"Клиенты часто спрашивают про статус заказа"}}' \
  localhost:8080/runs/<runId>/reply
curl -s -X POST -H 'content-type: application/json' \
  -d '{"answers":{},"skipped":true}' localhost:8080/runs/<runId>/reply   # «Продолжить с тем, что есть»
```

Материалы прикладываются как файлы: `curl -F task=привет -F materials=@Регламент.docx localhost:8080/runs`. Файлы версий (`ТЗ_v1.md`, `.docx`, `.pdf`, `changelog.md`) лежат в `DATA_DIR/runs/<runId>/output/`.

## Тесты

```bash
npm test                         # юнит-тесты (vitest run)
npx office-agent test:acceptance # приёмка по requirements/examples, отчёт acceptance-report.json
```

Приёмка использует `llm_judge` и ходит в LLM: нужны `OFFICE_LLM_URL` и `OFFICE_AGENT_TOKEN` в `.env.local`. 8 примеров идут последовательно, у каждого несколько десятков вызовов `smart`, поэтому прогон долгий. Заготовленные ответы заказчика берутся из `replies` в `case.json`; когда они кончаются, приёмка жмёт «Продолжить с тем, что есть», и агент завершает прогон со статусом «Черновик» (в примере 08 ответы доходят до «Подтверждаю»). Файлы материалов примеров (`Регламент_возвратов.docx`, `FAQ_онбординг.xlsx`) лежат в `examples/*/input/`.

## Линт

```bash
npm run lint                     # eslint src ui tests
npm run typecheck                # tsc --noEmit
```

## Telegram

Встроенный бот SDK включается секретами из `agent.json`:

- `TELEGRAM_BOT_TOKEN` — токен бота от @BotFather;
- `TELEGRAM_ALLOWED_USERS` — кто может пользоваться: @ники и/или числовые ID через запятую.

Локально их кладут в `.env.local`, на стенде задают как секреты агента в Офисе. Токен нигде не печатайте и не коммитьте. Первое сообщение пользователя становится `task`, документы прикладываются файлами, вопросы приходят с вариантами кнопками, ответ — кнопкой или текстом (можно с файлом). Проверьте на реальном боте полный путь: задача, документ, интервью, черновик, правка, «Подтверждаю», файлы результата.

## Сброс состояния

Прогоны, загруженные файлы и локальное RAG-хранилище лежат в `DATA_DIR`. Остановите агента и удалите каталог:

```bash
rm -rf .data acceptance-report.json
```

Добавили нового агента — выполните `npm install` в корне, чтобы обновился `package-lock.json`.
