import type { RunView } from '@office/office-ui';

/** Состояние экрана агента: открытый прогон, ошибка и номер «поколения» формы. */
export interface ScreenState {
  run: RunView | null;
  /** Ключ формы: при смене `AgentForm` монтируется заново и становится пустой. */
  formKey: number;
  error: string | null;
}

export type ScreenAction =
  | { type: 'started' }
  | { type: 'polled'; run: RunView }
  | { type: 'selected'; run: RunView }
  | { type: 'reset' }
  | { type: 'failed'; message: string };

export const initialState: ScreenState = { run: null, formKey: 0, error: null };

/** Прогон активно выполняется на сервере (не ждёт ввода и не завершён). */
export function isActive(run: RunView | null): boolean {
  return run?.status === 'queued' || run?.status === 'running';
}

/** Прогон поставлен Секретарём на паузу и ждёт ответов человека. */
export function isNeedsInput(run: RunView | null): boolean {
  return run?.status === 'needs_input';
}

export function screenReducer(state: ScreenState, action: ScreenAction): ScreenState {
  switch (action.type) {
    case 'started':
      return { ...state, error: null };
    case 'polled':
      return { ...state, run: action.run };
    case 'selected':
      return { ...state, run: action.run, error: null };
    case 'reset':
      // Прежняя тема, результат и ошибка исчезают: форма перемонтируется пустой.
      return { run: null, error: null, formKey: state.formKey + 1 };
    case 'failed':
      return { ...state, error: action.message };
  }
}
