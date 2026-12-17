import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { AgentLlm, ChatContentPart, ChatMessage, ChatOptions } from '@office/agent-sdk';
import { createTestContext, type MockReplyInput } from '@office/agent-sdk/testing';
import manifest from '../agent.json';
import type { Deps } from '../src/research';
import type { PageText, ReadOptions, SearchHit, SearchOptions, SearchProvider } from '../src/search/types';

export const DRONES_TOPIC = 'Найди все способы обороны от дронов и беспилотников на территории Украины и Европы';
export const INVESTIGATION_TOPIC =
  'На месте падения обнаружен блок телеметрии с герметичным 12-пиновым разъёмом и обогревом кварца; установи вероятное изделие и происхождение узла';

/** Имена файлов, которые прогон выдал в output/ (кроме служебного output.json). */
export function outputFiles(ctx: { runDir: string }): string[] {
  return readdirSync(path.join(ctx.runDir, 'output')).filter((name) => name !== 'output.json').sort();
}

/** Контекст теста с манифестом агента, ключами в env, файлами в input/ и заготовленными ответами на паузу. */
export function testContext(
  env: Record<string, string> = {},
  extra: { inputFiles?: Record<string, Buffer | string>; replies?: MockReplyInput[] } = {},
) {
  return createTestContext({
    manifest: manifest as never,
    env,
    inputFiles: extra.inputFiles,
    replies: extra.replies,
  });
}

export interface ProviderCall {
  provider: string;
  query: string;
  options: SearchOptions;
}

export interface ReadCall {
  provider: string;
  urls: string[];
  options: ReadOptions;
}

/** Текст «прочитанной» страницы: по нему тесты проверяют, что извлечение получило полный текст, а не сниппет. */
export const PAGE_MARK = 'ПОЛНЫЙ ТЕКСТ СТРАНИЦЫ';

/** Фейковый поисковый сервис Tavily: фиксирует вызовы и одновременность, возвращает по 3 результата с доменов группы. */
export function fakeProvider(
  label: string,
  calls: ProviderCall[],
  opts: { fail?: string | ((query: string) => boolean); error?: Error; reads?: ReadCall[]; readError?: Error } = {},
): SearchProvider & { maxConcurrent: number } {
  let active = 0;
  const provider = {
    id: 'tavily' as const,
    label,
    maxConcurrent: 0,
    async read(urls: string[], options: ReadOptions): Promise<PageText[]> {
      opts.reads?.push({ provider: label, urls, options });
      await Promise.resolve();
      if (opts.readError) throw opts.readError;
      return urls.map((url) => ({
        url,
        text: `${PAGE_MARK} ${url}\nВ документе приведены характеристики, сроки серийного производства и объёмы поставок. `.repeat(4),
      }));
    },
    async search(query: string, options: SearchOptions): Promise<SearchHit[]> {
      active += 1;
      provider.maxConcurrent = Math.max(provider.maxConcurrent, active);
      calls.push({ provider: label, query, options });
      try {
        await Promise.resolve();
        if (opts.error) throw opts.error;
        if (opts.fail) throw Object.assign(new Error('boom'), { status: 500 });
        const domains = options.includeDomains.length > 0 ? options.includeDomains : ['example.org', 'blog.example.net'];
        return [0, 1, 2].map((i) => {
          const slug = query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40);
          return {
            url: `https://${domains[i % domains.length]}/${slug}-${i}`,
            title: `Материал ${i + 1}: ${query}`,
            snippet: `Результат ${i + 1} по запросу «${query}»: описаны характеристики, сроки и поставки.`,
          };
        });
      } finally {
        active -= 1;
      }
    },
  };
  return provider;
}

