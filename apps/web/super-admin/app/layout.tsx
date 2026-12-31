import '@fontsource-variable/inter';
import './style.css';
import './settings.css';
import './performance.css';
import './country-inbox.css';
import './mail-history.css';
export const metadata = {
  title: 'Seri Mechan · Super Admin',
  description: 'Seri Mechan business subscriptions',
  robots: { index: false, follow: false },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-MY">
      <body>{children}</body>
    </html>
  );
}
