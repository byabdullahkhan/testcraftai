import React, { useState, useRef, useEffect } from 'react';
import { 
  LogIn, 
  UserPlus, 
  LogOut, 
  ShieldCheck, 
  ChevronDown, 
  FolderOpen,
  User,
  PlusCircle,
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
  currentView = 'home'
}) => {
  const { 
    user, 
    userProfile, 
    openAuthModal, 
    signOutUser, 
    setEditProfileModalOpen 
  } = useAuth();

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <header className="sticky top-0 z-40 bg-white/90 backdrop-blur-md border-b border-slate-200/80">
      <div className="max-w-7xl mx-auto px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
        {/* Logo and Brand */}
        <div 
          onClick={onGoHome}
          className="cursor-pointer group select-none shrink-0"
        >
          <Logo size="sm" showText />
        </div>

        {/* Center / Nav Links */}
        <nav aria-label="Primary" className="hidden md:flex items-center gap-6">
          {onMakeTest && (
            <button
              onClick={() => {
                if (!user) {
                  openAuthModal('signin');
                } else {
                  onMakeTest();
                }
              }}
              className={`relative py-2 text-sm font-semibold transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                currentView === 'creator'
                  ? 'text-blue-700'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <span>Make Test</span>
              {currentView === 'creator' && (
                <span className="absolute inset-x-0 -bottom-px h-0.5 bg-blue-600 rounded-full" />
              )}
            </button>
          )}

          {onViewProjects && (
            <button
              id="btn-nav-previous-projects"
              onClick={() => {
                if (!user) {
                  openAuthModal('signin');
                } else {
                  onViewProjects();
                }
              }}
              className={`relative py-2 text-sm font-semibold transition-colors cursor-pointer flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                currentView === 'projects'
                  ? 'text-blue-700'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Previous Projects</span>
              {currentView === 'projects' && (
                <span className="absolute inset-x-0 -bottom-px h-0.5 bg-blue-600 rounded-full" />
              )}
            </button>
          )}
        </nav>

        {/* Right side: Username Sign-In & User Account State */}
        <div className="flex items-center gap-2.5 shrink-0">
          {!user ? (
            /* Two Options: Sign In or Get Started */
            <div className="flex items-center gap-2">
              <button
                type="button"
                id="btn-nav-signin"
                onClick={() => openAuthModal('signin')}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-slate-700 hover:text-slate-900 bg-white hover:bg-slate-50 border border-slate-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                <span>Sign In</span>
              </button>

              <button
                type="button"
                id="btn-nav-get-started"
                onClick={() => openAuthModal('get_started')}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 shadow-sm transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Get Started</span>
              </button>
            </div>
          ) : (
            /* Logged in User Menu */
            <div className="flex items-center gap-2">
              <div className="relative" ref={menuRef}>
                <button
                  type="button"
                  id="btn-user-menu"
                  onClick={() => setMenuOpen(!menuOpen)}
                  className="flex items-center gap-2 p-1.5 pl-2 rounded-2xl border border-slate-200 hover:border-slate-300 bg-white hover:bg-slate-50 transition-all cursor-pointer shadow-2xs"
                >
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'User'}
                      referrerPolicy="no-referrer"
                      className="w-7 h-7 rounded-xl object-cover border border-slate-200"
                    />
                  ) : (
                    <div className="w-7 h-7 rounded-xl bg-blue-600 text-white font-bold text-xs flex items-center justify-center uppercase">
                      {(user.displayName || user.username || 'U').charAt(0)}
                    </div>
                  )}

                  <div className="text-left hidden sm:block pr-1 max-w-[150px]">
                    <span className="text-xs font-bold text-slate-800 truncate block">
                      {user.displayName || user.username}
                    </span>
                    <span className="text-[10px] text-blue-600 font-semibold truncate block font-mono">
                      {user.email || formatUsername(userProfile?.username || user.username)}
                    </span>
                  </div>

                  <ChevronDown className="w-3.5 h-3.5 text-slate-400 pr-1" />
                </button>

                {/* Dropdown Menu */}
                {menuOpen && (
                  <div className="absolute right-0 mt-2 w-64 bg-white rounded-2xl shadow-xl border border-slate-200 py-2 animate-in fade-in zoom-in-95 duration-100 z-50">
                    <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/50">
                      <div className="flex items-center justify-between text-xs font-bold text-emerald-700 mb-1">
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Private Account</span>
                        </span>
                        <span className="text-[11px] text-blue-700 font-mono font-bold">
                          {formatUsername(userProfile?.username || user.username)}
                        </span>
                      </div>
                      <span className="text-xs text-slate-800 font-bold block truncate">
                        {user.displayName || user.username}
                      </span>
                    </div>

                    <div className="py-1">
                      <button
                        id="btn-edit-profile-username"
                        onClick={() => {
                          setMenuOpen(false);
                          setEditProfileModalOpen(true);
                        }}
                        className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors text-left cursor-pointer"
                      >
                        <span className="flex items-center gap-2 font-semibold">
                          <User className="w-4 h-4 text-blue-600" />
                          <span>Profile Settings</span>
                        </span>
                        <span className="text-[11px] text-blue-600 font-mono font-bold">
                          {formatUsername(userProfile?.username || user.username)}
                        </span>
                      </button>

                      {onMakeTest && (
                        <button
                          onClick={() => {
                            setMenuOpen(false);
                            onMakeTest();
                          }}
                          className="md:hidden w-full flex items-center justify-between px-4 py-2.5 text-xs text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors text-left cursor-pointer"
                        >
                          <span className="flex items-center gap-2 font-semibold">
                            <PlusCircle className="w-4 h-4 text-blue-600" aria-hidden="true" />
                            <span>Make Test</span>
                          </span>
                        </button>
                      )}

                      {onViewProjects && (
                        <button
                          onClick={() => {
                            setMenuOpen(false);
                            onViewProjects();
                          }}
                          className="w-full flex items-center justify-between px-4 py-2.5 text-xs text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors text-left cursor-pointer"
                        >
                          <span className="flex items-center gap-2 font-semibold">
                            <FolderOpen className="w-4 h-4 text-blue-600" aria-hidden="true" />
                            <span>Previous Projects</span>
                          </span>
                        </button>
                      )}

                      <div className="border-t border-slate-100 my-1" />

                      <button
                        id="btn-sign-out"
                        onClick={() => {
                          setMenuOpen(false);
                          signOutUser();
                        }}
                        className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-rose-600 hover:bg-rose-50 transition-colors text-left font-semibold cursor-pointer"
                      >
                        <LogOut className="w-4 h-4 text-rose-500" />
                        <span>Sign Out</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
