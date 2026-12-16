import type { ReactNode } from 'react';
export function Panel({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <div className="panel-heading line">
        <h3>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}
export function Notice({
  title,
  children,
  tone,
}: {
  title: string;
  children?: ReactNode;
  tone?: 'error' | 'info' | 'warning';
}) {
  return (
    <div
      className={tone === 'error' ? 'issue' : 'notice'}
      role={tone === 'error' ? 'alert' : 'status'}
    >
      <strong>{title}</strong>
      {children && <div>{children}</div>}
    </div>
  );
}
