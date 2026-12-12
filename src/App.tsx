import { useCallback, useEffect, useState } from 'react';
import { ComparisonPage } from './components/ComparisonPage.tsx';
import { Layout, type NavSection } from './components/Layout.tsx';
import { OverviewPage } from './components/OverviewPage.tsx';
import { QueueInspectorPage } from './components/QueueInspectorPage.tsx';
import { ReceiverPage } from './components/ReceiverPage.tsx';
import { SetupGuideModal } from './components/SetupGuideModal.tsx';
import { SimulatorPage } from './components/SimulatorPage.tsx';
import { useLiveDevice } from './live/useLiveDevice.ts';
import type { OperatingMode } from './protocol/types.ts';
import {
  runComparisonSimulation,
  type ComparisonSimulationResult,
} from './simulator/engine.ts';
import {
  DEFAULT_SIM_CONFIG,
  type SimulationConfig,
} from './simulator/scenarios.ts';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mode, setMode] = useState<OperatingMode>('SIMULATION');
  const [simConfig, setSimConfig] = useState<SimulationConfig>(DEFAULT_SIM_CONFIG);
  const [simResult, setSimResult] = useState<ComparisonSimulationResult | null>(null);
  const [simRunning, setSimRunning] = useState<boolean>(false);
  const [setupGuideOpen, setSetupGuideOpen] = useState<boolean>(false);

  const { liveState, client: liveClient } = useLiveDevice();

  const executeSimulation = useCallback(async (cfg: SimulationConfig) => {
    setSimRunning(true);
    try {
      const result = await runComparisonSimulation(cfg);
      setSimResult(result);
    } finally {
      setSimRunning(false);
    }
  }, []);

  // Run initial deterministic seeded simulation once on boot so all Simulation Mode views are immediately populated
  useEffect(() => {
    void executeSimulation(DEFAULT_SIM_CONFIG);
  }, [executeSimulation]);

  const handleSwitchToLiveRole = (role: 'SENDER' | 'RECEIVER') => {
    setMode('LIVE');
    liveClient.setRole(role);
    setActiveSection(role === 'SENDER' ? 'simulator' : 'receiver');
  };

  return (
    <>
      <Layout
        activeSection={activeSection}
        onNavigate={setActiveSection}
        mode={mode}
        onModeChange={setMode}
        liveConnectionStatus={liveState.connectionStatus}
        onOpenSetupGuide={() => setSetupGuideOpen(true)}
      >
        {activeSection === 'overview' && (
          <OverviewPage
            mode={mode}
            onModeChange={setMode}
            onNavigate={setActiveSection}
            simResult={simResult}
            liveState={liveState}
            onOpenSetupGuide={() => setSetupGuideOpen(true)}
            onSwitchToLiveRole={handleSwitchToLiveRole}
          />
        )}

        {activeSection === 'simulator' && (
          <SimulatorPage
            mode={mode}
            simConfig={simConfig}
            onSimConfigChange={setSimConfig}
            simResult={simResult}
            simRunning={simRunning}
            onRunSimulation={(cfg) => void executeSimulation(cfg ?? simConfig)}
            liveState={liveState}
            liveClient={liveClient}
            onNavigate={setActiveSection}
            onOpenSetupGuide={() => setSetupGuideOpen(true)}
          />
        )}

        {activeSection === 'inspector' && (
          <QueueInspectorPage
            mode={mode}
            simResult={simResult}
            liveState={liveState}
            liveClient={liveClient}
          />
        )}

        {activeSection === 'receiver' && (
          <ReceiverPage
            mode={mode}
            simResult={simResult}
            liveState={liveState}
            liveClient={liveClient}
            onOpenSetupGuide={() => setSetupGuideOpen(true)}
          />
        )}

        {activeSection === 'comparison' && (
          <ComparisonPage
            mode={mode}
            simResult={simResult}
            simRunning={simRunning}
            onRerunSimulation={() => void executeSimulation(simConfig)}
            liveState={liveState}
          />
        )}
      </Layout>

      <SetupGuideModal
        isOpen={setupGuideOpen}
        onClose={() => setSetupGuideOpen(false)}
        onApplyWsUrl={(url) => {
          liveClient.setWsUrl(url);
          setMode('LIVE');
        }}
      />
    </>
  );
}
