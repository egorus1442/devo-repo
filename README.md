# office-agents

Репозиторий агентов Devo Офис: SDK, UI-кит, шаблон и сами агенты. Самостоятельный npm-workspace; монорепо Devo его не собирает.

```
packages/agent-sdk/   @office/agent-sdk: defineAgent, HTTP-сервер, ctx, CLI office-agent, JSON-схема agent.json
packages/office-ui/   @office/office-ui: React-компоненты, готовые блоки, Tailwind-пресет
template/             шаблон нового агента (копируется командой create)
agents/<slug>/        агенты (agent.json, src/handler.ts, ui/, tests/, requirements/, RUN.md)
Dockerfile.agent      общий образ: --build-arg AGENT_SLUG=<slug>
.github/workflows/    CI: lint + unit + acceptance
```

## Команды

```bash
npm install
npm run build                 # SDK и UI-кит (нужно перед lint/test агентов)
npm run lint
npm test
npm run validate:all          # validate во всех агентах
npm run test:acceptance:all   # приёмка всех агентов

npx office-agent create <slug> --name "Имя" --description "Описание"
cd agents/<slug>
npx office-agent dev | validate | test:acceptance | build
```

Сборка образа: `docker build -f Dockerfile.agent --build-arg AGENT_SLUG=excel-summary -t office-agent-excel-summary:dev .`

## Правила

- Агент содержит только бизнес-логику. LLM — `ctx.llm`, секреты — `ctx.secrets`, файлы — `ctx.files`, поиск по документам — `ctx.rag`.
- Модель выбирается уровнем, а не именем: `ctx.llm.chat(messages, { model: 'smart' })`. `fast` (по умолчанию) — короткие ответы, извлечение и простые тексты; `smart` — сложные рассуждения, длинный контекст, большие документы с аккуратным форматированием. Конкретные модели за уровнями задаёт платформа; имена моделей провайдера шлюз отклоняет.
- `ctx.rag` нужен, когда агенту надо искать по документам пользователя, которые не помещаются в один запрос к модели, или ссылаться на источник (файл, раздел, строки таблицы). Короткие документы проще отдать модели целиком через `ctx.files.readText`.

  ```ts
  await ctx.rag.addFile(input.file); // txt, md, docx, pdf, xlsx, csv; docId по умолчанию — имя файла
  await ctx.rag.addText('brief', input.text, { title: 'Бриф' }); // повтор с тем же текстом ничего не меняет
  const hits = await ctx.rag.search('сроки поставки', { k: 5 });
  const context = hits.map((h) => `[${h.title}] ${h.text}`).join('\n\n');
  const answer = await ctx.llm.chat([{ role: 'user', content: `Контекст:\n${context}\n\nВопрос: ...` }]);
  ```

  Ограничения: хранилище своё на каждый прогон и не удаляется автоматически (`ctx.rag.clear()` — вручную); лимиты — документ до 5 МБ текста, прогон до 20 МБ и 10 000 фрагментов (при превышении — `RagError` со статусом 413). Без платформы (`OFFICE_RAG_URL` не задан, `ctx.rag.available === false`, или она ответила 503) работает локальный режим: та же нарезка, поиск по ключевым словам (BM25) без эмбеддингов, данные в `.rag/` папки прогона; в лог прогона пишется одно предупреждение. В юнит-тестах `createTestContext` даёт `ctx.rag` в памяти.
- Для чтения сканов и PDF без текста используйте `ctx.documents.ocr`. Он вызывается явно, независимо от RAG. Для анализа изображения без постраничного OCR используйте мультимодальный запрос через `ctx.llm`.
- В `src/` запрещены `fetch`, `axios`, сетевые модули и `process.env`; в `ui/` — импорты не из `@office/office-ui` и свои CSS. Проверяет `office-agent validate`.
- Без LLM приёмка должна проходить, если примеры используют `exact` или `fields`; `llm_judge` требует `OFFICE_LLM_URL` и `OFFICE_AGENT_TOKEN`.
- Локальные ключи — в `.env.local` (не коммитится).
- После добавления агента запустите `npm install`, чтобы обновился `package-lock.json` (Dockerfile использует `npm ci`).

### Руководства инструментов

Добавьте используемые идентификаторы в массив `capabilities` файла `agent.json`. В [каталоге SDK](packages/agent-sdk/docs/tools) каждый файл назван по идентификатору. Открывайте только нужные для задачи руководства. Примеры — фрагменты асинхронного обработчика с аргументом `ctx: AgentContext`. Указанные в них файлы должны быть доступны в текущем прогоне.

- [Модели](packages/agent-sdk/docs/tools/llm.md), [эмбеддинги](packages/agent-sdk/docs/tools/embeddings.md), [RAG](packages/agent-sdk/docs/tools/rag.md).
- [Чтение](packages/agent-sdk/docs/tools/documents.read.md), [PDF](packages/agent-sdk/docs/tools/documents.pdf.md), [DOCX](packages/agent-sdk/docs/tools/documents.docx.md).
- [OCR и пример обработки заказа](packages/agent-sdk/docs/tools/ocr.md), [речь](packages/agent-sdk/docs/tools/audio.md), [расчёты](packages/agent-sdk/docs/tools/compute.md), [поиск](packages/agent-sdk/docs/tools/web.md).

Для нового инструмента добавьте руководство с примерами в блоках `ts` и идентификатор в схему манифеста. Команда `npm test -w @office/agent-sdk -- toolGuides` проверяет типы и запускает блоки с тестовыми данными. Она также входит в `npm test` на CI. Платные сервисы подменены. Файлы, поиск в памяти и тестовый Python работают локально.

## Кто что меняет

| Путь | Кто |
| --- | --- |
| `packages/*`, `template/`, `Dockerfile.agent`, `.github/`, `scripts/` | только разработчик |
| `agents/<slug>/` | разработчик и Devo в режиме `office_agent` (только свой агент) |

Изменение пакетов запускает приёмку всех агентов — это защита от массовой поломки.
