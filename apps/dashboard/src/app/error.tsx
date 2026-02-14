'use client';

import { useEffect } from 'react';

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Dashboard error:', error);
  }, [error]);

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background text-white p-6">
      <div className="max-w-md w-full rounded-xl border border-white/10 bg-card p-6 text-center">
        <h1 className="text-lg font-bold text-red-400 mb-2">Something went wrong</h1>
        <p className="text-sm text-gray-400 mb-4 break-all">{error.message}</p>
        <button
          onClick={reset}
          className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 border border-white/20 text-sm font-medium"
        >
          Try again
        </button>
        <p className="mt-4 text-xs text-gray-500">
          If this keeps happening, check the browser console and refresh.
        </p>
      </div>
    </div>
  );
}
