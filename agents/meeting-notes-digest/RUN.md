# Как запустить и проверить

Все команды — из папки агента `agents/meeting-notes-digest/` репозитория `office-agents`.

```bash
npm install                      # один раз, в корне репозитория
npm run fetch-model              # один раз: модель распознавания речи (~163 МБ) в models/; входит и в npm run build
npx office-agent validate        # манифест, requirements/, запрещённые импорты
npm test                         # юнит-тесты (без сети и токенов; тесты с реальной моделью речи идут, только если установлен models/)
npm run lint                     # eslint src ui tests
npm run typecheck                # tsc --noEmit
npm run build                    # модель речи + dist/handler.js + ui/dist
npx office-agent test:acceptance # приёмка по requirements/examples, отчёт acceptance-report.json
npx office-agent dev             # агент на :8080 и UI (vite) на :5173
```

Ключи для локальной разработки кладите в `.env.local` (в git не попадает):
`OFFICE_LLM_URL`, `OFFICE_AGENT_TOKEN` и секреты из `agent.json`.

## Проверка вручную

Агент слушает порт `8080` (`PORT` меняет порт, `DATA_DIR` — каталог прогонов).

```bash
curl -s localhost:8080/health
curl -s -F text='Надо до пятницы позвонить поставщику' localhost:8080/runs   # {"runId":"..."}
curl -s -F text='Заметка после совещания' -F audio1=@note.m4a localhost:8080/runs  # текст + аудио, один результат
curl -s -F audio1=@note.wav -F audio2=@note2.mp3 localhost:8080/runs     # только аудио, до 10 файлов (audio1…audio10)
curl -s localhost:8080/runs/<runId>                  # status, progress, output.result
```

Аудио: `.m4a`, `.mp3`, `.wav`, `.ogg` (и `.webm`/`.mp4` — так пишет микрофон браузера), суммарно до 20 минут.
Без `models/` (нет сети при сборке) аудио отклоняется понятной ошибкой, текст работает.
UI: `http://localhost:8080/ui/` после `npx office-agent build`.

### Вручную

- **AC-6:** запись 10 минут (m4a/mp3/wav/ogg) должна обрабатываться меньше 5 минут; запись длиннее 20 минут — прогон `failed` с советом разделить запись.
- **AC-8:** тишина или пустой ввод — прогон `failed` с понятным текстом (красная плашка), результата нет.
- **Микрофон и «Скопировать»** проверяются в браузере по адресу `https://…` или `http://localhost` (во встроенном окне офиса нужны права `microphone` и `clipboard-write` у iframe; без последнего кнопка использует запасное копирование).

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
