import {
  Activity,
  Bot,
  Boxes,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FlaskConical,
  Gauge,
  LayoutDashboard,
  Moon,
  PackageCheck,
  Play,
  Settings,
  Sun
} from 'lucide-react';
import type { ReactNode } from 'react';
import {
  ML_SYSTEM_META,
  type HardwareSnapshot,
  type MlSystemId,
  type StudioRouteId
} from '../types/studio.ts';

interface NavItem {
  readonly id: StudioRouteId;
  readonly label: string;
  readonly icon: typeof LayoutDashboard;
}

const NAV_ITEMS: readonly NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'datasets', label: 'Dataset Manager', icon: Database },
  { id: 'models', label: 'Model Explorer', icon: Boxes },
  { id: 'training', label: 'Training Studio', icon: Play },
  { id: 'monitor', label: 'Live Monitor', icon: Activity },
  { id: 'evaluation', label: 'Evaluation Lab', icon: Gauge },
  { id: 'experiments', label: 'Experiment Manager', icon: FlaskConical },
  { id: 'code', label: 'Code Studio', icon: Code2 },
  { id: 'agent', label: 'AI Engineering Agent', icon: Bot },
  { id: 'registry', label: 'Model Registry', icon: PackageCheck },
  { id: 'settings', label: 'Settings', icon: Settings }
];

interface LayoutProps {
  readonly activeRoute: StudioRouteId;
  readonly activeSystem: MlSystemId;
  readonly theme: 'dark' | 'light';
  readonly backendOnline: boolean;
  readonly wsConnected: boolean;
  readonly hardware: HardwareSnapshot | null;
  readonly onNavigate: (route: StudioRouteId) => void;
  readonly onSelectSystem: (sys: MlSystemId) => void;
  readonly onToggleTheme: () => void;
  readonly children: ReactNode;
}

export function StudioLayout({
  activeRoute,
  activeSystem,
  theme,
  backendOnline,
  wsConnected,
  hardware,
  onNavigate,
  onSelectSystem,
  onToggleTheme,
  children
}: LayoutProps) {
  return (
    <div className="flex h-screen w-screen overflow-hidden">
      <aside className="panel-surface flex w-64 shrink-0 flex-col border-r">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <div>
            <div className="mono text-xs font-bold tracking-wider text-[var(--accent-primary)]">
              PANELFLOW
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              Local AI/ML Dev Studio
            </div>
          </div>
          <span
            className={`mono rounded px-1.5 py-0.5 text-[10px] font-semibold ${
              backendOnline
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-red-500/15 text-red-400'
            }`}
          >
            {backendOnline ? 'API OK' : 'OFFLINE'}
          </span>
        </div>

        <div className="border-b border-[var(--border-subtle)] p-3">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Active ML Workspace
          </div>
          <div className="flex flex-col gap-1">
            {(Object.keys(ML_SYSTEM_META) as MlSystemId[]).map((sysId) => {
              const meta = ML_SYSTEM_META[sysId];
              const isSelected = activeSystem === sysId;
              return (
                <button
                  key={sysId}
                  type="button"
                  onClick={() => onSelectSystem(sysId)}
                  className={`flex items-center justify-between rounded px-2.5 py-1.5 text-left text-xs transition ${
                    isSelected
                      ? 'bg-[var(--accent-primary)]/15 font-semibold text-[var(--accent-primary)] ring-1 ring-[var(--accent-primary)]/40'
                      : 'hover:bg-[var(--bg-elevated)] text-[var(--text-main)]'
                  }`}
                >
                  <span className="truncate">{meta.title.replace(/^Model \d+: /, '')}</span>
                  <span className="mono ml-2 text-[9px] opacity-75">{meta.badge}</span>
                </button>
              );
            })}
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto p-2" aria-label="Studio Navigation">
          <div className="flex flex-col gap-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeRoute === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`flex items-center gap-2.5 rounded px-3 py-2 text-left text-xs transition ${
                    active
                      ? 'bg-[var(--bg-elevated)] font-semibold text-[var(--accent-primary)]'
                      : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-main)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-3 text-[11px]">
          <a
            href="/reader.html"
            className="elevated-surface flex items-center justify-between rounded px-2.5 py-2 font-medium hover:border-[var(--accent-primary)]"
          >
            <span>Open Comic Reader</span>
            <ExternalLink className="h-3.5 w-3.5 text-[var(--text-muted)]" />
          </a>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="panel-surface flex h-11 shrink-0 items-center justify-between border-b px-4">
          <div className="flex items-center gap-3 text-xs">
            <span className="font-semibold">
              {NAV_ITEMS.find((n) => n.id === activeRoute)?.label}
            </span>
            <span className="text-[var(--border-subtle)]">/</span>
            <span className="mono text-[11px] text-[var(--text-muted)]">
              {ML_SYSTEM_META[activeSystem].title}
            </span>
          </div>

          <div className="flex items-center gap-4 text-[11px]">
            {hardware ? (
              <div className="mono hidden items-center gap-3 text-[var(--text-muted)] md:flex">
                <span className="flex items-center gap-1">
                  <Cpu className="h-3.5 w-3.5 text-[var(--accent-info)]" />
                  CPU {hardware.cpuPercent.toFixed(0)}% ({hardware.cpuCount}c)
                </span>
                <span>
                  RAM {hardware.ramUsedGb}/{hardware.ramTotalGb} GB
                </span>
                <span>
                  {hardware.gpu.cudaAvailable
                    ? `CUDA: ${hardware.gpu.activeDeviceName}`
                    : `Torch CPU (${hardware.gpu.torchBuild})`}
                </span>
              </div>
            ) : null}

            <span
              className={`mono text-[10px] ${
                wsConnected ? 'text-emerald-400' : 'text-[var(--text-muted)]'
              }`}
            >
              {wsConnected ? 'WS LIVE' : 'WS IDLE'}
            </span>

            <button
              type="button"
              onClick={onToggleTheme}
              aria-label="Toggle color theme"
              className="elevated-surface rounded p-1.5 text-[var(--text-main)] hover:border-[var(--accent-primary)]"
            >
              {theme === 'dark' ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-5">{children}</main>
      </div>
    </div>
  );
}
