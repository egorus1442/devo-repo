# office-agents

Репозиторий агентов Devo Офис: SDK, UI-кит, шаблон и сами агенты. Самостоятельный npm-workspace; монорепо Devo его не собирает.

```
packages/agent-sdk/   @office/agent-sdk: defineAgent, HTTP-сервер, ctx, CLI office-agent, JSON-схема agent.json
packages/office-ui/   @office/office-ui: React-компоненты, готовые блоки, Tailwind-пресет
template/             шаблон нового агента (копируется командой create)
agents/<slug>/        агенты (agent.json, src/handler.ts, ui/, tests/, requirements/, RUN.md)
Dockerfile.agent      общий образ: --build-arg AGENT_SLUG=<slug>
.gitlab-ci.yml        lint + unit + acceptance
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

- Агент содержит только бизнес-логику. LLM — `ctx.llm`, секреты — `ctx.secrets`, файлы — `ctx.files`.
- В `src/` запрещены `fetch`, `axios`, сетевые модули и `process.env`; в `ui/` — импорты не из `@office/office-ui` и свои CSS. Проверяет `office-agent validate`.
- Без LLM приёмка должна проходить, если примеры используют `exact` или `fields`; `llm_judge` требует `OFFICE_LLM_URL` и `OFFICE_AGENT_TOKEN`.
- Локальные ключи — в `.env.local` (не коммитится).
- После добавления агента запустите `npm install`, чтобы обновился `package-lock.json` (Dockerfile использует `npm ci`).

## Кто что меняет

| Путь | Кто |
| --- | --- |
| `packages/*`, `template/`, `Dockerfile.agent`, `.gitlab-ci.yml`, `scripts/` | только разработчик |
| `agents/<slug>/` | разработчик и Devo в режиме `office_agent` (только свой агент) |

Изменение пакетов запускает приёмку всех агентов — это защита от массовой поломки.
