import { useState, type ReactNode } from 'react';
import {
  Activity,
  BarChart3,
  Layers,
  LayoutDashboard,
  Menu,
  Radio,
  Wifi,
  X,
} from 'lucide-react';
import type { OperatingMode } from '../protocol/types.ts';
import type { ConnectionStatus } from '../live/client.ts';

export type NavSection =
  | 'overview'
  | 'simulator'
  | 'inspector'
  | 'receiver'
  | 'comparison';

interface LayoutProps {
  activeSection: NavSection;
  onNavigate: (section: NavSection) => void;
  mode: OperatingMode;
  onModeChange: (mode: OperatingMode) => void;
  liveConnectionStatus: ConnectionStatus;
  onOpenSetupGuide: () => void;
  children: ReactNode;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  liveLabel?: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'simulator', label: 'Simulator', liveLabel: 'Live Sender', icon: Activity },
  { id: 'inspector', label: 'Queue & Packets', icon: Layers },
  { id: 'receiver', label: 'Receiver', icon: Radio },
  { id: 'comparison', label: 'Performance', icon: BarChart3 },
];

export function Layout({
  activeSection,
  onNavigate,
  mode,
  onModeChange,
  liveConnectionStatus,
  onOpenSetupGuide,
  children,
}: LayoutProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const activeItem = NAV_ITEMS.find((item) => item.id === activeSection) ?? NAV_ITEMS[0];
  const activeTitle =
    mode === 'LIVE' && activeItem.liveLabel ? activeItem.liveLabel : activeItem.label;

  const handleNavClick = (id: NavSection) => {
    onNavigate(id);
    setMobileMenuOpen(false);
  };

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="px-5 py-5 border-b border-slate-200">
        <div className="text-lg font-bold tracking-tight text-slate-900">WINDOWWISE</div>
        <p className="text-xs text-slate-500 mt-0.5 leading-snug">
          Intelligent Communication When Connectivity Is Limited
        </p>
      </div>

      {/* Operating Mode Segmented Switcher */}
      <div className="px-4 py-4 border-b border-slate-200">
        <div className="text-xs font-medium text-slate-500 mb-2">Operating Mode</div>
        <div
          className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg"
          role="group"
          aria-label="Operating Mode"
        >
          <button
            type="button"
            onClick={() => onModeChange('SIMULATION')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'SIMULATION'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Simulation
          </button>
          <button
            type="button"
            onClick={() => onModeChange('LIVE')}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'LIVE'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Live Device
          </button>
        </div>
        <div className="mt-2.5 text-xs text-slate-500 flex items-center gap-1.5">
          {mode === 'SIMULATION' ? (
            <span>Deterministic seeded engine</span>
          ) : (
            <>
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  liveConnectionStatus === 'CONNECTED'
                    ? 'bg-emerald-600'
                    : liveConnectionStatus === 'CONNECTING' || liveConnectionStatus === 'RECONNECTING'
                      ? 'bg-amber-500'
                      : 'bg-slate-400'
                }`}
                aria-hidden="true"
              />
              <span>
                WebSocket:{' '}
                <strong className="font-medium text-slate-700">
                  {liveConnectionStatus}
                </strong>
              </span>
            </>
          )}
        </div>
      </div>

      {/* Exact 5 Main Navigation Sections */}
      <nav aria-label="Primary Navigation" className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          const label = mode === 'LIVE' && item.liveLabel ? item.liveLabel : item.label;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left whitespace-nowrap ${
                isActive
                  ? 'bg-sky-50 text-sky-800'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  isActive ? 'text-sky-700' : 'text-slate-400'
                }`}
              />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200">
        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            onOpenSetupGuide();
          }}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
        >
          <Wifi className="w-3.5 h-3.5 text-sky-700" />
          <span>LAN &amp; WSS Setup Guide</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-30">
        {sidebarContent}
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[82vw] bg-white h-full shadow-xl z-10 flex flex-col">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-4 right-3 p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Clean Top Header Bar */}
        <header className="sticky top-0 z-20 h-14 bg-white/95 backdrop-blur-xs border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden lg:inline text-slate-500 whitespace-nowrap">
                {mode === 'SIMULATION' ? 'Simulation Mode' : 'Live Device Mode'}
              </span>
              <span className="hidden lg:inline text-slate-300" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">{activeTitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenSetupGuide}
              className="px-3.5 py-1.5 text-xs font-medium text-white bg-sky-700 hover:bg-sky-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <span className="sm:hidden">Setup Guide</span>
              <span className="hidden sm:inline">Setup &amp; Demo Guide</span>
            </button>
          </div>
        </header>

        <main className="flex-1 px-4 py-6 lg:px-8 lg:py-7 max-w-[1360px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
