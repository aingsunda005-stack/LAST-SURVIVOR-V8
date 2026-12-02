import type {
  CombatantDeltaPatch,
  CombatantSnapshot,
  ConnectionStatus,
  DetectedConnectionKind,
  EffectiveConnectionTier,
  MatchDeltaPayload,
  NetworkModePreset,
  NetworkQualityGrade,
  NetworkSettings,
  SafeZoneState,
} from './types.ts';

export const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  mode: 'auto',
  autoOptimize: true,
  lowDataMode: false,
  stableConnectionMode: false,
  highPerformanceMode: false,
  autoReconnect: true,
  showQualityIndicator: true,
  showMonitoringOverlay: false,
};

const VALID_MODES: ReadonlyArray<NetworkModePreset> = [
  'auto',
  'low_data',
  'stable',
  'high_performance',
];

export function sanitizeNetworkSettings(
  raw?: Partial<NetworkSettings> | null,
  defaults: NetworkSettings = DEFAULT_NETWORK_SETTINGS
): NetworkSettings {
  const merged = { ...defaults, ...(raw || {}) };
  const mode: NetworkModePreset = VALID_MODES.includes(merged.mode as NetworkModePreset)
    ? (merged.mode as NetworkModePreset)
    : defaults.mode;

  const lowDataMode = Boolean(merged.lowDataMode ?? (mode === 'low_data'));
  const stableConnectionMode = Boolean(merged.stableConnectionMode ?? (mode === 'stable'));
  const highPerformanceMode = Boolean(merged.highPerformanceMode ?? (mode === 'high_performance'));
  const autoOptimize = Boolean(
    merged.autoOptimize ?? (!lowDataMode && !stableConnectionMode && !highPerformanceMode)
  );

  let resolvedMode: NetworkModePreset = mode;
  if (lowDataMode) resolvedMode = 'low_data';
  else if (highPerformanceMode) resolvedMode = 'high_performance';
  else if (stableConnectionMode) resolvedMode = 'stable';
  else if (autoOptimize) resolvedMode = 'auto';

  return {
    mode: resolvedMode,
    autoOptimize: resolvedMode === 'auto' ? true : autoOptimize,
    lowDataMode: resolvedMode === 'low_data',
    stableConnectionMode: resolvedMode === 'stable',
    highPerformanceMode: resolvedMode === 'high_performance',
    autoReconnect: merged.autoReconnect !== false,
    showQualityIndicator: merged.showQualityIndicator !== false,
    showMonitoringOverlay: Boolean(merged.showMonitoringOverlay),
  };
}

export function applyNetworkPreset(
  current: NetworkSettings | undefined,
  preset: NetworkModePreset
): NetworkSettings {
  const base = sanitizeNetworkSettings(current, DEFAULT_NETWORK_SETTINGS);
  if (preset === 'low_data') {
    return {
      ...base,
      mode: 'low_data',
      autoOptimize: false,
      lowDataMode: true,
      stableConnectionMode: false,
      highPerformanceMode: false,
    };
  }
  if (preset === 'stable') {
    return {
      ...base,
      mode: 'stable',
      autoOptimize: false,
      lowDataMode: false,
      stableConnectionMode: true,
      highPerformanceMode: false,
    };
  }
  if (preset === 'high_performance') {
    return {
      ...base,
      mode: 'high_performance',
      autoOptimize: false,
      lowDataMode: false,
      stableConnectionMode: false,
      highPerformanceMode: true,
    };
  }
  return {
    ...base,
    mode: 'auto',
    autoOptimize: true,
    lowDataMode: false,
    stableConnectionMode: false,
    highPerformanceMode: false,
  };
}

export interface SmartNetworkProfile {
  activeMode: NetworkModePreset;
  clientSendRateHz: number;
  serverSnapshotHz: number;
  interestRadiusMeters: number;
  interpolationDelayMs: number;
  pingIntervalMs: number;
  keepaliveMs: number;
  lowDataActive: boolean;
}

