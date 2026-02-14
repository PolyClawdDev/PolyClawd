import { headers } from 'next/headers';

// Force dynamic rendering for analytics - NEVER cache
export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';
export const runtime = 'nodejs';

export default async function AnalyticsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Force dynamic by reading headers (opts out of static generation)
  const headersList = headers();
  
  // Note: We can't set response headers here, Next.js controls them.
  // For real-time trading, WebSocket provides live data so page caching is less critical.
  // The aggressive no-cache headers in next.config.js and middleware will help.
  
  return <>{children}</>;
}

