'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard,
  Sliders,
  Activity,
  DollarSign,
  UploadCloud,
  GitFork,
  FileText,
  Users,
  Info,
  ChevronLeft,
  ChevronRight,
  X,
} from 'lucide-react';
import { PlatformUser } from './AppShell';

interface SidebarProps {
  user: PlatformUser;
  isAdmin: boolean;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

const NAV_ITEMS = [
  { label: 'Dashboard', href: '/', icon: LayoutDashboard, adminOnly: false },
  { label: 'Grid Stability Models', href: '/stability', icon: Sliders, adminOnly: false },
  { label: 'Single-Line Diagram', href: '/sld', icon: GitFork, adminOnly: false },
  { label: 'Time-Domain', href: '/dynamics', icon: Activity, adminOnly: false },
  { label: 'Market Simulations', href: '/market', icon: DollarSign, adminOnly: false },
  { label: 'Upload & Ingestion', href: '/upload', icon: UploadCloud, adminOnly: true },
  { label: 'Reports & Compliance', href: '/reports', icon: FileText, adminOnly: false },
  { label: 'Workforce', href: '/workforce', icon: Users, adminOnly: false },
  { label: 'About Us', href: '/about', icon: Info, adminOnly: false },
];

export const Sidebar: React.FC<SidebarProps> = ({
  user,
  isAdmin,
  mobileOpen = false,
  onCloseMobile,
}) => {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  const initials = (user.name || 'U')
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const renderSidebarContent = (isDrawer: boolean) => {
    const isCompact = !isDrawer && collapsed;
    return (
      <aside
        className={`${
          isDrawer ? 'w-64 h-full' : isCompact ? 'w-16' : 'w-60'
        } bg-[#3b073b] text-white flex flex-col justify-between shrink-0 select-none transition-all duration-200 print:hidden`}
      >
        <div className="overflow-y-auto">
          <div className="p-3.5 border-b border-white/10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="h-8 w-8 rounded-full bg-white/15 flex items-center justify-center font-bold text-xs shrink-0">
                {initials}
              </div>
              {!isCompact && (
                <div className="min-w-0">
                  <p className="text-xs font-bold truncate">{user.name}</p>
                  <span
                    className={`inline-block mt-0.5 px-2 py-0.2 rounded text-[10px] font-bold ${
                      isAdmin ? 'bg-emerald-500 text-white' : 'bg-white/15 text-white/80'
                    }`}
                  >
                    {isAdmin ? 'Admin' : 'Researcher'}
                  </span>
                </div>
              )}
            </div>

            {isDrawer ? (
              <button
                onClick={onCloseMobile}
                className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition shrink-0"
                title="Close Menu"
                aria-label="Close Navigation Menu"
              >
                <X className="h-4 w-4" />
              </button>
            ) : (
              <button
                onClick={() => setCollapsed((c) => !c)}
                className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition shrink-0"
                title={collapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
                aria-label={collapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
              >
                {collapsed ? (
                  <ChevronRight className="h-4 w-4" />
                ) : (
                  <ChevronLeft className="h-4 w-4" />
                )}
              </button>
            )}
          </div>

          <nav className="p-2 space-y-1">
            {NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin).map((item) => {
              const Icon = item.icon;
              const isActive = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={isDrawer ? onCloseMobile : undefined}
                  title={isCompact ? item.label : undefined}
                  className={`flex items-center ${
                    isCompact ? 'justify-center px-2' : 'gap-2.5 px-3'
                  } py-2 rounded-xl text-xs font-semibold transition ${
                    isActive
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-white/80 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  {!isCompact && <span className="truncate">{item.label}</span>}
                </Link>
              );
            })}
          </nav>
        </div>

        {!isCompact && (
          <div className="p-3 border-t border-white/10 space-y-1.5 text-center">
            <a
              href="https://github.com/cujo-o/Power-System-Modelling-And-Simulation"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-[10px] font-semibold text-white/75 hover:text-white underline-offset-2 hover:underline transition"
            >
              Open Source (MIT) • GitHub
            </a>
            <p className="text-[10px] text-white/50 leading-snug">
              Copyright 2026 National Power System Modelling &amp; Simulation Platform • ML4PS FUT Minna
            </p>
          </div>
        )}
      </aside>
    );
  };

  return (
    <>
      {/* Desktop / Tablet Persistent Sidebar */}
      <div className="hidden md:flex shrink-0">{renderSidebarContent(false)}</div>

      {/* Mobile Slide-Over Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden print:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 flex h-full shadow-2xl">{renderSidebarContent(true)}</div>
        </div>
      )}
    </>
  );
};