export interface SmartNetworkResolveInput {
  settings?: Partial<NetworkSettings> | null;
  connectionType?: DetectedConnectionKind;
  effectiveType?: EffectiveConnectionTier;
  saveData?: boolean;
  pingMs?: number;
  jitterMs?: number;
  packetLossPct?: number;
  isLowEndDevice?: boolean;
}

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function resolveSmartNetworkProfile(
  input: SmartNetworkResolveInput
): SmartNetworkProfile {
  const settings = sanitizeNetworkSettings(input.settings, DEFAULT_NETWORK_SETTINGS);
  const conn = input.connectionType ?? 'unknown';
  const eff = input.effectiveType ?? 'unknown';
  const saveData = Boolean(input.saveData);
  const pingMs = Math.max(0, Number(input.pingMs) || 0);
  const jitterMs = Math.max(0, Number(input.jitterMs) || 0);
  const packetLossPct = Math.max(0, Number(input.packetLossPct) || 0);
  const isLowEnd = Boolean(input.isLowEndDevice);

  let activeMode: NetworkModePreset = settings.mode;
  if (settings.lowDataMode) activeMode = 'low_data';
  else if (settings.highPerformanceMode) activeMode = 'high_performance';
  else if (settings.stableConnectionMode) activeMode = 'stable';
  else activeMode = 'auto';

  const weakCellular =
    conn === 'cellular' && (eff === '2g' || eff === 'slow-2g' || eff === '3g');
  const poorLink = packetLossPct >= 2.0 || jitterMs >= 30 || pingMs >= 145;

  if (activeMode === 'low_data') {
    return {
      activeMode: 'low_data',
      clientSendRateHz: 10,
      serverSnapshotHz: 10,
      interestRadiusMeters: 165,
      interpolationDelayMs: clampNum(Math.round(125 + jitterMs * 1.1), 115, 175),
      pingIntervalMs: 4200,
      keepaliveMs: 650,
      lowDataActive: true,
    };
  }

  if (activeMode === 'high_performance') {
    return {
      activeMode: 'high_performance',
      clientSendRateHz: isLowEnd ? 18 : 22,
      serverSnapshotHz: isLowEnd ? 16 : 20,
      interestRadiusMeters: isLowEnd ? 240 : 320,
      interpolationDelayMs: clampNum(Math.round(55 + jitterMs * 1.15), 55, 115),
      pingIntervalMs: 2000,
      keepaliveMs: 360,
      lowDataActive: false,
    };
  }

  if (activeMode === 'stable') {
    return {
      activeMode: 'stable',
      clientSendRateHz: 15,
      serverSnapshotHz: 15,
      interestRadiusMeters: 230,
      interpolationDelayMs: clampNum(Math.round(98 + jitterMs * 1.35), 95, 170),
      pingIntervalMs: 2400,
      keepaliveMs: 440,
      lowDataActive: conn === 'cellular',
    };
  }

  // Smart Auto Mode
  if (saveData || weakCellular || conn === 'offline') {
    return {
      activeMode: 'auto',
      clientSendRateHz: 10,
      serverSnapshotHz: 10,
      interestRadiusMeters: 175,
      interpolationDelayMs: clampNum(Math.round(120 + jitterMs * 1.25), 115, 175),
      pingIntervalMs: 4000,
      keepaliveMs: 620,
      lowDataActive: true,
    };
  }

  if (poorLink) {
    return {
      activeMode: 'auto',
      clientSendRateHz: 14,
      serverSnapshotHz: 14,
      interestRadiusMeters: isLowEnd ? 195 : 220,
      interpolationDelayMs: clampNum(Math.round(96 + jitterMs * 1.4), 96, 170),
      pingIntervalMs: 2500,
      keepaliveMs: 460,
      lowDataActive: conn === 'cellular',
    };
  }

  if (conn === 'cellular') {
    return {
      activeMode: 'auto',
      clientSendRateHz: isLowEnd ? 12 : 14,
      serverSnapshotHz: isLowEnd ? 12 : 14,
      interestRadiusMeters: isLowEnd ? 190 : 220,
      interpolationDelayMs: clampNum(Math.round(86 + jitterMs * 1.2), 82, 145),
      pingIntervalMs: 3200,
      keepaliveMs: 500,
      lowDataActive: true,
    };
  }

  if (isLowEnd) {
    return {
      activeMode: 'auto',
      clientSendRateHz: 14,
      serverSnapshotHz: 14,
      interestRadiusMeters: 200,
      interpolationDelayMs: clampNum(Math.round(85 + jitterMs * 1.2), 80, 140),
      pingIntervalMs: 3000,
      keepaliveMs: 500,
      lowDataActive: false,
    };
  }

  return {
    activeMode: 'auto',
    clientSendRateHz: 20,
    serverSnapshotHz: 20,
    interestRadiusMeters: 280,
    interpolationDelayMs: clampNum(Math.round(68 + jitterMs * 1.2), 68, 130),
    pingIntervalMs: 2500,
    keepaliveMs: 420,
    lowDataActive: false,
  };
}

