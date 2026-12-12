export type FloodAlertLevel = 'NORMAL' | 'WATCH' | 'WARNING' | 'CRITICAL';

export interface FloodSensorReading {
  tick: number;
  sensorId: string;
  waterLevelMeters: number;
  temperatureC: number;
  rollingMean: number;
  rollingStdDev: number;
  deviationSigma: number;
  rateOfRiseMPerHr: number;
  alertLevel: FloodAlertLevel;
  sensorFaultSuspected: boolean;
  hardDangerTriggered: boolean;
  sensorStatus: 'ONLINE' | 'FAULT_SPIKE_FILTERED';
  explanation: string;
}

export interface FloodDetectorConfig {
  rollingWindowSize: number;
  hardDangerLevelMeters: number;
  warningLevelMeters: number;
  watchLevelMeters: number;
  maxPlausibleSingleTickJumpMeters: number;
  maxPhysicalLevelMeters: number;
  tickDurationHours: number;
}

export const DEFAULT_FLOOD_CONFIG: FloodDetectorConfig = {
  rollingWindowSize: 6,
  hardDangerLevelMeters: 4.2,
  warningLevelMeters: 3.4,
  watchLevelMeters: 2.6,
  maxPlausibleSingleTickJumpMeters: 2.8,
  maxPhysicalLevelMeters: 8.5,
  tickDurationHours: 0.25, // 15 min per telemetry reading tick for rate-of-rise math
};

/**
 * Transparent statistical flood monitor (no AI claims).
 * Uses rolling mean, rolling standard deviation, rate-of-rise, a fixed hard-danger
 * threshold override, and isolated implausible sensor-spike filtering.
 */
export class FloodSensorMonitor {
  readonly sensorId: string;
  private readonly cfg: FloodDetectorConfig;
  private history: number[] = [];

  constructor(sensorId: string, cfg: FloodDetectorConfig = DEFAULT_FLOOD_CONFIG) {
    this.sensorId = sensorId;
    this.cfg = cfg;
  }

  ingest(tick: number, rawWaterLevel: number, temperatureC: number): FloodSensorReading {
    const prev = this.history.length > 0 ? this.history[this.history.length - 1] : rawWaterLevel;
    const rollingMean =
      this.history.length > 0
        ? this.history.reduce((s, v) => s + v, 0) / this.history.length
        : rawWaterLevel;

    const variance =
      this.history.length > 1
        ? this.history.reduce((s, v) => s + (v - rollingMean) ** 2, 0) / this.history.length
        : 0;
    const rollingStdDev = Math.sqrt(variance);
    const singleJump = Math.abs(rawWaterLevel - prev);

    // Detect implausible isolated spike (e.g., sensor electrical glitch / negative reading / >8.5m jump)
    const isImplausibleSpike =
      rawWaterLevel < 0 ||
      rawWaterLevel > this.cfg.maxPhysicalLevelMeters ||
      (this.history.length >= 2 && singleJump > this.cfg.maxPlausibleSingleTickJumpMeters);

    if (isImplausibleSpike) {
      return {
        tick,
        sensorId: this.sensorId,
        waterLevelMeters: Number(rawWaterLevel.toFixed(2)),
        temperatureC: Number(temperatureC.toFixed(1)),
        rollingMean: Number(rollingMean.toFixed(2)),
        rollingStdDev: Number(rollingStdDev.toFixed(3)),
        deviationSigma: rollingStdDev > 0.01 ? Number(((rawWaterLevel - rollingMean) / rollingStdDev).toFixed(2)) : 0,
        rateOfRiseMPerHr: 0,
        alertLevel: 'NORMAL',
        sensorFaultSuspected: true,
        hardDangerTriggered: false,
        sensorStatus: 'FAULT_SPIKE_FILTERED',
        explanation: `Implausible single-step jump (${rawWaterLevel.toFixed(2)}m from ${prev.toFixed(2)}m) flagged as sensor fault; baseline unchanged.`,
      };
    }

    const rateOfRiseMPerHr =
      this.history.length > 0 ? (rawWaterLevel - prev) / this.cfg.tickDurationHours : 0;
    const deviationSigma =
      rollingStdDev > 0.01 ? (rawWaterLevel - rollingMean) / rollingStdDev : 0;

    // Update rolling baseline with validated reading
    this.history.push(rawWaterLevel);
    if (this.history.length > this.cfg.rollingWindowSize) {
      this.history.shift();
    }

    const hardDangerTriggered = rawWaterLevel >= this.cfg.hardDangerLevelMeters;

    let alertLevel: FloodAlertLevel = 'NORMAL';
    let explanation = 'Within baseline water-level parameters.';

    if (hardDangerTriggered) {
      alertLevel = 'CRITICAL';
      explanation = `Hard-danger threshold (${this.cfg.hardDangerLevelMeters}m) crossed at ${rawWaterLevel.toFixed(2)}m; emergency override eligible.`;
    } else if (rawWaterLevel >= 3.9 && rateOfRiseMPerHr >= 0.9) {
      alertLevel = 'CRITICAL';
      explanation = `Rapid surge (${rateOfRiseMPerHr.toFixed(2)} m/hr) approaching levee crest at ${rawWaterLevel.toFixed(2)}m.`;
    } else if (
      rawWaterLevel >= this.cfg.warningLevelMeters ||
      rateOfRiseMPerHr >= 0.7 ||
      (deviationSigma >= 3.0 && rawWaterLevel >= 2.8)
    ) {
      alertLevel = 'WARNING';
      explanation = `Warning threshold met: level ${rawWaterLevel.toFixed(2)}m, rise ${rateOfRiseMPerHr.toFixed(2)} m/hr (${deviationSigma.toFixed(1)}σ above baseline).`;
    } else if (
      rawWaterLevel >= this.cfg.watchLevelMeters ||
      rateOfRiseMPerHr >= 0.35 ||
      (deviationSigma >= 2.0 && rawWaterLevel >= 2.2)
    ) {
      alertLevel = 'WATCH';
      explanation = `Watch state: elevated level ${rawWaterLevel.toFixed(2)}m (+${deviationSigma.toFixed(1)}σ vs rolling mean ${rollingMean.toFixed(2)}m).`;
    }

    return {
      tick,
      sensorId: this.sensorId,
      waterLevelMeters: Number(rawWaterLevel.toFixed(2)),
      temperatureC: Number(temperatureC.toFixed(1)),
      rollingMean: Number(rollingMean.toFixed(2)),
      rollingStdDev: Number(rollingStdDev.toFixed(3)),
      deviationSigma: Number(deviationSigma.toFixed(2)),
      rateOfRiseMPerHr: Number(rateOfRiseMPerHr.toFixed(2)),
      alertLevel,
      sensorFaultSuspected: false,
      hardDangerTriggered,
      sensorStatus: 'ONLINE',
      explanation,
    };
  }
}
