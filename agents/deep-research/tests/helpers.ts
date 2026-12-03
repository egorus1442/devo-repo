import { readdirSync } from 'node:fs';
import path from 'node:path';
import type { AgentLlm, ChatMessage, ChatOptions } from '@office/agent-sdk';
import { createTestContext } from '@office/agent-sdk/testing';
import manifest from '../agent.json';
import type { Deps } from '../src/research';
import type { SearchHit, SearchOptions, SearchProvider } from '../src/search/types';

export const DRONES_TOPIC = 'Найди все способы обороны от дронов и беспилотников на территории Украины и Европы';

/** Имена файлов, которые прогон выдал в output/ (кроме служебного output.json). */
export function outputFiles(ctx: { runDir: string }): string[] {
  return readdirSync(path.join(ctx.runDir, 'output')).filter((name) => name !== 'output.json').sort();
}

/** Контекст теста с манифестом агента и (по желанию) ключами в env. */
export function testContext(env: Record<string, string> = {}) {
  return createTestContext({ manifest: manifest as never, env });
}

export interface ProviderCall {
  provider: string;
  query: string;
  options: SearchOptions;
}

/** Фейковый поисковый сервис: фиксирует вызовы и одновременность, возвращает по 3 результата с доменов группы. */
export function fakeProvider(
  label: string,
  calls: ProviderCall[],
  opts: { fail?: string | ((query: string) => boolean); error?: Error } = {},
): SearchProvider & { maxConcurrent: number } {
  let active = 0;
  const provider = {
    id: 'tavily' as const,
    label,
    maxConcurrent: 0,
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

export interface FakeLlmOptions {
  /** Вызовы, на которых модель «падает». */
  failOn?: Array<'plan' | 'extract' | 'synth'>;
  available?: boolean;
  calls?: Array<{ kind: string; model?: string; text: string }>;
}

function kindOf(messages: ChatMessage[]): 'plan' | 'extract' | 'synth' {
  const system = String(messages[0]?.content ?? '');
  if (system.startsWith('Ты — планировщик')) return 'plan';
  if (system.startsWith('Ты извлекаешь')) return 'extract';
  return 'synth';
}

/** Фейковая модель, отвечающая по виду запроса (план / извлечение фактов / сведение). */
export function fakeLlm(options: FakeLlmOptions = {}): AgentLlm {
  const llm: AgentLlm = {
    available: options.available ?? true,
    async chat(messages: ChatMessage[], opts?: ChatOptions) {
      const kind = kindOf(messages);
      const user = String(messages[1]?.content ?? '');
      options.calls?.push({ kind, model: opts?.model, text: `${messages[0]?.content}\n${user}` });
      if (options.failOn?.includes(kind)) throw new Error('llm down');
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
      const ids = [...user.matchAll(/\[S(\d+)\]/g)].map((m) => Number(m[1]));
      if (kind === 'extract') {
        return JSON.stringify({ facts: ids.slice(0, 2).map((id) => ({ text: `Факт по источнику ${id}: найдены характеристики и сроки поставки.`, sources: [id] })) });
      }
      const unique = [...new Set(ids)];
      const chunk = (from: number, to: number) => unique.slice(from, to);
      return JSON.stringify({
        summary: { found: 'Тема покрыта разными типами источников.', keyFindings: [{ text: 'Главный вывод по найденному.', sources: chunk(0, 2) }] },
        sections: [
          { title: 'Радиоэлектронная борьба', paragraphs: [{ text: 'Подавление каналов связи и навигации.', sources: chunk(0, 3) }, { text: 'Абзац без валидной ссылки.', sources: [9999] }] },
          {
            title: 'Кинетические средства',
            paragraphs: [{ text: 'Перехватчики и сети.', sources: chunk(3, 6) }],
            table: { title: 'Сравнение средств', columns: ['Средство', 'Дальность'], rows: [['Сетевой перехватчик', '1 км']], sources: chunk(3, 4) },
          },
        ],
        reliability: [{ id: unique[0], level: 'высокая', reason: 'подтверждено ведомством' }],
        manualSearch: ['каталоги выставок вооружений'],
      });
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
