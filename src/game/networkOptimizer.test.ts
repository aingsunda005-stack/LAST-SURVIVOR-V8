import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from './catalog.ts';
import {
  DEFAULT_NETWORK_SETTINGS,
  applyMatchDeltaToCombatants,
  applyNetworkPreset,
  buildMatchDeltaForViewer,
  computeNetworkStabilityAndGrade,
  computeReconnectDelayMs,
  encodeCompactInputDelta,
  formatSpeedKbps,
  resolveSmartNetworkProfile,
  sanitizeNetworkSettings,
  shouldEmitPlayerInput,
  type CombatantDeltaTracker,
} from './networkOptimizer.ts';
import type { CombatantSnapshot, SafeZoneState } from './types.ts';

test('DEFAULT_SETTINGS includes sanitized network defaults and obeys Firestore 30-key rule', () => {
  const keys = Object.keys(DEFAULT_SETTINGS);
  assert.ok(keys.length <= 30, `Expected <= 30 settings keys, got ${keys.length}`);
  assert.ok(DEFAULT_SETTINGS.network);
  assert.equal(DEFAULT_SETTINGS.network.mode, 'auto');
  assert.equal(DEFAULT_SETTINGS.network.autoReconnect, true);

  const lowData = applyNetworkPreset(DEFAULT_NETWORK_SETTINGS, 'low_data');
  assert.equal(lowData.mode, 'low_data');
  assert.equal(lowData.lowDataMode, true);
  assert.equal(lowData.autoOptimize, false);

  const sanitized = sanitizeNetworkSettings({ mode: 'invalid' as unknown as 'auto', autoReconnect: false });
  assert.equal(sanitized.mode, 'auto');
  assert.equal(sanitized.autoReconnect, false);
});

test('resolveSmartNetworkProfile adapts cadence & interest radius across WiFi, Cellular 3G, SaveData, Low-End, and Presets', () => {
  const wifiFast = resolveSmartNetworkProfile({
    settings: DEFAULT_NETWORK_SETTINGS,
    connectionType: 'wifi',
    effectiveType: '4g',
    pingMs: 28,
    jitterMs: 4,
    packetLossPct: 0,
    isLowEndDevice: false,
  });
  assert.equal(wifiFast.clientSendRateHz, 20);
  assert.equal(wifiFast.lowDataActive, false);
  assert.equal(wifiFast.interestRadiusMeters, 280);

  const cell3g = resolveSmartNetworkProfile({
    settings: DEFAULT_NETWORK_SETTINGS,
    connectionType: 'cellular',
    effectiveType: '3g',
    pingMs: 85,
    jitterMs: 12,
    packetLossPct: 0.5,
    isLowEndDevice: false,
  });
  assert.equal(cell3g.lowDataActive, true);
  assert.equal(cell3g.clientSendRateHz, 10);
  assert.ok(cell3g.interestRadiusMeters < wifiFast.interestRadiusMeters);

  const lowEnd = resolveSmartNetworkProfile({
    settings: DEFAULT_NETWORK_SETTINGS,
    connectionType: 'wifi',
    effectiveType: '4g',
    pingMs: 32,
    isLowEndDevice: true,
  });
  assert.equal(lowEnd.clientSendRateHz, 14);
  assert.equal(lowEnd.interestRadiusMeters, 200);

  const highPerf = resolveSmartNetworkProfile({
    settings: applyNetworkPreset(DEFAULT_NETWORK_SETTINGS, 'high_performance'),
    connectionType: 'wifi',
    effectiveType: '4g',
    jitterMs: 2,
    isLowEndDevice: false,
  });
  assert.equal(highPerf.clientSendRateHz, 22);
  assert.equal(highPerf.interestRadiusMeters, 320);

  const stable = resolveSmartNetworkProfile({
    settings: applyNetworkPreset(DEFAULT_NETWORK_SETTINGS, 'stable'),
    connectionType: 'cellular',
    jitterMs: 25,
  });
  assert.ok(stable.interpolationDelayMs >= 120);
  assert.equal(stable.lowDataActive, true);
});

test('computeNetworkStabilityAndGrade classifies Green / Yellow / Red accurately and handles offline states', () => {
  const good = computeNetworkStabilityAndGrade({
    pingMs: 32,
    jitterMs: 4,
    packetLossPct: 0,
    serverResponseMs: 3.5,
    status: 'CONNECTED',
  });
  assert.equal(good.qualityGrade, 'good');
  assert.ok(good.stabilityPct >= 90);

  const moderate = computeNetworkStabilityAndGrade({
    pingMs: 135,
    jitterMs: 18,
    packetLossPct: 1.5,
    serverResponseMs: 12,
    status: 'CONNECTED',
  });
  assert.equal(moderate.qualityGrade, 'moderate');

  const poor = computeNetworkStabilityAndGrade({
    pingMs: 260,
    jitterMs: 55,
    packetLossPct: 8,
    serverResponseMs: 25,
    status: 'CONNECTED',
  });
  assert.equal(poor.qualityGrade, 'poor');

  const offline = computeNetworkStabilityAndGrade({
    pingMs: 25,
    jitterMs: 2,
    packetLossPct: 0,
    serverResponseMs: 2,
    status: 'CONNECTION_LOST',
  });
  assert.equal(offline.qualityGrade, 'poor');
  assert.equal(offline.stabilityPct, 0);
});

