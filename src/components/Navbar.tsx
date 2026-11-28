import React, { useState, useRef, useEffect } from 'react';
import {
  LogOut,
  ShieldCheck,
  ChevronDown,
  FolderOpen,
  User,
  PlusCircle,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { formatUsername } from '../types';
import { Logo } from './Logo';

interface NavbarProps {
  onGoHome?: () => void;
  onMakeTest?: () => void;
  onViewProjects?: () => void;
  currentView?: string;
}

export const Navbar: React.FC<NavbarProps> = ({
  onGoHome,
  onMakeTest,
  onViewProjects,
  currentView = 'home',
}) => {
  const {
    user,
    userProfile,
    openAuthModal,
    signOutUser,
    setEditProfileModalOpen,
  } = useAuth();

  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleNavClick = (callback?: () => void) => {
    setMobileNavOpen(false);
    if (!callback) return;
    if (!user) {
      openAuthModal('signin');
    } else {
      callback();
    }
  };

  return (
    <header className="sticky top-0 z-40 bg-white/92 backdrop-blur-md border-b border-slate-200/80">
      <div className="max-w-7xl mx-auto px-5 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
        {/* Zone 1: Brand Logo */}
        <button
          type="button"
          onClick={() => {
            setMobileNavOpen(false);
            onGoHome?.();
          }}
          className="cursor-pointer group select-none shrink-0 text-left focus-visible:outline-none"
        >
          <Logo size="sm" showText />
        </button>

        {/* Zone 2: Clean Single-Line Text Navigation */}
        <nav aria-label="Primary" className="hidden md:flex items-center gap-8">
          {onMakeTest && (
            <button
              type="button"
              onClick={() => handleNavClick(onMakeTest)}
              className={`relative py-2 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentView === 'creator'
                  ? 'text-blue-700'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              Make Test
              {currentView === 'creator' && (
                <span className="absolute inset-x-0 -bottom-[13px] h-0.5 bg-blue-700 rounded-full" />
              )}
            </button>
          )}

          {onViewProjects && (
            <button
              type="button"
              id="btn-nav-previous-projects"
              onClick={() => handleNavClick(onViewProjects)}
              className={`relative py-2 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                currentView === 'projects'
                  ? 'text-blue-700'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              Previous Projects
              {currentView === 'projects' && (
                <span className="absolute inset-x-0 -bottom-[13px] h-0.5 bg-blue-700 rounded-full" />
              )}
            </button>
          )}
        </nav>

        {/* Zone 3: Auth Actions or Account Trigger */}
        <div className="flex items-center gap-2.5 shrink-0">
          {!user ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                id="btn-nav-signin"
                onClick={() => openAuthModal('signin')}
                className="px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold text-slate-700 hover:text-slate-950 hover:bg-slate-100/80 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Sign In
              </button>

              <button
                type="button"
                id="btn-nav-get-started"
                onClick={() => openAuthModal('get_started')}
                className="px-4 py-2 rounded-lg text-xs sm:text-sm font-bold text-white bg-blue-700 hover:bg-blue-800 shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Get Started
              </button>

              <button
                type="button"
                onClick={() => setMobileNavOpen(!mobileNavOpen)}
                className="md:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 cursor-pointer"
                aria-label="Toggle navigation"
              >
                {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          ) : (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                id="btn-user-menu"
                onClick={() => setMenuOpen(!menuOpen)}
                className="flex items-center gap-2.5 py-1.5 pl-1.5 pr-2.5 rounded-xl border border-slate-200/90 hover:border-slate-300 bg-white hover:bg-slate-50/70 transition-colors cursor-pointer"
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'User'}
                    referrerPolicy="no-referrer"
                    className="w-7 h-7 rounded-lg object-cover"
                  />
                ) : (
                  <div className="w-7 h-7 rounded-lg bg-blue-700 text-white font-bold text-xs flex items-center justify-center uppercase">
                    {(user.displayName || user.username || 'U').charAt(0)}
                  </div>
                )}

                <div className="text-left hidden sm:block max-w-[160px]">
                  <span className="text-xs font-bold text-slate-900 truncate block leading-tight">
                    {user.displayName || user.username}
                  </span>
                  <span className="text-[11px] text-slate-500 truncate block font-mono leading-tight">
                    {user.email || formatUsername(userProfile?.username || user.username)}
                  </span>
                </div>

                <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              </button>

              {menuOpen && (
                <div className="absolute right-0 mt-2 w-64 bg-white rounded-xl shadow-[0_12px_32px_-8px_rgba(15,23,42,0.14)] border border-slate-200 py-1.5 z-50">
                  <div className="px-4 py-3 border-b border-slate-100">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-emerald-700 mb-1">
                      <span className="inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                        Instructor Account
                      </span>
                      <span className="text-blue-700 font-mono">
                        {formatUsername(userProfile?.username || user.username)}
                      </span>
                    </div>
                    <span className="text-xs text-slate-900 font-bold block truncate">
                      {user.displayName || user.username}
                    </span>
                  </div>

                  <div className="py-1">
                    <button
                      type="button"
                      id="btn-edit-profile-username"
                      onClick={() => {
                        setMenuOpen(false);
                        setEditProfileModalOpen(true);
                      }}
                      className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-slate-700 hover:bg-slate-50 hover:text-blue-700 transition-colors text-left cursor-pointer"
                    >
                      <span className="flex items-center gap-2 font-semibold">
                        <User className="w-4 h-4 text-slate-500" />
                        Profile Settings
                      </span>
                      <span className="text-[11px] text-blue-700 font-mono">
                        {formatUsername(userProfile?.username || user.username)}
                      </span>
                    </button>

                    {onMakeTest && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onMakeTest();
                        }}
                        className="md:hidden w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-blue-700 transition-colors text-left cursor-pointer"
                      >
                        <PlusCircle className="w-4 h-4 text-slate-500" aria-hidden="true" />
                        Make Test
                      </button>
                    )}

                    {onViewProjects && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onViewProjects();
                        }}
                        className="w-full flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 hover:text-blue-700 transition-colors text-left cursor-pointer"
                      >
                        <FolderOpen className="w-4 h-4 text-slate-500" aria-hidden="true" />
                        Previous Projects
                      </button>
                    )}

                    <div className="border-t border-slate-100 my-1" />

                    <button
                      type="button"
                      id="btn-sign-out"
                      onClick={() => {
                        setMenuOpen(false);
                        signOutUser();
                      }}
                      className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-rose-600 hover:bg-rose-50 transition-colors text-left font-semibold cursor-pointer"
                    >
                      <LogOut className="w-4 h-4 text-rose-500" />
                      Sign Out
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Mobile Navigation Drawer (when signed out) */}
      {!user && mobileNavOpen && (
        <div className="md:hidden border-t border-slate-200 bg-white px-5 py-3 space-y-1">
          {onMakeTest && (
            <button
              type="button"
              onClick={() => handleNavClick(onMakeTest)}
              className="w-full text-left py-2.5 text-sm font-semibold text-slate-700 hover:text-blue-700 cursor-pointer"
            >
              Make Test
            </button>
          )}
          {onViewProjects && (
            <button
              type="button"
              onClick={() => handleNavClick(onViewProjects)}
              className="w-full text-left py-2.5 text-sm font-semibold text-slate-700 hover:text-blue-700 cursor-pointer"
            >
              Previous Projects
            </button>
          )}
        </div>
      )}
    </header>
  );
};
