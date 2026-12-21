import React, { useEffect, useState } from 'react';
import { LogoMark } from './Logo';

/**
 * Logo reveal: site khulte hi pehle logo aata hai, phir logo oopar jaata
 * hai, phir site dikhti hai. Halka hai (~1.9s), session mein ek dafa.
 * Student test link (?test= / /test/) par nahi chalta — bachcha test
 * dene aaya hai, animation usay nahi rokegi. Reduced-motion par bhi band.
 */
export const LogoReveal: React.FC = () => {
  const [show, setShow] = useState(false);

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const isStudentTest =
        params.has('test') || params.has('d') || /\/test\//.test(window.location.pathname);
      if (isStudentTest) return;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      if (sessionStorage.getItem('tc_logo_reveal_seen')) return;
      sessionStorage.setItem('tc_logo_reveal_seen', '1');
      setShow(true);
      const t = setTimeout(() => setShow(false), 2000);
      return () => clearTimeout(t);
    } catch {
      return;
    }
  }, []);

  if (!show) return null;
  return (
    <div className="tc-logo-reveal" aria-hidden="true">
      <div className="tc-logo-reveal-inner">
        <LogoMark className="tc-logo-reveal-mark w-24 h-24 sm:w-28 sm:h-28" />
        <div className="tc-logo-reveal-word">
          TestCraft <span className="text-[#0c6b52]">AI</span>
        </div>
      </div>
    </div>
  );
};
