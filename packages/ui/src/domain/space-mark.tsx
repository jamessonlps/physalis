import { cn } from 'cn';

const SIZES = { sm: 'size-5 text-2xs', md: 'size-6 text-xs' } as const;

function SpaceMark({ name, size = 'sm' }: { name: string; size?: keyof typeof SIZES }) {
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center rounded-sm bg-foreground font-bold text-background', SIZES[size])}>
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

export { SpaceMark };