export function computeNetworkStabilityAndGrade(metrics: {
  pingMs: number;
  jitterMs: number;
  packetLossPct: number;
  serverResponseMs: number;
  status: ConnectionStatus;
}): { stabilityPct: number; qualityGrade: NetworkQualityGrade } {
  const { pingMs, jitterMs, packetLossPct, serverResponseMs, status } = metrics;

  if (status === 'CONNECTION_LOST' || status === 'SERVER_UNAVAILABLE') {
    return { stabilityPct: 0, qualityGrade: 'poor' };
  }
  if (status === 'RECONNECTING') {
    return { stabilityPct: 22, qualityGrade: 'poor' };
  }

  const lossPenalty = Math.max(0, packetLossPct) * 9.5;
  const jitterPenalty = Math.max(0, jitterMs - 8) * 0.78;
  const pingPenalty = Math.max(0, pingMs - 65) * 0.22;
  const serverPenalty = Math.max(0, serverResponseMs - 20) * 0.45;
  const stabilityPct = Math.round(
    clampNum(100 - lossPenalty - jitterPenalty - pingPenalty - serverPenalty, 5, 100)
  );

  if (
    pingMs > 0 &&
    pingMs <= 95 &&
    packetLossPct < 1.5 &&
    jitterMs <= 25 &&
    stabilityPct >= 75
  ) {
    return { stabilityPct, qualityGrade: 'good' };
  }

  if (pingMs <= 190 && packetLossPct < 5 && stabilityPct >= 45) {
    return { stabilityPct, qualityGrade: 'moderate' };
  }

  return { stabilityPct, qualityGrade: 'poor' };
}

export function computeReconnectDelayMs(
  attempt: number,
  baseMs = 900,
  maxMs = 15000,
  jitterRatio = 0.2,
  randomFn: () => number = Math.random
): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(1.75, Math.max(0, attempt - 1)));
  const spread = exp * clampNum(jitterRatio, 0, 0.5);
  const offset = (randomFn() * 2 - 1) * spread;
  return Math.max(300, Math.round(exp + offset));
}

export interface CompactPlayerInputState {
  seq?: number;
  x: number;
  y: number;
  z: number;
  vx?: number;
  vz?: number;
  yaw: number;
  pitch?: number;
  stance: 'stand' | 'crouch' | 'prone' | 'downed' | 'eliminated' | 'driving';
  weaponId: string;
  dropPhase: 'aircraft' | 'skydiving' | 'parachute' | 'grounded';
  shooting: boolean;
}

export function shouldEmitPlayerInput(
  prev: CompactPlayerInputState | null,
  next: CompactPlayerInputState,
  elapsedSinceLastSendMs: number,
  keepaliveMs = 450
): boolean {
  if (!prev) return true;
  if (elapsedSinceLastSendMs >= keepaliveMs) return true;

  if (
    prev.shooting !== next.shooting ||
    prev.stance !== next.stance ||
    prev.weaponId !== next.weaponId ||
    prev.dropPhase !== next.dropPhase
  ) {
    return true;
  }

  if (
    Math.abs(prev.x - next.x) >= 0.025 ||
    Math.abs(prev.y - next.y) >= 0.025 ||
    Math.abs(prev.z - next.z) >= 0.025
  ) {
    return true;
  }

  if (
    Math.abs((prev.vx ?? 0) - (next.vx ?? 0)) >= 0.08 ||
    Math.abs((prev.vz ?? 0) - (next.vz ?? 0)) >= 0.08
  ) {
    return true;
  }

  if (
    Math.abs(prev.yaw - next.yaw) >= 0.018 ||
    Math.abs((prev.pitch ?? 0) - (next.pitch ?? 0)) >= 0.02
  ) {
    return true;
  }

  return false;
}