/** Вопросы плана фейковой модели в порядке составления: по ним проверяют, что порядок отправки перемешан. */
export const PLAN_QUESTIONS: Array<[string, string, string]> = [
  ['jammer systems small UAS', 'en', 'web'],
  ['net guns capture systems', 'en', 'web'],
  ['acoustic sensor arrays detection', 'en', 'web'],
  ['RF jamming effectiveness study', 'en', 'science'],
  ['laser dazzler optics research', 'en', 'science'],
  ['interceptor net launcher patent', 'en', 'patents'],
  ['radar micro-doppler classification patent', 'en', 'patents'],
  ['EDA tender counter-UAS systems', 'en', 'procurement'],
  ['RUSI report short range air defence', 'en', 'thinktank'],
  ['CSIS analysis electronic warfare lessons', 'en', 'thinktank'],
  ['interceptor drones news', 'en', 'news'],
  ['export control list unmanned systems', 'en', 'registries'],
  ['reddit FPV jamming discussion', 'en', 'forums'],
  ['засоби РЕБ проти малих літальних апаратів', 'uk', 'web'],
  ['Prozorro закупівля засобів РЕБ', 'uk', 'procurement'],
  ['Повітряні сили збили шахеди новини', 'uk', 'news'],
  ['доповідь міністерства про мобільні вогневі групи', 'uk', 'thinktank'],
  ['мобильные огневые группы тактика', 'ru', 'web'],
  ['сетки для защиты техники и окопов', 'ru', 'web'],
  ['лазерное оружие исследование мощность', 'ru', 'science'],
  ['телеграм канал РЭБ обсуждение', 'ru', 'telegram'],
  ['Abfangdrohnen Bundeswehr Beschaffung', 'de', 'procurement'],
  ['Flugabwehr Gepard Munition Nachrichten', 'de', 'news'],
  ['Radar Erkennung kleine Flugobjekte', 'de', 'web'],
];

export type LlmCallKind =
  | 'secretary'
  | 'supervisor'
  | 'orchestrator'
  | 'plan'
  | 'extract'
  | 'followup'
  | 'calc'
  | 'reflection'
  | 'synth';

/** Вопросы добора фейковой модели: первый повторяет план, второй раскрывает тему — оба должны быть отклонены. */
export const FOLLOWUP_QUESTIONS = [
  { q: 'battery cell production timeline report', lang: 'en', group: 'thinktank', recency: 'year' },
  { q: '"MIL-DTL-38999" connector datasheet', lang: 'en', group: 'web', exact: true },
  { q: 'государственная статистика поставок компонентов', lang: 'ru', group: 'registries', recency: 'decade' },
  { q: 'jammer systems small UAS', lang: 'en', group: 'web' },
  { q: 'дроны оборона Украина Европа', lang: 'ru', group: 'web' },
];

export interface FakeLlmOptions {
  /** Вызовы, на которых модель «падает». */
  failOn?: LlmCallKind[];
  available?: boolean;
  /** Режим, который вернёт Секретарь (по умолчанию overview; если тема совпадает с INVESTIGATION_TOPIC — investigation). */
  secretaryMode?: 'overview' | 'investigation';
  /** Нужно ли Секретарю задать вопросы в режиме investigation. */
  askQuestions?: boolean;
  calls?: Array<{ kind: string; model?: string; text: string; contentParts?: ChatContentPart[] }>;
  /** Ответ модуля Рефлексии по номеру прохода (1, 2, …); по умолчанию — STOP без follow-up. */
  reflection?: (pass: number, user: string) => Record<string, unknown>;
}

function contentToText(content: string | ChatContentPart[] | undefined): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (p.type === 'text' ? p.text : `[image:${p.image_url.url.slice(0, 32)}]`)).join('\n');
}

function kindOf(messages: ChatMessage[]): LlmCallKind {
  const system = contentToText(messages[0]?.content);
  if (system.startsWith('Ты — Секретарь')) return 'secretary';
  if (system.includes('Главный агент-диспетчер')) return 'supervisor';
  if (system.startsWith('Ты — Главный исследователь')) return 'orchestrator';
  if (system.startsWith('Ты — планировщик')) return 'plan';
  if (system.startsWith('Ты извлекаешь')) return 'extract';
  if (system.startsWith('Ты — ведущий аналитик')) return 'followup';
  if (system.includes('инженер-вычислитель модуля точных расчётов')) return 'calc';
  if (system.startsWith('Ты — модуль Рефлексии')) return 'reflection';
  return 'synth';
}

/** URL источников из запроса на сведение (строки вида «[S3] название — https://…»). */
export function promptUrls(user: string): string[] {
  return [...user.matchAll(/^\[S\d+\] .* — (https?:\/\/\S+)$/gm)].map((m) => m[1]!);
}

/**
 * Ответ фейковой модели на сведение: Markdown с ловушками, которые должен вычистить код —
 * сноски [1] и [S2], выдуманная ссылка, некорректная диаграмма и собственный раздел «Источники».
 */
