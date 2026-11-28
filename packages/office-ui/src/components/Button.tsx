import { forwardRef } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '../lib/cn.js';

const button = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/20 disabled:pointer-events-none disabled:opacity-45',
  {
    variants: {
      variant: {
        // Чёрная пилюля — главное действие.
        ink: 'bg-office-ink text-white hover:bg-office-ink/85',
        // Белая пилюля с едва заметной тенью.
        pill: 'bg-surface text-ink shadow-pill hover:bg-office-panel',
        ghost: 'text-ink-muted hover:bg-office-panel hover:text-ink',
        danger: 'bg-status-failed-soft text-status-failed hover:bg-status-failed hover:text-white',
      },
      size: {
        sm: 'h-8 px-3.5 text-[0.8125rem]',
        md: 'h-10 px-5 text-sm',
        lg: 'h-12 px-7 text-[0.9375rem]',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: { variant: 'ink', size: 'md' },
  },
);

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof button> {
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, loading, disabled, children, ...props },
  ref,
) {
  return (
    <button ref={ref} className={cn(button({ variant, size }), className)} disabled={disabled || loading} {...props}>
      {loading && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
});
