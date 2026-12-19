import { describe, expect, it } from 'vitest';
import { REQUIRED_ITEMS } from '../src/knowledge';
import { contradictionKey, DEVELOPER_REASON, followupPool, MAX_CLARIFY, nextStep } from '../src/nextStep';
import { followupProgress, initState } from '../src/state';
import type { InterviewState, Turn } from '../src/types';

const [first, second] = REQUIRED_ITEMS;

function answered(state: InterviewState, over: Partial<Turn> = {}): void {
  state.turns.push({
    round: state.turns.length,
    kind: 'item',
    section: first!.section,
    itemKey: first!.key,
    prompt: '',
    question: first!.question,
    options: [],
    answer: 'ну, по-разному',
    processed: true,
    ...over,
  });
  state.sections[first!.section].askedKeys.push(first!.key);
}

describe('nextStep', () => {
  it('открытое противоречие важнее уточнения и следующего пункта', () => {
    const state = initState('Агент поддержки');
    answered(state);
    state.lastVague = true;
    state.contradictions.push({ id: 'c1', a: 'Агент отвечает сам', b: 'Каждый ответ согласует менеджер', status: 'open' });
    expect(nextStep(state)).toMatchObject({ kind: 'contradiction', contradiction: { id: 'c1' } });
  });

  it('противоречие, о котором уже спрашивали, повторно не задаётся', () => {
    const state = initState('Агент поддержки');
    answered(state, { kind: 'contradiction', itemKey: contradictionKey('c1'), section: undefined });
    state.contradictions.push({ id: 'c1', a: 'А', b: 'Б', status: 'open' });
    expect(nextStep(state).kind).not.toBe('contradiction');
  });

  it('расплывчатый ответ уточняется, но не больше двух раз подряд', () => {
    const state = initState('Агент поддержки');
    answered(state);
    state.lastVague = true;
    state.sections[first!.section].clarifyStreak = MAX_CLARIFY - 1;
    expect(nextStep(state)).toMatchObject({ kind: 'clarify', reason: 'vague', item: { key: first!.key } });

    state.sections[first!.section].clarifyStreak = MAX_CLARIFY;
    expect(nextStep(state)).toMatchObject({ kind: 'item', item: { key: second!.key } });
  });

  it('пункт, о котором уже спрашивали, пропускается, даже если он не закрыт', () => {
    const state = initState('Агент поддержки');
    answered(state);
    expect(nextStep(state)).toMatchObject({ kind: 'item', item: { key: second!.key } });
  });

  it('пункт, закрытый открытым вопросом, больше не задаётся', () => {
    const state = initState('Агент поддержки');
    state.openQuestions.push({ id: 'q1', section: first!.section, itemKey: first!.key, text: first!.title, blocker: true, reason: 'Не знаю' });
    expect(nextStep(state)).toMatchObject({ kind: 'item', item: { key: second!.key } });
  });

  it('просьба собрать черновик и два пропуска подряд завершают интервью', () => {
    const requested = initState('x');
    requested.draftRequested = true;
    expect(nextStep(requested)).toEqual({ kind: 'draft', reason: 'requested' });
    const skipped = initState('x');
    skipped.skipStreak = 2;
    expect(nextStep(skipped)).toEqual({ kind: 'draft', reason: 'skipped' });
  });
});

describe('этап открытых вопросов', () => {
  /** Все пункты чек-листа закрыты фактами, остаются только открытые вопросы. */
  function allClosed(): InterviewState {
    const state = initState('Агент поддержки');
    for (const item of REQUIRED_ITEMS) {
      state.facts.push({ id: `f${state.facts.length + 1}`, section: item.section, itemKey: item.key, text: item.title, source: 'dialog' });
      state.sections[item.section].askedKeys.push(item.key);
    }
    state.openQuestions.push(
      { id: 'q1', section: 'metrics', text: 'Какая доля обращений без оператора', blocker: false, reason: 'Нужна цифра' },
      { id: 'q2', section: 'scenarios', text: 'Третий сценарий', blocker: true, reason: 'Нужно три сценария' },
      { id: 'q3', section: 'problem', text: 'Сколько стоит разработка', blocker: false, reason: DEVELOPER_REASON },
    );
    return state;
  }

  it('пул: без вопросов для разработчика, сначала блокеры', () => {
    expect(followupPool(allClosed())).toEqual(['q2', 'q1']);
  });

  it('пока этап не начат — черновик; в этапе — вопросы пула по одному с номером', () => {
    const state = allClosed();
    expect(nextStep(state)).toEqual({ kind: 'draft', reason: 'complete' });

    state.followup = { pool: followupPool(state), asked: [] };
    expect(nextStep(state)).toMatchObject({ kind: 'open_question', question: { id: 'q2' }, index: 1, total: 2 });
    state.followup.asked.push('q2');
    expect(nextStep(state)).toMatchObject({ kind: 'open_question', question: { id: 'q1' }, index: 2, total: 2 });
    state.followup.asked.push('q1');
    expect(nextStep(state)).toEqual({ kind: 'draft', reason: 'complete' });
  });

  it('вопрос, снятый другим ответом, пропускается; новые вопросы в пул не попадают; пропуски не обрывают этап', () => {
    const state = allClosed();
    state.followup = { pool: followupPool(state), asked: [] };
    state.openQuestions = state.openQuestions.filter((q) => q.id !== 'q2');
    state.openQuestions.push({ id: 'q4', section: 'data', text: 'Новый вопрос', blocker: false, reason: 'Появился в ответе' });
    state.skipStreak = 2;
    expect(nextStep(state)).toMatchObject({ kind: 'open_question', question: { id: 'q1' }, index: 2, total: 2 });
    expect(followupProgress(state)).toEqual({ total: 2, done: 1 });
  });
});
