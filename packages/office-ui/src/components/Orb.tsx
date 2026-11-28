import { cn } from '../lib/cn.js';

/** Градиентные сферы-аватары: палитра стабильно выбирается по slug агента. */
const PALETTES = [
  ['#FF9A3D', '#F2542D', '#C2261B', '#FFB36B'],
  ['#B9A4FF', '#F3A6E8', '#8FB4FF', '#7A5CF0'],
  ['#FDB88E', '#E86FA6', '#6D5BD0', '#FFD3A5'],
  ['#7FD3F7', '#3E7BFA', '#9AE6D0', '#1E3A8A'],
] as const;

function paletteFor(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return PALETTES[Math.abs(hash) % PALETTES.length]!;
}

export function Orb({ seed = 'agent', busy = false, className }: { seed?: string; busy?: boolean; className?: string }) {
  const [a, b, c, d] = paletteFor(seed);
  return (
    <div
      className={cn('relative isolate aspect-square h-10 w-10 shrink-0 overflow-hidden rounded-full', busy && 'animate-orb-breathe', className)}
      style={{ background: d }}
      aria-hidden
    >
      <div
        className={cn('absolute inset-[-30%] blur-xl', busy ? 'animate-orb-spin-fast' : 'animate-orb-spin')}
        style={{ background: `conic-gradient(from 90deg at 45% 55%, ${a}, ${b}, ${c}, ${d}, ${a})` }}
      />
      <div
        className="absolute inset-0 rounded-full"
        style={{
          background: 'radial-gradient(circle at 32% 24%, rgba(255,255,255,0.55) 0%, rgba(255,255,255,0) 42%)',
          boxShadow: 'inset -6px -8px 16px rgba(0,0,0,0.14), inset 5px 6px 14px rgba(255,255,255,0.28)',
        }}
      />
    </div>
  );
}
