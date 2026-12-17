import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/400.css';
import './workspace.css';
import './enterprise.css';
import './workspace-polish.css';
import './workspace-appearance.css';
import type { ReactNode } from 'react';
import { FormValidation } from '@/shared/form-validation-mount';

export const metadata = {
  title: 'Seri Mechan Accounting',
  description: 'Company accounting workspace',
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-MY">
      <body>
        <FormValidation />
        {children}
      </body>
    </html>
  );
}
