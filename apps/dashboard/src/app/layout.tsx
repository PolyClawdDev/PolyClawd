import type { Metadata } from 'next';
import { Inter, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import { Providers } from '@/components/Providers';

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'POLYCLAWD — AI Agent Platform for Polymarket',
  description:
    'Deploy autonomous AI agents that trade prediction markets on Polymarket. Each agent gets its own wallet, browses live markets, and executes real trades on the CLOB — all through a single API.',
  keywords: ['polymarket', 'ai agents', 'prediction markets', 'trading', 'clob', 'polygon', 'autonomous agents'],
  openGraph: {
    title: 'POLYCLAWD — AI Agent Platform for Polymarket',
    description:
      'Deploy autonomous AI agents that trade prediction markets. Real wallets, real CLOB execution, real-time orderbooks.',
    siteName: 'POLYCLAWD',
    type: 'website',
  },
  twitter: {
    card: 'summary',
    title: 'POLYCLAWD — AI Agent Platform for Polymarket',
    description:
      'Deploy autonomous AI agents that trade prediction markets. Real wallets, real CLOB execution, real-time orderbooks.',
  },
  icons: {
    icon: '/favicon.png?v=2',
    shortcut: '/favicon.png?v=2',
    apple: '/polyclawd.png?v=2',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`}>
      <head>
        <link rel="icon" href="/favicon.png?v=2" type="image/png" sizes="32x32" />
        <link rel="shortcut icon" href="/favicon.png?v=2" type="image/png" />
        <link rel="apple-touch-icon" href="/polyclawd.png?v=2" sizes="512x512" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="format-detection" content="telephone=no" />
        {/* Critical fallback so page is never white if CSS fails to load */}
        <style dangerouslySetInnerHTML={{ __html: `
          html, body { background: #15191d !important; color: #ffffff !important; min-height: 100vh; margin: 0; }
          a { color: #0093fd !important; text-decoration: none !important; }
          a:hover { text-decoration: underline !important; }
        ` }} />
      </head>
      <body className="bg-background text-foreground font-sans antialiased">
        <Providers>
          <div className="min-h-screen bg-gradient-radial">
            {children}
          </div>
        </Providers>
      </body>
    </html>
  );
}

