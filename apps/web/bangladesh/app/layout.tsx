import '@fontsource-variable/inter';
import '@fontsource/ibm-plex-mono/400.css';
import '../../src/app/workspace.css';
import '../../src/app/enterprise.css';
import '../../src/app/workspace-polish.css';
import './teal.css';
import '../../src/app/workspace-appearance.css';
import { FormValidation } from '@/shared/form-validation-mount';
export const metadata = {
  title: 'Seri Mechan Accounting · Bangladesh',
  description: 'Bangladesh travel accounting workspace',
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-BD">
      <body>
        <FormValidation />
        {children}
      </body>
    </html>
  );
}
