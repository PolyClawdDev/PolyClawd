'use client';

import { cn } from '@/lib/utils';

/** POLYCLAWD – clear 5×5 block letters (P O L Y C A W D) */
const ASCII_ART = ` ███  ███  █    █   █  ███   ██   █   █  ████
█   ██   ██     █ █  █     █  █ █   █ █   █
 ███ █   ██      █   █     ████ █ █ █ █   █
█    █   ██      █   █     █  █ ██ ██ █   █
█     ███ █████   █    ███  █  █ █   █ ████`;

interface PolyclawdAsciiProps {
  className?: string;
  /** 'sm' for nav bar, 'md' for cards, 'lg' for hero. 'inline' = one-line blocky text for tight spaces */
  size?: 'sm' | 'md' | 'lg' | 'inline';
}

export function PolyclawdAscii({ className, size = 'md' }: PolyclawdAsciiProps) {
  const sizeClasses = {
    sm: 'text-[7px] leading-[9px] sm:text-[8px] sm:leading-[10px]',
    md: 'text-[10px] leading-[12px] sm:text-xs sm:leading-4',
    lg: 'text-xs leading-4 sm:text-sm sm:leading-5',
    inline: '', // not a pre
  };

  if (size === 'inline') {
    return (
      <span
        className={cn(
          'font-mono text-white font-bold tracking-[0.2em] uppercase select-none',
          className
        )}
        aria-label="POLYCLAWD"
      >
        POLYCLAWD
      </span>
    );
  }

  return (
    <pre
      className={cn(
        'font-mono text-white whitespace-pre text-left select-none',
        'drop-shadow-[0_0_1px_rgba(0,0,0,0.8)]',
        'tracking-[0.12em]',
        sizeClasses[size],
        className
      )}
      style={{
        textShadow: '0 0 1px rgba(0,0,0,0.9), 0 0 2px rgba(0,147,253,0.15), 0 1px 0 rgba(0,0,0,0.5)',
      }}
      aria-label="POLYCLAWD"
    >
      {ASCII_ART}
    </pre>
  );
}
