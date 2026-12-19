import { SECTION_TITLES, type DocMeta, type InterviewState, type TzDocument, type TzSectionKey } from '../types.js';
import { serviceBlock } from './serviceBlock.js';

/** 11 разделов выходного ТЗ (п. 2.5 исходного ТЗ) по порядку. */
export const TZ_SECTIONS: Array<{ num: number; key: TzSectionKey; title: string }> = [
  { num: 1, key: 'problem', title: 'Проблема и цель' },
  { num: 2, key: 'users', title: 'Пользователи и каналы' },
  { num: 3, key: 'scenarios', title: 'Сценарии работы' },
  { num: 4, key: 'boundaries', title: 'Границы: что агент не делает' },
  { num: 5, key: 'data', title: 'Данные и знания' },
  { num: 6, key: 'integrations', title: 'Интеграции' },
  { num: 7, key: 'metrics', title: 'Метрики успеха' },
  { num: 8, key: 'escalation', title: 'Эскалация на человека' },
  { num: 9, key: 'acceptance', title: 'Критерии приёмки' },
  { num: 10, key: 'risks', title: 'Открытые вопросы и риски' },
  { num: 11, key: 'summary', title: 'Краткое резюме для разработчика' },
];

export const EMPTY_SECTION = '_Не заполнено: см. открытые вопросы._';
export const HISTORY_TITLE = 'Приложение. История версий';

/** ISO-дата → ДД.ММ.ГГГГ (если не разбирается — как есть). */
export function formatDateRu(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

function cell(text: string): string {
  return text.replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();
}

export function openQuestionsTable(state: InterviewState): string {
  if (state.openQuestions.length === 0) return 'Открытых вопросов нет.';
  const sorted = [...state.openQuestions.filter((q) => q.blocker), ...state.openQuestions.filter((q) => !q.blocker)];
  const rows = sorted.map(
    (q) =>
      `| ${cell(q.text)} | ${cell(SECTION_TITLES[q.section] ?? q.section)} | ${q.blocker ? 'да' : 'нет'} | ${cell(q.reason)} |`,
  );
  return ['| Вопрос | Раздел | Блокер | Почему важно |', '| --- | --- | --- | --- |', ...rows].join('\n');
}

function historyMarkdown(state: InterviewState): string {
  const parts = state.history.map((h) => {
    const head = `**v${h.version}** — ${formatDateRu(h.date)}, ${h.author}`;
    return h.changes.length > 0 ? `${head}\n\n${h.changes.map((c) => `- ${c.replace(/\r?\n+/g, ' ')}`).join('\n')}` : head;
  });
  return parts.length > 0 ? parts.join('\n\n') : '_История пуста._';
}

export function buildMarkdown(doc: TzDocument, meta: DocMeta, state: InterviewState): string {
  const out: string[] = [`# ${doc.title}`, ''];
  out.push(`- Статус: **${meta.status}**`, `- Версия: ${meta.version}`, `- Дата: ${formatDateRu(meta.date)}`, `- Автор: ${meta.author}`, '');
  for (const s of TZ_SECTIONS) {
    out.push(`## ${s.num}. ${s.title}`, '');
    const text = (doc[s.key] ?? '').trim();
    if (s.key === 'risks') {
      if (text) out.push(text, '');
      out.push('### Открытые вопросы', '', openQuestionsTable(state), '');
    } else {
      out.push(text || EMPTY_SECTION, '');
    }
  }
  out.push(`## ${HISTORY_TITLE}`, '', historyMarkdown(state), '');
  const visible = out.join('\n');
  return `${visible}\n${serviceBlock(state, visible)}\n`;
}
