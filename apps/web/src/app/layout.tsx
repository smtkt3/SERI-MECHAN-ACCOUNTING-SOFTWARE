import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/400.css';
import './workspace.css';
import './enterprise.css';
import './workspace-polish.css';
import './workspace-appearance.css';
import type { ReactNode } from 'react';
import { FormValidation } from '@/shared/form-validation-mount';
import { edition } from '@/shared/edition';

export const metadata = {
  title: 'Seri Mechan Accounting',
  description: 'Company accounting workspace',
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang={edition.locale}>
      <body>
        <FormValidation />
        {children}
      </body>
    </html>
  );
}
