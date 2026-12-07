import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/400.css';
import './workspace.css';
import './enterprise.css';
import type { ReactNode } from 'react';

export const metadata = {
  title: 'Seri Mechan Accounting',
  description: 'Company accounting workspace',
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-MY">
      <body>{children}</body>
    </html>
  );
}