export function synthMarkdown(user: string): string {
  const urls = promptUrls(user);
  const investigation = user.includes('Версии, которые нужно разобрать');
  const versions = investigation
    ? [
        '## Версии',
        '',
        '| Версия | Вероятность | Почему |',
        '|---|---|---|',
        '| Бортовой модем с термостабилизацией | высокая | Совпадает схема обогрева и разъём |',
        '| Промышленный радиомодем | средняя | Схожий температурный диапазон, иная распиновка |',
        '| Спутниковый OEM-модуль | низкая | Другие порты |',
        '',
        '### Бортовой модем с термостабилизацией',
        '',
        `Совпадают схема термостабилизации и 12-контактный герметичный интерфейс, см. [описание узла](${urls[0]}).`,
        '',
      ]
    : [];
  return [
    '# Как защищаются от малых дронов',
    '',
    '> Основу обороны составляют средства радиоэлектронной борьбы и кинетические перехватчики [1]. Их комбинируют под тип угрозы.',
    '',
    ...versions,
    '## Радиоэлектронная борьба',
    '',
    `Подавление каналов связи и навигации описано в [открытом обзоре](${urls[0]}) [S2]. Выдуманная [ссылка](https://invented.example.com/fake) не должна остаться.`,
    '',
    '```flow',
    '{"title":"Цепочка перехвата","nodes":[{"id":"d","label":"Обнаружение"},{"id":"e","label":"Подавление"},{"id":"k","label":"Перехват"}],"edges":[{"from":"d","to":"e"},{"from":"e","to":"k"}]}',
    '```',
    '',
    '## Кинетические средства',
    '',
    `Перехватчики и сети работают на малой дальности, подробности — в [отчёте](${urls[1] ?? urls[0]}) [2, 3].`,
    '',
    '| Средство | Дальность |',
    '|---|---|',
    '| Сетевой перехватчик | 1 км |',
    '',
    '```chart',
    '{"type":"bar","labels":["A","B"],"series":[{"name":"x","values":["много"]}]}',
    '```',
    '',
    '```chart',
    '{"type":"bar","title":"Дальность, км","labels":["Сети","РЭБ"],"series":[{"name":"км","values":[1,5]}]}',
    '```',
    '',
    '## Источники',
    '',
    '1. Ссылка, которую модель дописала сама',
  ].join('\n');
}

