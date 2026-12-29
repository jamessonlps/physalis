import { cn } from 'cn';
import { Avatar as AvatarPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';

type AvatarSize = 'xs' | 'sm' | 'default' | 'lg';
type AvatarShape = 'circle' | 'tile';

function Avatar({
  className,
  size = 'default',
  shape = 'circle',
  ...props
}: ComponentProps<typeof AvatarPrimitive.Root> & {
  size?: AvatarSize;
  /** Circle for people; tile (rounded square) for agents. */
  shape?: AvatarShape;
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      data-shape={shape}
      className={cn(
        'group/avatar relative flex size-8 shrink-0 overflow-hidden select-none',
        'data-[size=xs]:size-5 data-[size=sm]:size-6 data-[size=lg]:size-10',
        'data-[shape=circle]:rounded-full data-[shape=tile]:rounded-md data-[shape=tile]:data-[size=xs]:rounded-xs data-[shape=tile]:data-[size=sm]:rounded-sm',
        className,
      )}
      {...props}
    />
  );
}

function AvatarImage({ className, ...props }: ComponentProps<typeof AvatarPrimitive.Image>) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn('aspect-square size-full object-cover', className)}
      {...props}
    />
  );
}

function AvatarFallback({ className, ...props }: ComponentProps<typeof AvatarPrimitive.Fallback>) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        'flex size-full items-center justify-center bg-secondary text-sm font-bold text-secondary-foreground',
        'group-data-[size=xs]/avatar:text-2xs group-data-[size=sm]/avatar:text-2xs group-data-[size=lg]/avatar:text-base',
        className,
      )}
      {...props}
    />
  );
}

function AvatarGroup({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="avatar-group"
      className={cn(
        'flex -space-x-1.5 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background',
        className,
      )}
      {...props}
    />
  );
}

export { Avatar, AvatarImage, AvatarFallback, AvatarGroup, type AvatarSize, type AvatarShape };
