import React from 'react';

interface LogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  showText?: boolean;
  className?: string;
  textClassName?: string;
}

const sizeMap = {
  xs: { box: 'w-6 h-6', text: 'text-base' },
  sm: { box: 'w-8 h-8', text: 'text-lg' },
  md: { box: 'w-10 h-10', text: 'text-xl' },
  lg: { box: 'w-14 h-14', text: 'text-2xl' },
  xl: { box: 'w-20 h-20', text: 'text-3xl' },
};

/** Duplicate's picked mark: black dart T with the green dot (logo 2). */
export const LogoMark: React.FC<{ className?: string }> = ({ className = 'w-10 h-10' }) => (
  <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="TestCraft AI Logo" className={className}>
    <title>TestCraft AI</title>
    <path d="M4 29 L97 3 L40 38 L43 97 L26 45 Z" fill="#0a1512" />
    <circle cx="80" cy="80" r="11" fill="#0e7a5f" />
  </svg>
);

export const Logo: React.FC<LogoProps> = ({
  size = 'md',
  showText = false,
  className = '',
  textClassName = '',
}) => {
  const currentSize = sizeMap[size];
  return (
    <div className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <div className={`relative ${currentSize.box} shrink-0 transition-transform group-hover:scale-105 duration-200`}>
        <LogoMark className="w-full h-full" />
      </div>
      {showText && (
        <span className={`font-extrabold tracking-tight font-display text-[#101613] ${currentSize.text} ${textClassName}`}>
          TestCraft <span className="text-[#0c6b52]">AI</span>
        </span>
      )}
    </div>
  );
};
