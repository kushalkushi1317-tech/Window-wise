import { createDeterministicSimCrypto } from '../protocol/crypto.ts';
import { buildThreeLayerMessage } from '../protocol/layers.ts';
import type {
  Layer2Payload,
  Layer3Payload,
  MessageCategory,
  QueuedLayer,
  SeverityLevel,
} from '../protocol/types.ts';
import { FloodSensorMonitor, type FloodSensorReading } from './floodDetector.ts';
import { SeededRng } from './prng.ts';

export type ScenarioId = 'FLOOD_MONITORING' | 'HUMAN_SOS';

export interface SimulationConfig {
  scenario: ScenarioId;
  seed: number;
  durationTicks: number;       // e.g. 120 ticks (1 tick = 1 simulated second)
  bandwidthBytesPerTick: number; // e.g. 220 bytes/tick
  windowIntervalMin: number;   // minimum blackout gap between windows
  windowIntervalMax: number;   // maximum blackout gap between windows
  windowDurationMin: number;   // minimum short window duration in ticks
  windowDurationMax: number;   // maximum short window duration in ticks
  packetLossRate: number;      // 0..0.6
  ackLossRate: number;         // 0..0.6
  connectionDropRate: number;  // probability a window abruptly drops mid-transmission
}

export const DEFAULT_SIM_CONFIG: SimulationConfig = {
  scenario: 'FLOOD_MONITORING',
  seed: 202604,
  durationTicks: 120,
  bandwidthBytesPerTick: 260,
  windowIntervalMin: 10,
  windowIntervalMax: 18,
  windowDurationMin: 2,
  windowDurationMax: 4,
  packetLossRate: 0.12,
  ackLossRate: 0.12,
  connectionDropRate: 0.15,
};

export interface ConnectionWindow {
  windowId: number;
  startTick: number;
  endTick: number; // inclusive
  bandwidthBytesPerTick: number;
  capacityBytes: number;
  abruptDropTick?: number; // if set, connection fails unexpectedly during this tick
}

export interface LossOutcomeTable {
  packetLost: boolean[];
  ackLost: boolean[];
}

export interface NetworkTrace {
  config: SimulationConfig;
  windows: ConnectionWindow[];
  initialLayers: QueuedLayer[];
  lossTable: Record<string, LossOutcomeTable>; // keyed by layer.id -> per-attempt deterministic outcomes
  floodReadings: FloodSensorReading[];
  deviceIds: string[];
}

interface PendingIncidentDraft {
  tick: number;
  incidentId: string;
  deviceId: string;
  senderId: string;
  category: MessageCategory;
  severity: SeverityLevel;
  urgency: number;
  deadlineTicks: number;
  emergencyOverride: boolean;
  layer2Data: Omit<Layer2Payload, 'incidentId' | 'messageId' | 'category' | 'simulated'>;
  layer3Data: Omit<Layer3Payload, 'incidentId' | 'messageId' | 'simulated'>;
}

function generateWindows(config: SimulationConfig, rng: SeededRng): ConnectionWindow[] {
  const windows: ConnectionWindow[] = [];
  let cursor = rng.nextInt(4, 9);
  let windowId = 1;

  while (cursor < config.durationTicks) {
    const duration = rng.nextInt(
      Math.max(1, config.windowDurationMin),
      Math.max(config.windowDurationMin, config.windowDurationMax)
    );
    const endTick = Math.min(config.durationTicks - 1, cursor + duration - 1);
    const actualDuration = endTick - cursor + 1;
    const capacityBytes = actualDuration * config.bandwidthBytesPerTick;

    // Occasional sudden mid-window connection drop on windows >= 2 ticks
    let abruptDropTick: number | undefined;
    if (actualDuration >= 2 && rng.chance(config.connectionDropRate)) {
      abruptDropTick = endTick;
    }

    windows.push({
      windowId,
      startTick: cursor,
      endTick,
      bandwidthBytesPerTick: config.bandwidthBytesPerTick,
      capacityBytes,
      abruptDropTick,
    });

    windowId += 1;
    const gap = rng.nextInt(
      Math.max(2, config.windowIntervalMin),
      Math.max(config.windowIntervalMin, config.windowIntervalMax)
    );
    cursor = endTick + gap;
  }

  return windows;
}

