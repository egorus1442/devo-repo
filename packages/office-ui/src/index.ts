import '@fontsource-variable/inter';
import './styles.css';
import { setupEmbedding } from './lib/embed.js';
import { initTelegramApp } from './lib/telegram.js';

setupEmbedding();
initTelegramApp();

export { cn } from './lib/cn.js';
export { isEmbedded } from './lib/embed.js';
export { initialRunId, isTelegramApp } from './lib/telegram.js';
export { Button, type ButtonProps } from './components/Button.js';
export { Card, CardHeader, CardBody, CardTitle, Eyebrow } from './components/Card.js';
export { Field, Input, Textarea, Select, Checkbox } from './components/Field.js';
export { Tabs, TabList, Tab, TabPanel, TabCount } from './components/Tabs.js';
export { Badge, type Tone } from './components/Badge.js';
export { Skeleton, EmptyState, ErrorNote } from './components/Feedback.js';
export { Orb } from './components/Orb.js';
export { Prose } from './components/Prose.js';
export { AgentForm } from './blocks/AgentForm.js';
export { RunProgress, RunStatusBadge } from './blocks/RunProgress.js';
export { RunQuestions, type RunQuestionsProps } from './blocks/RunQuestions.js';
export { ResultView } from './blocks/ResultView.js';
export { RunHistory } from './blocks/RunHistory.js';
export { AgentApp } from './blocks/AgentApp.js';
export { AgentApi, defaultApiBase } from './api.js';
export type * from './types.js';