export function encodeCompactInputDelta(
  prev: CompactPlayerInputState | null,
  next: CompactPlayerInputState,
  seq: number
): Record<string, unknown> {
  const rx = Number(next.x.toFixed(2));
  const ry = Number(next.y.toFixed(2));
  const rz = Number(next.z.toFixed(2));
  const rvx = Number((next.vx ?? 0).toFixed(2));
  const rvz = Number((next.vz ?? 0).toFixed(2));
  const ryaw = Number(next.yaw.toFixed(3));
  const rpitch = Number((next.pitch ?? 0).toFixed(3));

  if (!prev) {
    return {
      seq,
      x: rx,
      y: ry,
      z: rz,
      vx: rvx,
      vz: rvz,
      yaw: ryaw,
      pitch: rpitch,
      stance: next.stance,
      weaponId: next.weaponId,
      dropPhase: next.dropPhase,
      shooting: next.shooting,
    };
  }

  const out: Record<string, unknown> = { seq };
  if (Math.abs(Number(prev.x.toFixed(2)) - rx) >= 0.01) out.x = rx;
  if (Math.abs(Number(prev.y.toFixed(2)) - ry) >= 0.01) out.y = ry;
  if (Math.abs(Number(prev.z.toFixed(2)) - rz) >= 0.01) out.z = rz;
  if (Math.abs(Number((prev.vx ?? 0).toFixed(2)) - rvx) >= 0.02) out.vx = rvx;
  if (Math.abs(Number((prev.vz ?? 0).toFixed(2)) - rvz) >= 0.02) out.vz = rvz;
  if (Math.abs(Number(prev.yaw.toFixed(3)) - ryaw) >= 0.005) out.yaw = ryaw;
  if (Math.abs(Number((prev.pitch ?? 0).toFixed(3)) - rpitch) >= 0.005) out.pitch = rpitch;
  if (prev.stance !== next.stance) out.stance = next.stance;
  if (prev.weaponId !== next.weaponId) out.weaponId = next.weaponId;
  if (prev.dropPhase !== next.dropPhase) out.dropPhase = next.dropPhase;
  if (prev.shooting !== next.shooting) out.shooting = next.shooting;

  return out;
}