function generateFloodScenario(
  config: SimulationConfig,
  rng: SeededRng
): { drafts: PendingIncidentDraft[]; floodReadings: FloodSensorReading[]; deviceIds: string[] } {
  const north = new FloodSensorMonitor('FLOOD-NORTH-01');
  const south = new FloodSensorMonitor('FLOOD-SOUTH-02');
  const floodReadings: FloodSensorReading[] = [];
  const drafts: PendingIncidentDraft[] = [];

  const sampleTicks: number[] = [];
  for (let t = 2; t < config.durationTicks - 8; t += 7) {
    sampleTicks.push(t);
  }

  let northLevel = 1.65;
  let southLevel = 1.55;
  let prevNorthAlert = 'NORMAL';
  let prevSouthAlert = 'NORMAL';
  let incCounter = 1;

  // Pick one tick for an isolated sensor fault spike on North sensor to verify fault filtering
  const faultTickIndex = Math.min(3, Math.floor(sampleTicks.length / 3));

  sampleTicks.forEach((tick, idx) => {
    const progress = idx / Math.max(1, sampleTicks.length - 1);
    const noiseN = (rng.next() - 0.45) * 0.14;
    const noiseS = (rng.next() - 0.45) * 0.12;

    let rawNorth = northLevel;
    if (idx === faultTickIndex) {
      // Isolated implausible sensor glitch (+7.9m spike in one tick)
      rawNorth = 9.45;
    } else if (progress < 0.28) {
      northLevel = Math.max(1.4, northLevel + 0.08 + noiseN);
      rawNorth = northLevel;
    } else if (progress < 0.72) {
      // Sustained heavy inflow pushing toward hard-danger threshold (4.20m)
      northLevel = northLevel + 0.44 + noiseN;
      rawNorth = northLevel;
    } else {
      northLevel = northLevel + 0.18 + noiseN;
      rawNorth = northLevel;
    }

    southLevel = Math.max(1.3, southLevel + (progress > 0.35 ? 0.25 : 0.06) + noiseS);

    const tempN = 14.2 - progress * 1.4 + (rng.next() - 0.5) * 0.3;
    const tempS = 14.8 - progress * 1.1 + (rng.next() - 0.5) * 0.3;

    const rNorth = north.ingest(tick, rawNorth, tempN);
    const rSouth = south.ingest(tick, southLevel, tempS);
    floodReadings.push(rNorth, rSouth);

    // Routine low-priority status/telemetry messages create realistic queue backlog
    if (idx % 2 === 0) {
      drafts.push({
        tick,
        incidentId: `INC-SYS-${String(incCounter++).padStart(3, '0')}`,
        deviceId: 'GATEWAY-BASIN-01',
        senderId: 'TELEMETRY-HUB',
        category: 'SYSTEM_STATUS',
        severity: 'LOW',
        urgency: 0.18,
        deadlineTicks: 55,
        emergencyOverride: false,
        layer2Data: {
          summary: `Routine basin telemetry digest (Simulated) — North ${rNorth.rollingMean}m avg, South ${rSouth.rollingMean}m avg`,
          waterLevelMeters: rNorth.rollingMean,
          temperatureC: rNorth.temperatureC,
          alertLevel: 'NORMAL',
          sensorId: 'GATEWAY-BASIN-01',
          coordinates: { lat: 37.8044, lon: -122.2712, label: 'Simulated Basin Relay' },
        },
        layer3Data: {
          batteryPercent: Math.max(42, Math.round(94 - progress * 22)),
          signalDbm: -108 - rng.nextInt(0, 12),
          sensorTrend: `Rolling baseline mean=${rNorth.rollingMean}m, σ=${rNorth.rollingStdDev}m`,
          deviceDiagnostics: 'Solar charger idle · LoRa link intermittent · Storage 18%',
          timestampIso: `2026-12-12T07:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}Z`,
          additionalContext: 'Simulated periodic health report queued ahead of surge events.',
        },
      });
    }

    // Isolated fault spike emits non-emergency diagnostic alert (NOT critical!)
    if (rNorth.sensorFaultSuspected) {
      drafts.push({
        tick: tick + 1,
        incidentId: `INC-FLT-${String(incCounter++).padStart(3, '0')}`,
        deviceId: rNorth.sensorId,
        senderId: 'FLOOD-MONITOR-N',
        category: 'SYSTEM_STATUS',
        severity: 'MEDIUM',
        urgency: 0.35,
        deadlineTicks: 40,
        emergencyOverride: false,
        layer2Data: {
          summary: `Filtered sensor fault spike (${rNorth.waterLevelMeters}m) on ${rNorth.sensorId} (Simulated)`,
          waterLevelMeters: rNorth.waterLevelMeters,
          rateOfRiseMPerHr: 0,
          temperatureC: rNorth.temperatureC,
          alertLevel: 'NORMAL',
          sensorId: rNorth.sensorId,
          coordinates: { lat: 37.8199, lon: -122.2651, label: 'Simulated North Weir' },
        },
        layer3Data: {
          batteryPercent: 81,
          signalDbm: -112,
          sensorTrend: rNorth.explanation,
          deviceDiagnostics: 'Ultrasonic transducer spike rejected by plausibility guard',
          timestampIso: `2026-12-12T07:00:${String(tick % 60).padStart(2, '0')}Z`,
          additionalContext: 'Does not trigger emergency override; queued below flood warnings.',
        },
      });
    }

    // Emit layered alert whenever North sensor escalates or hits CRITICAL
    if (
      !rNorth.sensorFaultSuspected &&
      rNorth.alertLevel !== 'NORMAL' &&
      (rNorth.alertLevel !== prevNorthAlert || rNorth.alertLevel === 'CRITICAL')
    ) {
      const isCrit = rNorth.alertLevel === 'CRITICAL';
      const sev: SeverityLevel =
        rNorth.alertLevel === 'CRITICAL'
          ? 'CRITICAL'
          : rNorth.alertLevel === 'WARNING'
            ? 'HIGH'
            : 'MEDIUM';
      drafts.push({
        tick: tick + 1,
        incidentId: `INC-FLD-${String(incCounter++).padStart(3, '0')}`,
        deviceId: rNorth.sensorId,
        senderId: 'FLOOD-MONITOR-N',
        category: isCrit ? 'DANGER' : 'SENSOR_ALERT',
        severity: sev,
        urgency: isCrit ? 0.98 : sev === 'HIGH' ? 0.8 : 0.55,
        deadlineTicks: isCrit ? 22 : 34,
        emergencyOverride: isCrit,
        layer2Data: {
          summary: `${rNorth.alertLevel} flood level ${rNorth.waterLevelMeters}m at North Weir (Simulated)`,
          waterLevelMeters: rNorth.waterLevelMeters,
          rateOfRiseMPerHr: rNorth.rateOfRiseMPerHr,
          temperatureC: rNorth.temperatureC,
          alertLevel: rNorth.alertLevel,
          sensorId: rNorth.sensorId,
          coordinates: { lat: 37.8199, lon: -122.2651, label: 'Simulated North Weir' },
          immediateHazard: rNorth.explanation,
        },
        layer3Data: {
          batteryPercent: Math.max(38, Math.round(88 - progress * 25)),
          signalDbm: -114,
          sensorTrend: `Mean ${rNorth.rollingMean}m · StdDev ${rNorth.rollingStdDev}m · +${rNorth.deviationSigma}σ`,
          deviceDiagnostics: rNorth.hardDangerTriggered
            ? 'Hard-danger threshold 4.20m breached'
            : 'Statistical rate-of-rise escalation',
          timestampIso: `2026-12-12T07:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}Z`,
          additionalContext: 'Simulated hydrologic telemetry — not real emergency dispatch.',
        },
      });
      prevNorthAlert = rNorth.alertLevel;
    }

    // South sensor escalation
    if (
      !rSouth.sensorFaultSuspected &&
      rSouth.alertLevel !== 'NORMAL' &&
      rSouth.alertLevel !== prevSouthAlert
    ) {
      const isCrit = rSouth.alertLevel === 'CRITICAL';
      const sev: SeverityLevel = isCrit
        ? 'CRITICAL'
        : rSouth.alertLevel === 'WARNING'
          ? 'HIGH'
          : 'MEDIUM';
      drafts.push({
        tick: tick + 2,
        incidentId: `INC-FLD-${String(incCounter++).padStart(3, '0')}`,
        deviceId: rSouth.sensorId,
        senderId: 'FLOOD-MONITOR-S',
        category: isCrit ? 'DANGER' : 'SENSOR_ALERT',
        severity: sev,
        urgency: isCrit ? 0.95 : sev === 'HIGH' ? 0.74 : 0.5,
        deadlineTicks: isCrit ? 24 : 36,
        emergencyOverride: isCrit,
        layer2Data: {
          summary: `${rSouth.alertLevel} water rise ${rSouth.waterLevelMeters}m at South Culvert (Simulated)`,
          waterLevelMeters: rSouth.waterLevelMeters,
          rateOfRiseMPerHr: rSouth.rateOfRiseMPerHr,
          temperatureC: rSouth.temperatureC,
          alertLevel: rSouth.alertLevel,
          sensorId: rSouth.sensorId,
          coordinates: { lat: 37.7892, lon: -122.2584, label: 'Simulated South Culvert' },
          immediateHazard: rSouth.explanation,
        },
        layer3Data: {
          batteryPercent: Math.max(45, Math.round(91 - progress * 18)),
          signalDbm: -111,
          sensorTrend: `Mean ${rSouth.rollingMean}m · StdDev ${rSouth.rollingStdDev}m`,
          deviceDiagnostics: 'South basin gauge nominal',
          timestampIso: `2026-12-12T07:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}Z`,
          additionalContext: 'Simulated secondary river gauge reading.',
        },
      });
      prevSouthAlert = rSouth.alertLevel;
    }
  });

  return {
    drafts,
    floodReadings,
    deviceIds: ['FLOOD-NORTH-01', 'FLOOD-SOUTH-02', 'GATEWAY-BASIN-01'],
  };
}

