import { Slot } from '@radix-ui/react-slot';
import type { ComponentProps } from 'react';

export function Button({
  asChild,
  variant = 'primary',
  className = '',
  type = 'button',
  ...props
}: ComponentProps<'button'> & {
  asChild?: boolean;
  variant?: 'primary' | 'outline' | 'ghost' | 'danger';
}) {
  const Component = asChild ? Slot : 'button';
  return (
    <Component
      data-variant={variant}
      className={'button ' + className}
      {...(!asChild && { type })}
      {...props}
    />
  );
}