export interface CombatantDeltaTracker {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  yaw: number;
  pitch: number;
  hp: number;
  armor: number;
  helmet: number;
  stance: string;
  dropPhase?: string;
  weaponId: string;
  scopeId?: string;
  kills: number;
  damageDealt: number;
  alive: boolean;
  connected: boolean;
  shooting: boolean;
  lastProcessedSeq?: number;
  pingMs?: number;
  culled?: boolean;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function buildMatchDeltaForViewer(params: {
  matchId: string;
  seq: number;
  serverTime: number;
  matchElapsedSec: number;
  aliveCount: number;
  totalCount: number;
  viewerUid: string;
  viewerTeamId: string;
  viewerX: number;
  viewerZ: number;
  interestRadiusMeters: number;
  lowDataMode: boolean;
  combatants: CombatantSnapshot[];
  lastSentCombatants: Map<string, CombatantDeltaTracker>;
  safeZone?: SafeZoneState;
  lastSentSafeZone?: Partial<SafeZoneState> | null;
  tickIndex: number;
}): {
  delta: MatchDeltaPayload;
  hasMeaningfulChange: boolean;
  nextSafeZoneState: Partial<SafeZoneState> | null;
} {
  const {
    matchId,
    seq,
    serverTime,
    matchElapsedSec,
    aliveCount,
    totalCount,
    viewerUid,
    viewerTeamId,
    viewerX,
    viewerZ,
    interestRadiusMeters,
    lowDataMode,
    combatants,
    lastSentCombatants,
    safeZone,
    lastSentSafeZone,
    tickIndex,
  } = params;

  const updatedCombatants: CombatantDeltaPatch[] = [];
  const removedUids: string[] = [];
  const nearRadiusSq = Math.pow(interestRadiusMeters * 0.55, 2);
  const fullRadiusSq = Math.pow(interestRadiusMeters, 2);
  const activeUids = new Set<string>();

  for (const c of combatants) {
    const uid = c.uid || c.id;
    activeUids.add(uid);

    const isSelfOrTeammate = uid === viewerUid || (Boolean(viewerTeamId) && c.teamId === viewerTeamId);
    const dx = c.x - viewerX;
    const dz = c.z - viewerZ;
    const distSq = dx * dx + dz * dz;

    const prev = lastSentCombatants.get(uid);
    const vitalChanged =
      !prev ||
      prev.culled ||
      prev.alive !== (c.alive ?? c.hp > 0) ||
      prev.shooting !== Boolean(c.shooting) ||
      Math.abs(prev.hp - c.hp) >= (lowDataMode ? 4 : 1) ||
      prev.stance !== c.stance ||
      prev.weaponId !== c.weaponId ||
      prev.kills !== c.kills;

    if (!isSelfOrTeammate) {
      if (distSq > fullRadiusSq) {
        if (lowDataMode) {
          // Low data mode culls far non-teammate entities to slash cellular bandwidth
          if (prev && !prev.culled) {
            removedUids.push(uid);
            prev.culled = true;
          }
          continue;
        }
        // Outside interest zone on regular connection: slow keepalive every 8 ticks unless firing/dying
        if (!vitalChanged && tickIndex % 8 !== 0) {
          continue;
        }
      } else if (distSq > nearRadiusSq) {
        // Mid-range zone: half cadence unless vital combat event occurs
        if (!vitalChanged && tickIndex % 2 !== 0) {
          continue;
        }
      }
    }

    const rx = round2(c.x);
    const ry = round2(c.y);
    const rz = round2(c.z);
    const rvx = round2(c.vx ?? 0);
    const rvz = round2(c.vz ?? 0);
    const ryaw = round3(c.yaw);
    const rpitch = round3(c.pitch ?? 0);
    const rhp = Math.round(c.hp);
    const rarmor = Math.round(c.armor);
    const rhelmet = Math.round(c.helmet);
    const rAlive = c.alive ?? c.hp > 0;
    const rConnected = c.connected ?? true;
    const rShooting = Boolean(c.shooting);
    const rDmg = Math.round(c.damageDealt ?? 0);

    if (!prev || prev.culled) {
      // First time visible to this viewer (or re-entered interest radius): send compact dynamic state
      // (Static fields like equipped/nickname/characterId stay intact on client from match:assigned / initial snapshot)
      const patch: CombatantDeltaPatch = {
        uid,
        id: c.id,
        isLocal: uid === viewerUid,
        isBot: c.isBot,
        teamId: c.teamId,
        x: rx,
        y: ry,
        z: rz,
        vx: rvx,
        vz: rvz,
        yaw: ryaw,
        pitch: rpitch,
        hp: rhp,
        maxHp: c.maxHp,
        armor: rarmor,
        helmet: rhelmet,
        stance: c.stance,
        dropPhase: c.dropPhase,
        weaponId: c.weaponId,
        scopeId: c.scopeId,
        kills: c.kills,
        damageDealt: rDmg,
        alive: rAlive,
        connected: rConnected,
        shooting: rShooting,
        serverTime,
      };
      if (isSelfOrTeammate && c.lastProcessedSeq !== undefined) {
        patch.lastProcessedSeq = c.lastProcessedSeq;
      }
      if (c.pingMs !== undefined) {
        patch.pingMs = c.pingMs;
      }
      updatedCombatants.push(patch);
      lastSentCombatants.set(uid, {
        x: rx,
        y: ry,
        z: rz,
        vx: rvx,
        vz: rvz,
        yaw: ryaw,
        pitch: rpitch,
        hp: rhp,
        armor: rarmor,
        helmet: rhelmet,
        stance: c.stance,
        dropPhase: c.dropPhase,
        weaponId: c.weaponId,
        scopeId: c.scopeId,
        kills: c.kills,
        damageDealt: rDmg,
        alive: rAlive,
        connected: rConnected,
        shooting: rShooting,
        lastProcessedSeq: c.lastProcessedSeq,
        pingMs: c.pingMs,
        culled: false,
      });
      continue;
    }

    const patch: CombatantDeltaPatch = { uid };
    let changed = false;

    const posThresh = lowDataMode ? 0.08 : 0.03;
    const angleThresh = lowDataMode ? 0.04 : 0.02;

    if (Math.abs(prev.x - rx) >= posThresh) {
      patch.x = rx;
      prev.x = rx;
      changed = true;
    }
    if (Math.abs(prev.y - ry) >= posThresh) {
      patch.y = ry;
      prev.y = ry;
      changed = true;
    }
    if (Math.abs(prev.z - rz) >= posThresh) {
      patch.z = rz;
      prev.z = rz;
      changed = true;
    }
    if (Math.abs(prev.vx - rvx) >= 0.08) {
      patch.vx = rvx;
      prev.vx = rvx;
      changed = true;
    }
    if (Math.abs(prev.vz - rvz) >= 0.08) {
      patch.vz = rvz;
      prev.vz = rvz;
      changed = true;
    }
    if (Math.abs(prev.yaw - ryaw) >= angleThresh) {
      patch.yaw = ryaw;
      prev.yaw = ryaw;
      changed = true;
    }
    if (Math.abs(prev.pitch - rpitch) >= angleThresh) {
      patch.pitch = rpitch;
      prev.pitch = rpitch;
      changed = true;
    }
    if (prev.hp !== rhp) {
      patch.hp = rhp;
      prev.hp = rhp;
      changed = true;
    }
    if (prev.armor !== rarmor) {
      patch.armor = rarmor;
      prev.armor = rarmor;
      changed = true;
    }
    if (prev.helmet !== rhelmet) {
      patch.helmet = rhelmet;
      prev.helmet = rhelmet;
      changed = true;
    }
    if (prev.stance !== c.stance) {
      patch.stance = c.stance;
      prev.stance = c.stance;
      changed = true;
    }
    if (prev.dropPhase !== c.dropPhase) {
      patch.dropPhase = c.dropPhase;
      prev.dropPhase = c.dropPhase;
      changed = true;
    }
    if (prev.weaponId !== c.weaponId) {
      patch.weaponId = c.weaponId;
      prev.weaponId = c.weaponId;
      changed = true;
    }
    if (prev.scopeId !== c.scopeId) {
      patch.scopeId = c.scopeId;
      prev.scopeId = c.scopeId;
      changed = true;
    }
    if (prev.kills !== c.kills) {
      patch.kills = c.kills;
      prev.kills = c.kills;
      changed = true;
    }
    if (prev.damageDealt !== rDmg && isSelfOrTeammate) {
      patch.damageDealt = rDmg;
      prev.damageDealt = rDmg;
      changed = true;
    }
    if (prev.alive !== rAlive) {
      patch.alive = rAlive;
      prev.alive = rAlive;
      changed = true;
    }
    if (prev.connected !== rConnected) {
      patch.connected = rConnected;
      prev.connected = rConnected;
      changed = true;
    }
    if (prev.shooting !== rShooting) {
      patch.shooting = rShooting;
      prev.shooting = rShooting;
      changed = true;
    }
    if (
      uid === viewerUid &&
      c.lastProcessedSeq !== undefined &&
      prev.lastProcessedSeq !== c.lastProcessedSeq
    ) {
      patch.lastProcessedSeq = c.lastProcessedSeq;
      prev.lastProcessedSeq = c.lastProcessedSeq;
      changed = true;
    }
    if (
      c.pingMs !== undefined &&
      Math.abs((prev.pingMs ?? 0) - c.pingMs) >= 12 &&
      isSelfOrTeammate
    ) {
      patch.pingMs = c.pingMs;
      prev.pingMs = c.pingMs;
      changed = true;
    }

    if (changed) {
      patch.serverTime = serverTime;
      updatedCombatants.push(patch);
    }
  }

  for (const prevUid of Array.from(lastSentCombatants.keys())) {
    if (!activeUids.has(prevUid)) {
      lastSentCombatants.delete(prevUid);
      removedUids.push(prevUid);
    }
  }

  let safeZoneDelta: Partial<SafeZoneState> | undefined;
  let nextSafeZoneState: Partial<SafeZoneState> | null = lastSentSafeZone ?? null;
  if (safeZone) {
    const roundedZone: SafeZoneState = {
      phase: safeZone.phase,
      centerX: round2(safeZone.centerX),
      centerZ: round2(safeZone.centerZ),
      currentRadius: round2(safeZone.currentRadius),
      targetRadius: round2(safeZone.targetRadius),
      nextCenterX: round2(safeZone.nextCenterX),
      nextCenterZ: round2(safeZone.nextCenterZ),
      phaseTimeRemaining: Math.round(safeZone.phaseTimeRemaining),
      isShrinking: safeZone.isShrinking,
      damagePerSecond: safeZone.damagePerSecond,
    };

    if (!lastSentSafeZone) {
      safeZoneDelta = roundedZone;
      nextSafeZoneState = roundedZone;
    } else {
      const szDiff: Partial<SafeZoneState> = {};
      let szChanged = false;
      (Object.keys(roundedZone) as Array<keyof SafeZoneState>).forEach((k) => {
        if (lastSentSafeZone[k] !== roundedZone[k]) {
          (szDiff as Record<string, unknown>)[k] = roundedZone[k];
          szChanged = true;
        }
      });
      if (szChanged) {
        safeZoneDelta = szDiff;
        nextSafeZoneState = roundedZone;
      }
    }
  }

  const delta: MatchDeltaPayload = {
    matchId,
    seq,
    serverTime,
    matchElapsedSec,
    aliveCount,
    totalCount,
    updatedCombatants,
  };
  if (safeZoneDelta) delta.safeZone = safeZoneDelta;
  if (removedUids.length > 0) delta.removedUids = removedUids;

  // Estimate uncompressed full-snapshot baseline vs delta size for real savings telemetry
  const rawEstimatedBytes = Math.max(256, combatants.length * 460 + 240);
  const deltaBytes = Math.max(64, JSON.stringify(delta).length);
  delta.rawEstimatedBytes = rawEstimatedBytes;
  delta.deltaBytes = deltaBytes;

  const hasMeaningfulChange =
    updatedCombatants.length > 0 || removedUids.length > 0 || Boolean(safeZoneDelta);

  return { delta, hasMeaningfulChange, nextSafeZoneState };
}

export function applyMatchDeltaToCombatants(
  existing: CombatantSnapshot[],
  delta: MatchDeltaPayload,
  localUid: string
): CombatantSnapshot[] {
  const byUid = new Map<string, CombatantSnapshot>();
  for (const c of existing) {
    byUid.set(c.uid || c.id, c);
  }

  if (delta.removedUids) {
    for (const uid of delta.removedUids) {
      if (uid !== localUid) {
        byUid.delete(uid);
      }
    }
  }

  for (const patch of delta.updatedCombatants) {
    const uid = patch.uid;
    const prev = byUid.get(uid);
    if (prev) {
      byUid.set(uid, {
        ...prev,
        ...patch,
        uid,
        isLocal: uid === localUid,
      });
    } else {
      byUid.set(uid, {
        id: patch.id || uid,
        uid,
        nickname: patch.nickname || `Player_${uid.slice(-4)}`,
        isLocal: uid === localUid,
        isBot: Boolean(patch.isBot),
        teamId: patch.teamId || uid,
        characterId: patch.characterId || 'char_kael',
        x: patch.x ?? 0,
        y: patch.y ?? 2,
        z: patch.z ?? 0,
        vx: patch.vx ?? 0,
        vz: patch.vz ?? 0,
        yaw: patch.yaw ?? 0,
        pitch: patch.pitch ?? 0,
        hp: patch.hp ?? 100,
        maxHp: patch.maxHp ?? 100,
        armor: patch.armor ?? 0,
        helmet: patch.helmet ?? 0,
        stance: patch.stance ?? 'stand',
        dropPhase: patch.dropPhase,
        weaponId: patch.weaponId ?? 'vx47',
        scopeId: patch.scopeId,
        kills: patch.kills ?? 0,
        damageDealt: patch.damageDealt ?? 0,
        alive: patch.alive ?? true,
        connected: patch.connected ?? true,
        lastProcessedSeq: patch.lastProcessedSeq,
        serverTime: patch.serverTime ?? delta.serverTime,
        pingMs: patch.pingMs,
        shooting: Boolean(patch.shooting),
      });
    }
  }

  return Array.from(byUid.values());
}

export function formatSpeedKbps(kbps: number): string {
  const v = Math.max(0, Number(kbps) || 0);
  if (v >= 1024) {
    return `${(v / 1024).toFixed(2)} MB/s`;
  }
  return `${v.toFixed(1)} KB/s`;
}