function generateHumanSosScenario(
  config: SimulationConfig,
  rng: SeededRng
): { drafts: PendingIncidentDraft[]; floodReadings: FloodSensorReading[]; deviceIds: string[] } {
  const drafts: PendingIncidentDraft[] = [];
  let incCounter = 1;

  // Background routine check-ins and status telemetry clogging FIFO queues
  for (let tick = 1; tick < config.durationTicks - 12; tick += 9) {
    drafts.push({
      tick,
      incidentId: `INC-STAT-${String(incCounter++).padStart(3, '0')}`,
      deviceId: `NODE-RELAY-0${(incCounter % 2) + 1}`,
      senderId: 'FIELD-BEACON',
      category: 'SYSTEM_STATUS',
      severity: 'LOW',
      urgency: 0.15 + rng.next() * 0.1,
      deadlineTicks: 50,
      emergencyOverride: false,
      layer2Data: {
        summary: `Routine beacon heartbeat & cache sync (Simulated) at t=${tick}`,
        coordinates: { lat: 34.1478, lon: -118.1445, label: 'Simulated Trailhead Relay' },
        temperatureC: Number((18.5 + rng.next() * 2).toFixed(1)),
      },
      layer3Data: {
        batteryPercent: Math.max(30, 96 - Math.floor(tick / 3)),
        signalDbm: -116,
        deviceDiagnostics: 'Routine mesh neighbor table snapshot · 4 peers idle',
        timestampIso: `2026-12-12T07:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}Z`,
        additionalContext: 'Simulated non-critical background beacon traffic.',
      },
    });
  }

  // Human SOS incidents across all 4 required categories: MEDICAL, TRAPPED, DANGER, LOST
  const sosTemplates: Array<{
    tickFrac: number;
    deviceId: string;
    senderId: string;
    category: 'MEDICAL' | 'TRAPPED' | 'DANGER' | 'LOST';
    severity: SeverityLevel;
    urgency: number;
    deadlineTicks: number;
    emergencyOverride: boolean;
    summary: string;
    coords: { lat: number; lon: number; label: string };
    heartRateBpm?: number;
    victimsCount: number;
    hazard: string;
    context: string;
  }> = [
    {
      tickFrac: 0.18,
      deviceId: 'HANDSET-ALPHA',
      senderId: 'HIKER-A1',
      category: 'LOST',
      severity: 'HIGH',
      urgency: 0.72,
      deadlineTicks: 38,
      emergencyOverride: false,
      summary: 'Disoriented off-trail after fogbank; shelter found but low supplies (Simulated)',
      coords: { lat: 34.2104, lon: -118.0812, label: 'Simulated Ridge Sector 4' },
      heartRateBpm: 98,
      victimsCount: 1,
      hazard: 'Low visibility, dropping evening temperature',
      context: 'Simulated GPS fix accuracy ±18m; whistle and headlamp active.',
    },
    {
      tickFrac: 0.34,
      deviceId: 'HANDSET-BRAVO',
      senderId: 'RESPONDER-B2',
      category: 'MEDICAL',
      severity: 'CRITICAL',
      urgency: 0.99,
      deadlineTicks: 22,
      emergencyOverride: true,
      summary: 'Severe dehydration & suspected fracture; immobile at canyon floor (Simulated)',
      coords: { lat: 34.1981, lon: -118.1095, label: 'Simulated Canyon Floor B' },
      heartRateBpm: 134,
      victimsCount: 1,
      hazard: 'Acute medical distress requiring urgent evacuation',
      context: 'Simulated wearable vitals attached; first-aid stabilization underway.',
    },
    {
      tickFrac: 0.56,
      deviceId: 'HANDSET-CHARLIE',
      senderId: 'SURVIVOR-C3',
      category: 'TRAPPED',
      severity: 'CRITICAL',
      urgency: 0.97,
      deadlineTicks: 24,
      emergencyOverride: true,
      summary: 'Two people trapped behind rockslide blocking access tunnel (Simulated)',
      coords: { lat: 34.1842, lon: -118.1228, label: 'Simulated Tunnel Entrance East' },
      heartRateBpm: 122,
      victimsCount: 2,
      hazard: 'Unstable debris overhang, intermittent air flow',
      context: 'Simulated emergency beacon — not connected to real emergency services.',
    },
    {
      tickFrac: 0.74,
      deviceId: 'HANDSET-DELTA',
      senderId: 'SCOUT-D4',
      category: 'DANGER',
      severity: 'CRITICAL',
      urgency: 0.94,
      deadlineTicks: 24,
      emergencyOverride: true,
      summary: 'Fast-moving brushfire smoke crossing evacuation trail (Simulated)',
      coords: { lat: 34.1765, lon: -118.1331, label: 'Simulated West Firebreak' },
      heartRateBpm: 118,
      victimsCount: 3,
      hazard: 'Heavy smoke & advancing ember line',
      context: 'Simulated hazard notice for shelter-in-place coordination.',
    },
  ];

  for (const tpl of sosTemplates) {
    const tick = Math.max(4, Math.min(config.durationTicks - 14, Math.round(config.durationTicks * tpl.tickFrac)));
    drafts.push({
      tick,
      incidentId: `INC-SOS-${String(incCounter++).padStart(3, '0')}`,
      deviceId: tpl.deviceId,
      senderId: tpl.senderId,
      category: tpl.category,
      severity: tpl.severity,
      urgency: tpl.urgency,
      deadlineTicks: tpl.deadlineTicks,
      emergencyOverride: tpl.emergencyOverride,
      layer2Data: {
        summary: tpl.summary,
        coordinates: tpl.coords,
        heartRateBpm: tpl.heartRateBpm,
        victimsCount: tpl.victimsCount,
        immediateHazard: tpl.hazard,
      },
      layer3Data: {
        batteryPercent: rng.nextInt(14, 52),
        signalDbm: -118 - rng.nextInt(0, 8),
        deviceDiagnostics: 'Low-power emergency radio duty cycle active',
        timestampIso: `2026-12-12T07:${String(Math.floor(tick / 60)).padStart(2, '0')}:${String(tick % 60).padStart(2, '0')}Z`,
        additionalContext: tpl.context,
      },
    });
  }

  return {
    drafts: drafts.sort((a, b) => a.tick - b.tick),
    floodReadings: [],
    deviceIds: ['HANDSET-ALPHA', 'HANDSET-BRAVO', 'HANDSET-CHARLIE', 'HANDSET-DELTA', 'NODE-RELAY-01', 'NODE-RELAY-02'],
  };
}