test('computeReconnectDelayMs grows exponentially with bounded jitter', () => {
  const d1 = computeReconnectDelayMs(1, 900, 15000, 0);
  const d2 = computeReconnectDelayMs(2, 900, 15000, 0);
  const d3 = computeReconnectDelayMs(3, 900, 15000, 0);
  const d10 = computeReconnectDelayMs(10, 900, 15000, 0);
  assert.equal(d1, 900);
  assert.ok(d2 > d1);
  assert.ok(d3 > d2);
  assert.equal(d10, 15000);
});

test('shouldEmitPlayerInput suppresses redundant idle packets and encodeCompactInputDelta emits minimal diff', () => {
  const prev = {
    x: 10.1234,
    y: 2,
    z: -4.5678,
    vx: 0,
    vz: 0,
    yaw: 1.2,
    pitch: 0,
    stance: 'stand' as const,
    weaponId: 'vx47',
    dropPhase: 'grounded' as const,
    shooting: false,
  };

  // Identical state within keepalive window should be suppressed
  assert.equal(shouldEmitPlayerInput(prev, { ...prev }, 100, 450), false);
  // Keepalive window elapsed should emit
  assert.equal(shouldEmitPlayerInput(prev, { ...prev }, 500, 450), true);
  // Shooting state change triggers immediate emit
  assert.equal(shouldEmitPlayerInput(prev, { ...prev, shooting: true }, 40, 450), true);

  const diff = encodeCompactInputDelta(prev, { ...prev, x: 10.55, shooting: true }, 42);
  assert.equal(diff.seq, 42);
  assert.equal(diff.x, 10.55);
  assert.equal(diff.shooting, true);
  assert.equal('z' in diff, false);
  assert.equal('weaponId' in diff, false);
});

test('buildMatchDeltaForViewer performs interest culling in lowDataMode and applyMatchDeltaToCombatants preserves static fields', () => {
  const viewer: CombatantSnapshot = {
    id: 'u1',
    uid: 'u1',
    nickname: 'Garuda',
    isLocal: true,
    isBot: false,
    teamId: 'teamA',
    characterId: 'char_kael',
    x: 0,
    y: 2,
    z: 0,
    yaw: 0,
    hp: 100,
    maxHp: 100,
    armor: 50,
    helmet: 50,
    stance: 'stand',
    weaponId: 'vx47',
    kills: 0,
    shooting: false,
  };
  const farTeammate: CombatantSnapshot = {
    ...viewer,
    id: 'u2',
    uid: 'u2',
    nickname: 'Nusantara',
    isLocal: false,
    x: 240,
    z: 240,
  };
  const farEnemy: CombatantSnapshot = {
    ...viewer,
    id: 'e1',
    uid: 'e1',
    nickname: 'EnemyFar',
    isLocal: false,
    teamId: 'teamB',
    x: 250,
    z: 250,
  };
  const safeZone: SafeZoneState = {
    phase: 1,
    centerX: 0,
    centerZ: 0,
    currentRadius: 200,
    targetRadius: 150,
    nextCenterX: 5,
    nextCenterZ: 5,
    phaseTimeRemaining: 60,
    isShrinking: false,
    damagePerSecond: 2,
  };

  const trackers = new Map<string, CombatantDeltaTracker>();
  const first = buildMatchDeltaForViewer({
    matchId: 'm1',
    seq: 1,
    serverTime: 1000,
    matchElapsedSec: 1,
    aliveCount: 3,
    totalCount: 3,
    viewerUid: 'u1',
    viewerTeamId: 'teamA',
    viewerX: 0,
    viewerZ: 0,
    interestRadiusMeters: 165,
    lowDataMode: true,
    combatants: [viewer, farTeammate, farEnemy],
    lastSentCombatants: trackers,
    safeZone,
    lastSentSafeZone: null,
    tickIndex: 0,
  });

  // Teammates are never culled even outside interest radius; far enemy IS culled in lowDataMode
  const sentUids = first.delta.updatedCombatants.map((c) => c.uid);
  assert.ok(sentUids.includes('u1'));
  assert.ok(sentUids.includes('u2'));
  assert.equal(sentUids.includes('e1'), false);

  // Next tick with viewer HP change sends only changed fields
  viewer.hp = 82;
  const second = buildMatchDeltaForViewer({
    matchId: 'm1',
    seq: 2,
    serverTime: 1100,
    matchElapsedSec: 1,
    aliveCount: 3,
    totalCount: 3,
    viewerUid: 'u1',
    viewerTeamId: 'teamA',
    viewerX: 0,
    viewerZ: 0,
    interestRadiusMeters: 165,
    lowDataMode: true,
    combatants: [viewer, farTeammate, farEnemy],
    lastSentCombatants: trackers,
    safeZone,
    lastSentSafeZone: first.nextSafeZoneState,
    tickIndex: 1,
  });
  const viewerPatch = second.delta.updatedCombatants.find((p) => p.uid === 'u1');
  assert.ok(viewerPatch);
  assert.equal(viewerPatch.hp, 82);
  assert.equal(viewerPatch.nickname, undefined);

  const applied = applyMatchDeltaToCombatants([viewer, farTeammate], second.delta, 'u1');
  const updatedLocal = applied.find((c) => c.uid === 'u1');
  assert.equal(updatedLocal?.hp, 82);
  assert.equal(updatedLocal?.nickname, 'Garuda');
  assert.equal(updatedLocal?.characterId, 'char_kael');

  assert.equal(formatSpeedKbps(512.34), '512.3 KB/s');
  assert.equal(formatSpeedKbps(2048), '2.00 MB/s');
});
