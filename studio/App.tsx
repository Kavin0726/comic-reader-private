import { useEffect, useState } from 'react';
import { connectMonitorWebSocket, studioApi } from './api/client.ts';
import { StudioLayout } from './components/Layout.tsx';
import { AgentPage } from './pages/AgentPage.tsx';
import { CodeStudioPage } from './pages/CodeStudioPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DatasetManagerPage } from './pages/DatasetManagerPage.tsx';
import { EvaluationLabPage } from './pages/EvaluationLabPage.tsx';
import { ExperimentManagerPage } from './pages/ExperimentManagerPage.tsx';
import { LiveMonitorPage } from './pages/LiveMonitorPage.tsx';
import { ModelExplorerPage } from './pages/ModelExplorerPage.tsx';
import { RegistryPage } from './pages/RegistryPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { TrainingStudioPage } from './pages/TrainingStudioPage.tsx';
import {
  type DashboardPayload,
  type HardwareSnapshot,
  type MlSystemId,
  type StudioRouteId
} from './types/studio.ts';

export function App() {
  const [route, setRoute] = useState<StudioRouteId>('dashboard');
  const [activeSystem, setActiveSystem] = useState<MlSystemId>('comic_understanding');
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [backendOnline, setBackendOnline] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [dashError, setDashError] = useState<string | null>(null);
  const [hardware, setHardware] = useState<HardwareSnapshot | null>(null);
  const [lastRunId, setLastRunId] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    let active = true;
    const loadInitial = async () => {
      try {
        const [health, dash] = await Promise.all([
          studioApi.getHealth(),
          studioApi.getDashboard()
        ]);
        if (!active) return;
        setBackendOnline(health.status === 'ok');
        setDashboard(dash);
        setHardware(dash.hardware);
        setDashError(null);
      } catch (err) {
        if (!active) return;
        setBackendOnline(false);
        setDashError(err instanceof Error ? err.message : 'Backend connection failed');
      }
    };

    void loadInitial();
    const disconnect = connectMonitorWebSocket(
      (msg) => {
        if (msg.type === 'telemetry') {
          setHardware(msg.hardware);
          setBackendOnline(true);
        }
      },
      (connected) => setWsConnected(connected)
    );

    return () => {
      active = false;
      disconnect();
    };
  }, [route]);

  const handleSelectSystem = (sys: MlSystemId, nextRoute?: StudioRouteId) => {
    setActiveSystem(sys);
    if (nextRoute) setRoute(nextRoute);
  };

  return (
    <StudioLayout
      activeRoute={route}
      activeSystem={activeSystem}
      theme={theme}
      backendOnline={backendOnline}
      wsConnected={wsConnected}
      hardware={hardware}
      onNavigate={setRoute}
      onSelectSystem={setActiveSystem}
      onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
    >
      {route === 'dashboard' ? (
        <DashboardPage
          data={dashboard}
          error={dashError}
          onSelectSystem={handleSelectSystem}
        />
      ) : route === 'datasets' ? (
        <DatasetManagerPage activeSystem={activeSystem} />
      ) : route === 'models' ? (
        <ModelExplorerPage activeSystem={activeSystem} />
      ) : route === 'training' ? (
        <TrainingStudioPage
          activeSystem={activeSystem}
          hardware={hardware}
          onRunStarted={(runId) => {
            setLastRunId(runId);
            setRoute('monitor');
          }}
        />
      ) : route === 'monitor' ? (
        <LiveMonitorPage initialRunId={lastRunId} hardware={hardware} />
      ) : route === 'evaluation' ? (
        <EvaluationLabPage activeSystem={activeSystem} />
      ) : route === 'experiments' ? (
        <ExperimentManagerPage activeSystem={activeSystem} />
      ) : route === 'code' ? (
        <CodeStudioPage theme={theme} />
      ) : route === 'agent' ? (
        <AgentPage activeSystem={activeSystem} />
      ) : route === 'registry' ? (
        <RegistryPage activeSystem={activeSystem} />
      ) : (
        <SettingsPage />
      )}
    </StudioLayout>
  );
}
