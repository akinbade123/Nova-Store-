import { cn } from '../../utils/cn';

export function Container({ as: Tag = 'div', className, children, ...props }) {
  return (
    <Tag className={cn('mx-auto w-full max-w-360 px-4 sm:px-6 lg:px-10', className)} {...props}>
      {children}
    </Tag>
  );
}
