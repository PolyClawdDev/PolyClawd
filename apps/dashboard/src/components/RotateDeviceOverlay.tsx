'use client';

import { useEffect, useState } from 'react';

interface RotateDeviceOverlayProps {
  allowPortrait?: boolean;
}

export default function RotateDeviceOverlay({ allowPortrait = false }: RotateDeviceOverlayProps) {
  const [isPortrait, setIsPortrait] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const checkOrientation = () => {
      // Check if it's a mobile device (screen width)
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);

      // Check if portrait orientation
      const portrait = window.innerHeight > window.innerWidth;
      setIsPortrait(portrait && mobile);
    };

    // Check on mount
    checkOrientation();

    // Listen for orientation and resize changes
    window.addEventListener('resize', checkOrientation);
    window.addEventListener('orientationchange', checkOrientation);

    return () => {
      window.removeEventListener('resize', checkOrientation);
      window.removeEventListener('orientationchange', checkOrientation);
    };
  }, []);

  // If portrait mode is allowed (e.g., chat is open), don't show overlay
  if (allowPortrait || !isMobile || !isPortrait) {
    return null;
  }

  return (
    <div 
      className="fixed inset-0 z-[9999] bg-background flex items-center justify-center overflow-hidden" 
      style={{ 
        touchAction: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
        width: '100vw',
        height: '100vh',
      }}
    >
      {/* Simplified background */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-0 w-96 h-96 bg-accent/[0.03] rounded-full blur-3xl"></div>
        <div className="absolute bottom-0 right-0 w-96 h-96 bg-blue-500/[0.02] rounded-full blur-3xl"></div>
      </div>

      <div className="relative z-10 text-center w-full px-6" style={{ maxWidth: '400px' }}>
        {/* Title - matching dashboard branding */}
        <h2 className="text-2xl sm:text-3xl font-bold text-white mb-2 tracking-tight">
          POLYCLAWD
        </h2>
        <p className="text-muted mb-8 text-sm">
          Please rotate your device for the best experience
        </p>

        {/* Phone rotation animation - simplified */}
        <div className="flex justify-center mb-8">
          <div className="relative overflow-hidden rounded-xl border border-white/10 bg-gradient-to-br from-white/[0.05] to-black/20 p-6 animate-rotate-phone">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-16 w-16 text-white/60"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z"
              />
            </svg>
          </div>
        </div>

        {/* Instruction text */}
        <div className="text-center space-y-2">
          <p className="text-white text-lg font-semibold">
            Rotate to Landscape
          </p>
          <p className="text-muted text-sm">
            This dashboard is optimized for landscape mode
          </p>
        </div>

        {/* Simple indicator dots */}
        <div className="flex justify-center gap-2 mt-8">
          <div className="w-1.5 h-1.5 bg-accent rounded-full animate-pulse"></div>
          <div className="w-1.5 h-1.5 bg-accent rounded-full animate-pulse" style={{ animationDelay: '0.3s' }}></div>
          <div className="w-1.5 h-1.5 bg-accent rounded-full animate-pulse" style={{ animationDelay: '0.6s' }}></div>
        </div>
      </div>

      <style jsx>{`
        @keyframes rotate-phone {
          0%, 20% {
            transform: rotate(0deg);
          }
          40%, 60% {
            transform: rotate(90deg);
          }
          80%, 100% {
            transform: rotate(0deg);
          }
        }

        .animate-rotate-phone {
          animation: rotate-phone 4s ease-in-out infinite;
        }
      `}</style>
    </div>
  );
}