/** Фейковая модель, отвечающая по виду запроса (Секретарь / Главный исследователь / план / извлечение / сведение). */
export function fakeLlm(options: FakeLlmOptions = {}): AgentLlm {
  let reflectionPass = 0;
  const llm: AgentLlm = {
    available: options.available ?? true,
    async chat(messages: ChatMessage[], opts?: ChatOptions) {
      const kind = kindOf(messages);
      const rawUser = messages[1]?.content;
      const user = contentToText(rawUser);
      options.calls?.push({
        kind,
        model: opts?.model,
        text: `${contentToText(messages[0]?.content)}\n${user}`,
        contentParts: Array.isArray(rawUser) ? rawUser : undefined,
      });
      if (options.failOn?.includes(kind)) throw new Error('llm down');

      if (kind === 'secretary') {
        const isInvestigation =
          options.secretaryMode === 'investigation' ||
          (options.secretaryMode === undefined && user.includes('блок телеметрии'));
        const shouldAsk = options.askQuestions ?? isInvestigation;
        return JSON.stringify({
          mode: isInvestigation ? 'investigation' : 'overview',
          objective: isInvestigation
            ? 'Установить вероятный тип изделия и происхождение блока телеметрии с 12-пиновым разъёмом и обогревом кварца'
            : DRONES_TOPIC,
          knownFacts: isInvestigation ? ['Герметичный 12-пиновый разъём', 'Цепь обогрева опорного кварцевого генератора'] : [],
          attachmentSummaries: user.includes('[image:')
            ? [{ name: 'board.png', summary: 'Плата с металлическим экраном TCXO и круглым 12-контактным разъёмом' }]
            : [],
          prompt: 'Уточните 2–3 детали находки, чтобы отсеять неподходящие версии',
          questions:
            isInvestigation && shouldAsk
              ? [
                  {
                    id: 'voltage',
                    question: 'Какое напряжение питания или номинал входного стабилизатора виден на плате?',
                    hint: 'Позволяет разделить бортовые сети 12 В и 27 В',
                    options: ['5 В / 12 В', '24–28 В', 'Неизвестно'],
                  },
                  {
                    id: 'markings',
                    question: 'Есть ли сохранившиеся маркировки на чипах или разъёме?',
                    hint: 'По серии разъёма можно установить стандарт (MIL-DTL, СНЦ, M12)',
                  },
                  {
                    id: 'region_date',
                    question: 'В каком районе и в какой период обнаружен узел?',
                    hint: 'Сужает перечень применявшихся модификаций',
                  },
                ]
              : [],
          assumptions: isInvestigation ? ['При отсутствии маркировок рассматриваются как военные, так и промышленные серии разъёмов.'] : [],
        });
      }

      if (kind === 'supervisor') {
        if (user.includes('История вызовов модулей: пока нет') && user.includes('deep_search')) {
          return JSON.stringify({
            action: 'call_tools',
            calls: [{ tool: 'deep_search', reason: 'первичный поиск', args: { mode: 'broad' } }],
          });
        }
        return JSON.stringify({ action: 'write_report' });
      }

      if (kind === 'reflection') {
        reflectionPass += 1;
        return JSON.stringify(
          options.reflection?.(reflectionPass, user) ?? { verdicts: [], decision: 'STOP', reason: 'Данных достаточно', followUps: [], pivotHypotheses: [] },
        );
      }

      if (kind === 'calc') {
        return JSON.stringify({
          title: 'Тестовый расчёт',
          code: "RESULT = {'range_km': round(float(INPUT.get('parameters', {}).get('v', 100)) * 1.5, 2)}",
        });
      }

      if (kind === 'orchestrator') {
        return JSON.stringify({
          hypotheses: [
            {
              id: 'H1',
              title: 'Бортовой модем дальнобойного БПЛА с термостабилизацией OCXO/TCXO',
              thesis: 'Обогрев кварца и 12-пиновый герметичный разъём характерны для помехозащищённых навигационно-телеметрических блоков высотных БПЛА.',
              verifyWhat: ['патенты на термостабилизацию генераторов БПЛА', 'закупки 12-контактных разъёмов M12/MIL'],
            },
            {
              id: 'H2',
              title: 'Промышленный радиомодем ретранслятора арктического исполнения',
              thesis: 'Узел заимствован из гражданской телеметрии ТЭК с холодным пуском до -40 °C.',
              verifyWhat: ['каталоги промышленных УКВ/СВЧ модемов', 'реестры сертификации оборудования связи'],
            },
            {
              id: 'H3',
              title: 'Модуль спутникового терминала стороннего поставщика',
              thesis: 'Нестандартная доработка серийного коммерческого OEM-модуля под герметичный корпус.',
              verifyWhat: ['технические разборы аналитических центров', 'обсуждения реверс-инжиниринга на профильных форумах'],
            },
          ],
          languages: ['en', 'ru', 'uk'],
          assumptions: [],
          concepts: [
            { name: 'телеметрия', variants: ['телеметр', 'telemetry', 'transceiver', 'радиомодем'] },
            { name: 'разъём', variants: ['разъем', 'разъём', 'пинов', 'connector', '12-pin', 'circular'] },
            { name: 'кварц', variants: ['кварц', 'обогрев', 'tcxo', 'ocxo', 'oscillator', 'heater'] },
          ],
          sections: ['Конструктивные признаки узла', 'Сравнение серийных платформ и поставок'],
          questions: [
            { q: 'heated TCXO oscillator module datasheet', lang: 'en', group: 'science', hypothesisId: 'H1' },
            { q: 'oven controlled oscillator UAV navigation patent', lang: 'en', group: 'patents', hypothesisId: 'H1' },
            { q: 'waterproof 12-pin circular connector mil spec', lang: 'en', group: 'web', hypothesisId: 'H1' },
            { q: 'RUSI report unmanned avionics components', lang: 'en', group: 'thinktank', hypothesisId: 'H1' },
            { q: 'defense tender telemetry transceiver module', lang: 'en', group: 'procurement', hypothesisId: 'H1' },
            { q: 'industrial radio modem cold start -40C', lang: 'en', group: 'web', hypothesisId: 'H2' },
            { q: 'export control dual-use RF transceiver list', lang: 'en', group: 'registries', hypothesisId: 'H2' },
            { q: 'satellite OEM modem pinout discussion', lang: 'en', group: 'forums', hypothesisId: 'H3' },
            { q: 'avionics component teardown news', lang: 'en', group: 'news', hypothesisId: 'H3' },
            { q: 'термостабилизированный генератор радиолиния статья', lang: 'ru', group: 'science', hypothesisId: 'H1' },
            { q: 'патент подогрев опорного генератора приемопередатчик', lang: 'ru', group: 'patents', hypothesisId: 'H1' },
            { q: 'тендер закупка герметичных разъемов 12 контактов', lang: 'ru', group: 'procurement', hypothesisId: 'H2' },
            { q: 'промышленный радиомодем северное исполнение характеристики', lang: 'ru', group: 'web', hypothesisId: 'H2' },
            { q: 'разбор бортовой электроники телеграм обсуждение', lang: 'ru', group: 'telegram', hypothesisId: 'H3' },
            { q: 'огляд компонентів зв’язку аналітичний звіт', lang: 'uk', group: 'thinktank', hypothesisId: 'H1' },
            { q: 'Prozorro закупівля радіомодемів телеметрії', lang: 'uk', group: 'procurement', hypothesisId: 'H2' },
            { q: 'новини дослідження уламків електроніки', lang: 'uk', group: 'news', hypothesisId: 'H3' },
            { q: 'герметичний роз’єм 12 контактів специфікація', lang: 'uk', group: 'web', hypothesisId: 'H2' },
            { q: 'shielded RF module heater circuit design', lang: 'en', group: 'web', hypothesisId: 'H1' },
            { q: 'ruggedized telemetry link connector pinout', lang: 'en', group: 'web', hypothesisId: 'H3' },
          ],
          reserve: [
            { q: 'low phase noise OCXO vibration study', lang: 'en', group: 'science', hypothesisId: 'H1' },
            { q: 'промышленная телеметрия герметичный корпус обзор', lang: 'ru', group: 'web', hypothesisId: 'H2' },
          ],
          extraSources: [{ name: 'CAR Conflict Armament Research', domain: 'conflictarmament.com', group: 'thinktank', why: 'отчёты по маркировкам узлов' }],
        });
      }

      if (kind === 'plan') {
        return JSON.stringify({
          languages: ['uk', 'en', 'ru', 'de'],
          assumptions: [],
          concepts: [
            { name: 'дроны', variants: ['дрон', 'беспилот', 'бпла', 'drone', 'uav', 'uas', 'безпілотник'] },
            { name: 'оборона', variants: ['оборона', 'защита', 'defense', 'defence', 'захист'] },
            { name: 'Украина', variants: ['украина', 'ukraine', 'україна'] },
            { name: 'Европа', variants: ['европа', 'europe', 'європа'] },
          ],
          sections: ['Радиоэлектронная борьба', 'Кинетические средства'],
          questions: PLAN_QUESTIONS.map(([q, lang, group]) => ({ q, lang, group })),
          reserve: [{ q: 'ammunition shortage counter air', lang: 'en', group: 'web' }],
          extraSources: [{ name: 'Центр оборонных инноваций', domain: 'brave1.gov.ua', group: 'thinktank', why: 'каталог украинских разработок' }],
        });
      }

      if (kind === 'followup') {
        return JSON.stringify({ gaps: ['Нет первоисточников по срокам производства'], questions: FOLLOWUP_QUESTIONS });
      }

      const ids = [...user.matchAll(/\[S(\d+)\]/g)].map((m) => Number(m[1]));
      if (kind === 'extract') {
        return JSON.stringify({ facts: ids.slice(0, 2).map((id) => ({ text: `Факт по источнику ${id}: найдены характеристики и сроки поставки.`, sources: [id] })) });
      }

      return synthMarkdown(user);
    },
    async chatRaw() {
      throw new Error('не используется');
    },
  };
  return llm;
}

export function makeDeps(partial: Partial<Deps> & { providers: SearchProvider[] }): Deps & { sleeps: number[] } {
  const sleeps: number[] = [];
  let seed = 7;
  return {
    providerNotes: [],
    secretValues: [],
    llm: fakeLlm(),
    rng: () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    now: Date.now,
    ...partial,
    sleeps,
  };
}
