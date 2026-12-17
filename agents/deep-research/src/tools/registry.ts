import { calcTool } from './calc';
import { deepSearchTool } from './deepSearch';
import type { ToolExecutionContext, ToolModule } from './types';
import { weatherTool } from './weather';

/** Реестр штатных модулей-помощников Главного агента. */
export const DEFAULT_TOOLS: ToolModule[] = [deepSearchTool, calcTool, weatherTool];

/** Возвращает только те модули из набора, которые доступны в текущем окружении запуска. */
export function getAvailableTools(toolCtx: ToolExecutionContext, tools: readonly ToolModule[] = DEFAULT_TOOLS): ToolModule[] {
  return tools.filter((tool) => tool.isAvailable(toolCtx));
}
