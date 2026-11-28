import * as RadixTabs from '@radix-ui/react-tabs';
import { cn } from '../lib/cn.js';

export const Tabs = RadixTabs.Root;
export const TabPanel = RadixTabs.Content;

export function TabList({ className, ...props }: RadixTabs.TabsListProps) {
  return <RadixTabs.List className={cn('inline-flex items-center gap-1 rounded-full bg-office-panel p-1', className)} {...props} />;
}

export function Tab({ className, ...props }: RadixTabs.TabsTriggerProps) {
  return (
    <RadixTabs.Trigger
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[0.8125rem] font-medium text-ink-muted transition-colors',
        'hover:text-ink data-[state=active]:bg-surface data-[state=active]:text-ink data-[state=active]:shadow-pill',
        className,
      )}
      {...props}
    />
  );
}

export function TabCount({ children }: { children: React.ReactNode }) {
  return <span className="rounded-full bg-surface-sunken px-1.5 text-[0.6875rem] tabular-nums text-ink-muted">{children}</span>;
}