/**
 * Generates one deterministic, shared NetworkTrace that BOTH FIFO and WINDOWWISE
 * execute against using identical cloned inputs.
 */
export async function generateSharedNetworkTrace(
  config: SimulationConfig
): Promise<NetworkTrace> {
  const rng = new SeededRng(config.seed);
  const cryptoCtx = await createDeterministicSimCrypto(config.seed);
  const windows = generateWindows(config, rng);

  const scenarioOutput =
    config.scenario === 'FLOOD_MONITORING'
      ? generateFloodScenario(config, rng)
      : generateHumanSosScenario(config, rng);

  const deviceSeq = new Map<string, number>();
  const initialLayers: QueuedLayer[] = [];
  const lossTable: Record<string, LossOutcomeTable> = {};

  for (let i = 0; i < scenarioOutput.drafts.length; i++) {
    const draft = scenarioOutput.drafts[i];
    const nextSeq = (deviceSeq.get(draft.deviceId) ?? 0) + 1;
    deviceSeq.set(draft.deviceId, nextSeq + 2);

    const layers = await buildThreeLayerMessage({
      ctx: cryptoCtx,
      messageId: `MSG-${String(i + 1).padStart(3, '0')}`,
      incidentId: draft.incidentId,
      deviceId: draft.deviceId,
      senderId: draft.senderId,
      category: draft.category,
      severity: draft.severity,
      urgency: draft.urgency,
      createdAt: draft.tick,
      deadlineTicksOrMs: draft.deadlineTicks,
      emergencyOverride: draft.emergencyOverride,
      startSequenceNumber: nextSeq,
      simulated: true,
      layer2Data: draft.layer2Data,
      layer3Data: draft.layer3Data,
    });

    for (const layer of layers) {
      initialLayers.push(layer);
      // Pre-roll deterministic packet-loss and ACK-loss outcomes per retry attempt
      // so FIFO and WINDOWWISE face identical loss conditions per layer attempt.
      const packetLost: boolean[] = [];
      const ackLost: boolean[] = [];
      for (let attempt = 0; attempt < layer.maxRetries + 2; attempt++) {
        packetLost.push(rng.chance(config.packetLossRate));
        ackLost.push(rng.chance(config.ackLossRate));
      }
      lossTable[layer.id] = { packetLost, ackLost };
    }
  }

  return {
    config,
    windows,
    initialLayers,
    lossTable,
    floodReadings: scenarioOutput.floodReadings,
    deviceIds: scenarioOutput.deviceIds,
  };
}
