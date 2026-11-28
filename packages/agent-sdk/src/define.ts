import { startAgent } from './server.js';
import type { AgentDefinition, AgentHandler, AgentInput } from './types.js';

/**
 * Объявляет агента. При запуске модуля как процесса (в контейнере) сразу поднимает HTTP-сервер.
 * Под vitest и в CLI (OFFICE_AGENT_NO_AUTOSTART=1) сервер не стартует — им управляет `definition.start()`.
 */
export function defineAgent<I = AgentInput>(handler: AgentHandler<I>): AgentDefinition {
  const definition: AgentDefinition = {
    handler,
    start: (opts) => startAgent(handler as AgentHandler<any>, opts),
  };
  if (!process.env.VITEST && !process.env.OFFICE_AGENT_NO_AUTOSTART) {
    definition.start().then(
      (agent) => console.log(`Агент «${agent.manifest.name}» слушает ${agent.port}`),
      (err) => {
        console.error(err);
        process.exit(1);
      },
    );
  }
  return definition;
}
