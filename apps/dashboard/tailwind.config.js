/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        background: '#15191d',
        foreground: '#ffffff',
        card: '#1e2428',
        border: '#2a3138',
        muted: '#9ca3af',
        accent: '#0093fd',
        danger: '#ef4444',
        warning: '#f59e0b',
        'agent-alpha': '#00d4ff',
        'agent-beta': '#ff6b35',
        'agent-gamma': '#a855f7',
        'agent-delta': '#10b981',
        'agent-epsilon': '#f59e0b',
      },
      fontFamily: {
        mono: ['var(--font-jetbrains-mono)', 'JetBrains Mono', 'Fira Code', 'monospace'],
        sans: ['var(--font-inter)', 'Inter', 'system-ui', 'sans-serif'],
      },
      boxShadow: {
        glow: '0 0 20px rgba(0, 147, 253, 0.2)',
        'glow-danger': '0 0 20px rgba(239, 68, 68, 0.15)',
        card: '0 4px 20px rgba(0, 0, 0, 0.4)',
      },
      animation: {
        'pulse-slow': 'pulse 3s cubic-bezier(0.4, 0, 0.6, 1) infinite',
        'fade-in': 'fadeIn 0.5s ease-out',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0', transform: 'translateY(10px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
    },
  },
  plugins: [],
};
