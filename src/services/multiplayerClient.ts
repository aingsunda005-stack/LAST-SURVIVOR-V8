import type {
  AuthoritativeMatchResult,
  BotDifficulty,
  CombatantSnapshot,
  ConnectionStatus,
  DetectedConnectionKind,
  DropPhase,
  EffectiveConnectionTier,
  ExperienceLevel,
  FlightPath,
  GameMode,
  LeaderboardEntry,
  MatchDeltaPayload,
  MatchmakingStatusPayload,
  NetworkDiagnosticsReport,
  NetworkSettings,
  NetworkTelemetrySnapshot,
  PartyInviteEntry,
  PartyState,
  PlayerProfile,
  PreMatchLobbyState,
  SafeZoneState,
  ServerRegion,
  TeamSize,
} from '../game/types';
import {
  DEFAULT_NETWORK_SETTINGS,
  computeNetworkStabilityAndGrade,
  computeReconnectDelayMs,
  encodeCompactInputDelta,
  resolveSmartNetworkProfile,
  sanitizeNetworkSettings,
  type CompactPlayerInputState,
  type SmartNetworkProfile,
} from '../game/networkOptimizer';
import { auth } from './firebaseClient';

export interface OnlinePlayerPresence {
  uid: string;
  nickname: string;
  level: number;
  characterId: string;
  status: 'online' | 'in_lobby' | 'in_match';
  region?: ServerRegion;
  pingMs: number;
}

export interface PartyChatMessage {
  id: string;
  senderUid: string;
  senderNickname: string;
  text: string;
  ts: number;
}

export interface WorldChatMessage {
  id: string;
  senderUid: string;
  senderNickname: string;
  rankTier?: string;
  text: string;
  ts: number;
}

export interface MatchAssignedPayload {
  matchId: string;
  mode: GameMode;
  teamSize: TeamSize;
  region?: ServerRegion;
  queueKey: string;
  seed: number;
  flightPath: FlightPath;
  safeZone?: SafeZoneState;
  partyId: string;
  combatants: CombatantSnapshot[];
  takenLootIds?: string[];
  matchElapsedSec?: number;
}

export interface MatchSnapshotPayload {
  matchId: string;
  serverTime: number;
  matchElapsedSec: number;
  aliveCount: number;
  totalCount: number;
  safeZone: SafeZoneState;
  combatants: CombatantSnapshot[];
}

export interface CombatFiredEvent {
  shooterUid: string;
  weaponId: string;
  origin?: { x: number; y: number; z: number };
  dir?: { x: number; y: number; z: number };
  tracerEnd?: { x: number; y: number; z: number };
}

export interface CombatDamageEvent {
  targetUid: string;
  attackerUid: string;
  hpDamage: number;
  armorDamage: number;
  helmetDamage: number;
  isHeadshot: boolean;
  remainingHp: number;
  remainingArmor: number;
  remainingHelmet: number;
}

export interface CombatEliminatedEvent {
  victimUid: string;
  victimNickname: string;
  killerUid: string;
  killerNickname: string;
  weaponId: string;
  isHeadshot: boolean;
  placement: number;
  aliveCount: number;
}

export interface ValidatedMatchRewards {
  ok: boolean;
  validated: boolean;
  xpEarned: number;
  coinsEarned: number;
  rankDelta: number;
  seasonXpEarned: number;
}

export interface MultiplayerCallbacks {
  onConnectionChange?: (connected: boolean, pingMs: number) => void;
  onConnectionStatusChange?: (status: ConnectionStatus, pingMs: number) => void;
  onPartyState?: (party: PartyState) => void;
  onPresenceUpdate?: (players: OnlinePlayerPresence[]) => void;
  onPartyInvited?: (invite: PartyInviteEntry) => void;
  onPartyKicked?: (reason: string) => void;
  onPartyChat?: (msg: PartyChatMessage) => void;
  onWorldChatHistory?: (msgs: WorldChatMessage[]) => void;
  onWorldChat?: (msg: WorldChatMessage) => void;
  onMatchmakingStatus?: (status: MatchmakingStatusPayload) => void;
  onPreMatchState?: (room: PreMatchLobbyState) => void;
  onPreMatchCancelled?: (reason: string) => void;
  onMatchAssigned?: (payload: MatchAssignedPayload) => void;
  onMatchRejoin?: (payload: MatchAssignedPayload) => void;
  onMatchSnapshot?: (snapshot: MatchSnapshotPayload) => void;
  onMatchDelta?: (delta: MatchDeltaPayload) => void;
  onRemoteCombatant?: (state: CombatantSnapshot) => void;
  onCombatFired?: (ev: CombatFiredEvent) => void;
  onCombatDamage?: (ev: CombatDamageEvent) => void;
  onCombatEliminated?: (ev: CombatEliminatedEvent) => void;
  onMatchEnded?: (result: AuthoritativeMatchResult) => void;
  onLootTaken?: (lootId: string, byUid: string) => void;
  onError?: (msg: string) => void;
}

interface NavigatorConnectionLike {
  type?: string;
  effectiveType?: string;
  saveData?: boolean;
  addEventListener?: (event: string, listener: () => void) => void;
}

const RELIABLE_QUEUE_TYPES = new Set([
  'profile:sync',
  'party:ready',
  'party:mode',
  'match:leave',
  'match:resync',
  'combat:heal',
  'combat:armor',
  'network:tune',
]);

class MultiplayerClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private retryCountdownTimer: number | null = null;
  private pingTimer: number | null = null;
  private metricsTimer: number | null = null;

  private lastPingSent = 0;
  private lastPongAt = 0;
  private pingSeq = 0;
  private pendingPings = new Map<number, number>();
  private pingSamples: number[] = [];
  private pingOutcomeHistory: boolean[] = [];

  private currentPingMs = 0;
  private avgPingMs = 0;
  private jitterMs = 0;
  private serverResponseMs = 0;
  private packetLossPct = 0;

  private txBytesWindow = 0;
  private rxBytesWindow = 0;
  private lastByteSampleAt = typeof performance !== 'undefined' ? performance.now() : 0;
  private uploadKbps = 0;
  private downloadKbps = 0;

  private rawDeltaBytesAccum = 0;
  private compressedDeltaBytesAccum = 0;
  private deltaPacketsSavedPct = 0;

  private connectionStatus: ConnectionStatus = 'CONNECTING';
  private hasConnectedOnce = false;
  private reconnectAttempts = 0;
  private retryTargetAt: number | null = null;

  private profile: PlayerProfile | null = null;
  private callbacks: MultiplayerCallbacks = {};
  private disposed = false;
  private inputSeq = 0;
  private onlineListenersBound = false;

  private networkSettings: NetworkSettings = { ...DEFAULT_NETWORK_SETTINGS };
  private isLowEndDevice = false;
  private smartProfile: SmartNetworkProfile = resolveSmartNetworkProfile({
    settings: DEFAULT_NETWORK_SETTINGS,
  });

  private reliableQueue: { type: string; payload: Record<string, unknown>; queuedAt: number }[] = [];
  private lastDeltaMatchId: string | null = null;
  private lastDeltaSeq = 0;
  private lastResyncRequestAt = 0;

  private compressionActive = true;
  private lastDiagnostics: NetworkDiagnosticsReport | undefined;
  private telemetryListeners = new Set<(snap: NetworkTelemetrySnapshot) => void>();

  private readNavigatorConnection(): {
    connectionType: DetectedConnectionKind;
    effectiveType: EffectiveConnectionTier;
    saveData: boolean;
  } {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { connectionType: 'offline', effectiveType: 'unknown', saveData: false };
    }
    const navAny =
      typeof navigator !== 'undefined'
        ? (navigator as unknown as {
            connection?: NavigatorConnectionLike;
            mozConnection?: NavigatorConnectionLike;
            webkitConnection?: NavigatorConnectionLike;
          })
        : undefined;
    const conn = navAny?.connection || navAny?.mozConnection || navAny?.webkitConnection;
    const rawType = (conn?.type || '').toLowerCase();
    let connectionType: DetectedConnectionKind = 'unknown';
    if (rawType === 'wifi') connectionType = 'wifi';
    else if (rawType === 'cellular') connectionType = 'cellular';
    else if (rawType === 'ethernet') connectionType = 'ethernet';

    const rawEff = (conn?.effectiveType || '').toLowerCase();
    const effectiveType: EffectiveConnectionTier =
      rawEff === '4g' || rawEff === '3g' || rawEff === '2g' || rawEff === 'slow-2g'
        ? rawEff
        : 'unknown';

    return {
      connectionType,
      effectiveType,
      saveData: Boolean(conn?.saveData),
    };
  }

  private recomputeSmartProfile(pushTune = false) {
    const netEnv = this.readNavigatorConnection();
    const nextProfile = resolveSmartNetworkProfile({
      settings: this.networkSettings,
      connectionType: netEnv.connectionType,
      effectiveType: netEnv.effectiveType,
      saveData: netEnv.saveData,
      pingMs: this.avgPingMs || this.currentPingMs,
      jitterMs: this.jitterMs,
      packetLossPct: this.packetLossPct,
      isLowEndDevice: this.isLowEndDevice,
    });

    const intervalChanged = nextProfile.pingIntervalMs !== this.smartProfile.pingIntervalMs;
    const serverChanged =
      nextProfile.serverSnapshotHz !== this.smartProfile.serverSnapshotHz ||
      nextProfile.interestRadiusMeters !== this.smartProfile.interestRadiusMeters ||
      nextProfile.lowDataActive !== this.smartProfile.lowDataActive;

    this.smartProfile = nextProfile;

    if (intervalChanged && this.pingTimer !== null) {
      this.startHeartbeat();
    }
    if ((pushTune || serverChanged) && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send('network:tune', {
        snapshotHz: nextProfile.serverSnapshotHz,
        interestRadius: nextProfile.interestRadiusMeters,
        lowDataMode: nextProfile.lowDataActive,
      });
    }
  }

  private emitTelemetry() {
    if (this.telemetryListeners.size === 0) return;
    const snap = this.getTelemetry();
    for (const listener of this.telemetryListeners) {
      listener(snap);
    }
  }

  private setStatus(status: ConnectionStatus) {
    this.connectionStatus = status;
    const isConnected =
      status === 'CONNECTED' ||
      status === 'SEARCHING_FOR_PLAYERS' ||
      status === 'FINDING_MATCH' ||
      status === 'WAITING_FOR_PLAYERS' ||
      status === 'MATCH_FOUND';
    this.callbacks.onConnectionChange?.(isConnected, this.currentPingMs);
    this.callbacks.onConnectionStatusChange?.(status, this.currentPingMs);
    this.emitTelemetry();
  }

  private bindNetworkListeners() {
    if (this.onlineListenersBound || typeof window === 'undefined') return;
    this.onlineListenersBound = true;

    window.addEventListener('online', () => {
      if (!this.disposed) {
        this.reconnectAttempts = 0;
        this.recomputeSmartProfile(true);
        this.setStatus(this.hasConnectedOnce ? 'RECONNECTING' : 'CONNECTING');
        this.openSocket();
      }
    });

    window.addEventListener('offline', () => {
      this.setStatus('CONNECTION_LOST');
      this.stopHeartbeat();
      this.clearReconnectTimers();
      try {
        this.ws?.close();
      } catch {
        // ignore
      }
      this.emitTelemetry();
    });

    const navAny = navigator as unknown as {
      connection?: NavigatorConnectionLike;
      mozConnection?: NavigatorConnectionLike;
      webkitConnection?: NavigatorConnectionLike;
    };
    const conn = navAny?.connection || navAny?.mozConnection || navAny?.webkitConnection;
    conn?.addEventListener?.('change', () => {
      this.recomputeSmartProfile(true);
      this.emitTelemetry();
    });
  }

  private startMetricsSampler() {
    if (this.metricsTimer !== null || typeof window === 'undefined') return;
    this.lastByteSampleAt = performance.now();
    this.metricsTimer = window.setInterval(() => {
      const now = performance.now();
      const elapsedSec = Math.max(0.25, (now - this.lastByteSampleAt) / 1000);
      this.lastByteSampleAt = now;

      const rawDownKbps = this.rxBytesWindow / elapsedSec / 1024;
      const rawUpKbps = this.txBytesWindow / elapsedSec / 1024;
      this.rxBytesWindow = 0;
      this.txBytesWindow = 0;

      this.downloadKbps = Number((this.downloadKbps * 0.45 + rawDownKbps * 0.55).toFixed(1));
      this.uploadKbps = Number((this.uploadKbps * 0.45 + rawUpKbps * 0.55).toFixed(1));
      if (this.downloadKbps < 0.05) this.downloadKbps = 0;
      if (this.uploadKbps < 0.05) this.uploadKbps = 0;

      this.emitTelemetry();
    }, 1000);
  }

  private stopMetricsSampler() {
    if (this.metricsTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.metricsTimer);
      this.metricsTimer = null;
    }
  }

  private clearReconnectTimers() {
    if (this.reconnectTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.retryCountdownTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.retryCountdownTimer);
      this.retryCountdownTimer = null;
    }
    this.retryTargetAt = null;
  }

  private flushReliableQueue() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.reliableQueue.length === 0) {
      return;
    }
    const now = Date.now();
    const pending = [...this.reliableQueue];
    this.reliableQueue = [];
    for (const item of pending) {
      if (now - item.queuedAt <= 20_000) {
        this.send(item.type, item.payload);
      }
    }
  }

  private async sendAuthHello(profile: PlayerProfile) {
    this.recomputeSmartProfile(false);
    let idToken = '';
    try {
      if (auth.currentUser && auth.currentUser.uid === profile.uid) {
        idToken = await auth.currentUser.getIdToken();
      }
    } catch {
      idToken = '';
    }
    this.send('auth:hello', {
      uid: profile.uid,
      playerCode: profile.playerCode,
      nickname: profile.nickname,
      level: profile.level,
      characterId: profile.equipped.characterId,
      equipped: profile.equipped,
      rankPoints: profile.rankPoints,
      totalMatches: profile.totalMatches,
      totalWins: profile.totalWins,
      totalEliminations: profile.totalEliminations,
      seasonNumber: profile.seasonNumber,
      region: 'ID' as ServerRegion,
      experienceLevel: profile.experienceLevel || 'beginner',
      botDifficulty: profile.settings?.botDifficulty || 'Easy',
      pingMs: this.currentPingMs || 24,
      supportsDelta: true,
      networkProfile: {
        snapshotHz: this.smartProfile.serverSnapshotHz,
        interestRadius: this.smartProfile.interestRadiusMeters,
        lowDataMode: this.smartProfile.lowDataActive,
      },
      ...(idToken ? { idToken } : {}),
    });
  }

  public connect(profile: PlayerProfile, callbacks: MultiplayerCallbacks) {
    this.profile = profile;
    this.callbacks = callbacks;
    this.disposed = false;
    if (profile.settings?.network) {
      this.networkSettings = sanitizeNetworkSettings(profile.settings.network, DEFAULT_NETWORK_SETTINGS);
    }
    this.recomputeSmartProfile(false);
    this.bindNetworkListeners();
    this.startMetricsSampler();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('CONNECTION_LOST');
      return;
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      void this.sendAuthHello(profile);
      return;
    }
    this.setStatus(this.hasConnectedOnce ? 'RECONNECTING' : 'CONNECTING');
    this.openSocket();
  }

  public updateCallbacks(callbacks: MultiplayerCallbacks) {
    this.callbacks = { ...this.callbacks, ...callbacks };
  }

  public updateNetworkSettings(settings?: NetworkSettings | null, isLowEnd?: boolean) {
    if (settings) {
      this.networkSettings = sanitizeNetworkSettings(settings, DEFAULT_NETWORK_SETTINGS);
    }
    if (typeof isLowEnd === 'boolean') {
      this.isLowEndDevice = isLowEnd;
    }
    this.recomputeSmartProfile(true);
    this.emitTelemetry();
  }

  public retryConnect() {
    this.disposed = false;
    this.reconnectAttempts = 0;
    this.clearReconnectTimers();
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('SERVER_UNAVAILABLE');
      return;
    }
    this.setStatus(this.hasConnectedOnce ? 'RECONNECTING' : 'CONNECTING');
    this.openSocket();
  }

  public updateProfile(profile: PlayerProfile) {
    this.profile = profile;
    if (profile.settings?.network) {
      this.updateNetworkSettings(profile.settings.network);
    }
    this.send('profile:sync', {
      nickname: profile.nickname,
      level: profile.level,
      characterId: profile.equipped.characterId,
      equipped: profile.equipped,
      region: 'ID' as ServerRegion,
      experienceLevel: profile.experienceLevel || 'beginner',
      botDifficulty: profile.settings?.botDifficulty || 'Easy',
    });
  }

  private scheduleReconnect() {
    if (this.disposed || typeof window === 'undefined') return;
    if (!this.networkSettings.autoReconnect) {
      this.setStatus('CONNECTION_LOST');
      return;
    }
    this.clearReconnectTimers();
    this.reconnectAttempts += 1;
    const delayMs = computeReconnectDelayMs(this.reconnectAttempts, 900, 15000, 0.2);
    this.retryTargetAt = Date.now() + delayMs;
    this.retryCountdownTimer = window.setInterval(() => {
      this.emitTelemetry();
    }, 250);
    this.reconnectTimer = window.setTimeout(() => {
      this.clearReconnectTimers();
      this.openSocket();
    }, delayMs);
    this.emitTelemetry();
  }

  private openSocket() {
    if (this.disposed || typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus('CONNECTION_LOST');
      return;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.hasConnectedOnce = true;
        this.reconnectAttempts = 0;
        this.clearReconnectTimers();
        this.lastPongAt = Date.now();
        this.setStatus('CONNECTED');
        if (this.profile) {
          void this.sendAuthHello(this.profile);
        }
        this.startHeartbeat();
      };

      ws.onmessage = (event) => {
        const rawStr = typeof event.data === 'string' ? event.data : String(event.data || '');
        this.rxBytesWindow += rawStr.length;
        try {
          const msg = JSON.parse(rawStr);
          this.handleMessage(msg.type, msg.payload);
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        this.stopHeartbeat();
        this.pendingPings.clear();
        if (this.disposed) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          this.setStatus('CONNECTION_LOST');
        } else {
          this.setStatus(this.hasConnectedOnce ? 'RECONNECTING' : 'CONNECTION_LOST');
          this.scheduleReconnect();
        }
      };

      ws.onerror = () => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          this.setStatus('CONNECTION_LOST');
        } else {
          this.setStatus(this.hasConnectedOnce ? 'RECONNECTING' : 'CONNECTION_LOST');
        }
      };
    } catch {
      this.setStatus('CONNECTION_LOST');
      this.scheduleReconnect();
    }
  }

  private recordPingOutcome(success: boolean) {
    this.pingOutcomeHistory.push(success);
    if (this.pingOutcomeHistory.length > 20) {
      this.pingOutcomeHistory.shift();
    }
    const lost = this.pingOutcomeHistory.filter((ok) => !ok).length;
    this.packetLossPct = Number(
      ((lost / Math.max(1, this.pingOutcomeHistory.length)) * 100).toFixed(1)
    );
  }

  private startHeartbeat() {
    this.stopHeartbeat();
    this.lastPongAt = Date.now();
    const intervalMs = this.smartProfile.pingIntervalMs || 2500;

    const sendPingNow = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const nowPerf = performance.now();

      // Detect dropped/timed-out sequenced pings (> 4000ms) for genuine packet loss metering
      for (const [oldSeq, sentPerf] of Array.from(this.pendingPings.entries())) {
        if (nowPerf - sentPerf > 4000) {
          this.pendingPings.delete(oldSeq);
          this.recordPingOutcome(false);
        }
      }

      if (this.lastPongAt > 0 && Date.now() - this.lastPongAt > 12_000) {
        this.setStatus('RECONNECTING');
        try {
          this.ws?.close();
        } catch {
          // ignore
        }
        return;
      }

      this.pingSeq += 1;
      this.lastPingSent = nowPerf;
      this.pendingPings.set(this.pingSeq, nowPerf);
      this.send('ping', {
        seq: this.pingSeq,
        ts: Date.now(),
        lastRtt: this.currentPingMs || 24,
      });
    };

    sendPingNow();
    this.pingTimer = window.setInterval(sendPingNow, intervalMs);
  }

  private stopHeartbeat() {
    if (this.pingTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private handleMessage(type: string, payload: any) {
    switch (type) {
      case 'auth:welcome':
        this.lastPongAt = Date.now();
        this.reconnectAttempts = 0;
        this.clearReconnectTimers();
        if (typeof payload?.compressionEnabled === 'boolean') {
          this.compressionActive = payload.compressionEnabled;
        }
        this.setStatus('CONNECTED');
        this.flushReliableQueue();
        if (payload?.party) this.callbacks.onPartyState?.(payload.party);
        if (Array.isArray(payload?.worldChatHistory)) {
          this.callbacks.onWorldChatHistory?.(payload.worldChatHistory);
        }
        break;
      case 'pong': {
        this.lastPongAt = Date.now();
        const nowPerf = performance.now();
        const seq = typeof payload?.seq === 'number' ? payload.seq : 0;
        const sentAt = (seq > 0 ? this.pendingPings.get(seq) : undefined) ?? this.lastPingSent;
        if (seq > 0) this.pendingPings.delete(seq);

        if (sentAt > 0) {
          const measuredRtt = Math.max(1, Math.round(nowPerf - sentAt));
          this.currentPingMs = measuredRtt;
          this.pingSamples.push(measuredRtt);
          if (this.pingSamples.length > 12) {
            this.pingSamples.shift();
          }
          const sum = this.pingSamples.reduce((a, b) => a + b, 0);
          this.avgPingMs = Math.round(sum / this.pingSamples.length);
          if (this.pingSamples.length >= 2) {
            let jitterSum = 0;
            for (let i = 1; i < this.pingSamples.length; i++) {
              jitterSum += Math.abs(this.pingSamples[i] - this.pingSamples[i - 1]);
            }
            this.jitterMs = Math.round(jitterSum / (this.pingSamples.length - 1));
          }
          this.recordPingOutcome(true);
        }
        if (typeof payload?.serverProcMs === 'number' && Number.isFinite(payload.serverProcMs)) {
          this.serverResponseMs = Number(payload.serverProcMs.toFixed(2));
        }

        const prevMode = this.smartProfile.activeMode;
        const prevSnap = this.smartProfile.serverSnapshotHz;
        this.recomputeSmartProfile(false);
        if (this.smartProfile.serverSnapshotHz !== prevSnap && prevMode === 'auto') {
          this.send('network:tune', {
            snapshotHz: this.smartProfile.serverSnapshotHz,
            interestRadius: this.smartProfile.interestRadiusMeters,
            lowDataMode: this.smartProfile.lowDataActive,
          });
        }

        if (
          this.connectionStatus === 'CONNECTING' ||
          this.connectionStatus === 'RECONNECTING' ||
          this.connectionStatus === 'CONNECTION_LOST'
        ) {
          this.setStatus('CONNECTED');
        } else {
          this.callbacks.onConnectionChange?.(true, this.currentPingMs);
          this.callbacks.onConnectionStatusChange?.(this.connectionStatus, this.currentPingMs);
          this.emitTelemetry();
        }
        break;
      }
      case 'party:state':
        this.callbacks.onPartyState?.(payload);
        break;
      case 'presence:update':
        this.callbacks.onPresenceUpdate?.(payload || []);
        break;
      case 'party:invited':
        this.callbacks.onPartyInvited?.(payload);
        break;
      case 'party:kicked':
        this.callbacks.onPartyKicked?.(payload?.reason || 'Removed from party');
        break;
      case 'party:chat_msg':
        this.callbacks.onPartyChat?.(payload);
        break;
      case 'world:chat_msg':
        this.callbacks.onWorldChat?.(payload);
        break;
      case 'matchmaking:status':
        if (payload?.status === 'SEARCHING_FOR_PLAYERS') this.setStatus('SEARCHING_FOR_PLAYERS');
        else if (payload?.status === 'FINDING_MATCH') this.setStatus('FINDING_MATCH');
        else if (payload?.status === 'CONNECTING') this.setStatus('CONNECTING');
        else if (payload?.status === 'WAITING_FOR_PLAYERS') this.setStatus('WAITING_FOR_PLAYERS');
        else if (payload?.status === 'MATCH_FOUND') this.setStatus('MATCH_FOUND');
        else if (payload?.status === 'SERVER_UNAVAILABLE') this.setStatus('SERVER_UNAVAILABLE');
        else if (payload?.status === 'TIMEOUT') this.setStatus('CONNECTED');
        this.callbacks.onMatchmakingStatus?.(payload);
        break;
      case 'prematch:state':
        this.setStatus('MATCH_FOUND');
        this.callbacks.onPreMatchState?.(payload);
        break;
      case 'prematch:cancelled':
        this.setStatus('CONNECTED');
        this.callbacks.onPreMatchCancelled?.(payload?.reason || 'Pre-match room dibatalkan.');
        break;
      case 'match:assigned':
        this.lastDeltaMatchId = payload?.matchId || null;
        this.lastDeltaSeq = 0;
        this.rawDeltaBytesAccum = 0;
        this.compressedDeltaBytesAccum = 0;
        this.setStatus('CONNECTED');
        this.callbacks.onMatchAssigned?.(payload);
        break;
      case 'match:rejoin':
        this.lastDeltaMatchId = payload?.matchId || null;
        this.lastDeltaSeq = 0;
        this.setStatus('CONNECTED');
        this.callbacks.onMatchRejoin?.(payload);
        break;
      case 'match:snapshot':
        this.lastDeltaMatchId = payload?.matchId || this.lastDeltaMatchId;
        if (typeof payload?.resyncSeq === 'number') {
          this.lastDeltaSeq = payload.resyncSeq;
        }
        this.callbacks.onMatchSnapshot?.(payload);
        break;
      case 'match:delta': {
        const delta = payload as MatchDeltaPayload;
        if (delta && typeof delta.rawEstimatedBytes === 'number' && typeof delta.deltaBytes === 'number') {
          this.rawDeltaBytesAccum += delta.rawEstimatedBytes;
          this.compressedDeltaBytesAccum += delta.deltaBytes;
          if (this.rawDeltaBytesAccum > 0) {
            this.deltaPacketsSavedPct = Math.max(
              0,
              Math.min(
                98,
                Math.round(
                  ((this.rawDeltaBytesAccum - this.compressedDeltaBytesAccum) /
                    this.rawDeltaBytesAccum) *
                    100
                )
              )
            );
          }
        }
        if (
          this.lastDeltaMatchId === delta.matchId &&
          this.lastDeltaSeq > 0 &&
          delta.seq > this.lastDeltaSeq + 1
        ) {
          const nowMs = Date.now();
          if (nowMs - this.lastResyncRequestAt > 2500) {
            this.lastResyncRequestAt = nowMs;
            this.send('match:resync', { matchId: delta.matchId });
          }
        }
        this.lastDeltaMatchId = delta.matchId;
        this.lastDeltaSeq = delta.seq;
        this.callbacks.onMatchDelta?.(delta);
        break;
      }
      case 'match:remote_state':
        this.callbacks.onRemoteCombatant?.(payload);
        break;
      case 'combat:fired':
        this.callbacks.onCombatFired?.(payload);
        break;
      case 'combat:damage':
        this.callbacks.onCombatDamage?.(payload);
        break;
      case 'combat:eliminated':
        this.callbacks.onCombatEliminated?.(payload);
        break;
      case 'match:ended':
        this.setStatus('CONNECTED');
        this.callbacks.onMatchEnded?.(payload);
        break;
      case 'match:loot_taken':
        this.callbacks.onLootTaken?.(payload.lootId, payload.byUid);
        break;
      case 'error':
        this.callbacks.onError?.(payload?.message || 'Server error');
        break;
    }
  }

  public send(type: string, payload: Record<string, unknown> = {}) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const encoded = JSON.stringify({ type, payload });
      this.txBytesWindow += encoded.length;
      this.ws.send(encoded);
      return;
    }
    if (RELIABLE_QUEUE_TYPES.has(type) && !this.disposed) {
      if (this.reliableQueue.length >= 24) {
        this.reliableQueue.shift();
      }
      this.reliableQueue.push({ type, payload, queuedAt: Date.now() });
    }
  }

  public isConnected(): boolean {
    return (
      Boolean(this.ws && this.ws.readyState === WebSocket.OPEN) &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    );
  }

  public getConnectionStatus(): ConnectionStatus {
    return this.connectionStatus;
  }

  public getSmartNetworkProfile(): SmartNetworkProfile {
    return this.smartProfile;
  }

  public getTelemetry(): NetworkTelemetrySnapshot {
    const netEnv = this.readNavigatorConnection();
    const { stabilityPct, qualityGrade } = computeNetworkStabilityAndGrade({
      pingMs: this.currentPingMs,
      jitterMs: this.jitterMs,
      packetLossPct: this.packetLossPct,
      serverResponseMs: this.serverResponseMs,
      status: this.connectionStatus,
    });

    let serverDisruptionNotice: string | null = null;
    if (netEnv.connectionType === 'offline' || this.connectionStatus === 'CONNECTION_LOST') {
      serverDisruptionNotice =
        'Koneksi terputus atau perangkat sedang offline. Progres Anda tetap tersimpan lokal dan akan disinkronkan otomatis.';
    } else if (this.connectionStatus === 'SERVER_UNAVAILABLE') {
      serverDisruptionNotice =
        'Server pertandingan sedang tidak dapat dijangkau. Silakan periksa koneksi atau coba sambungkan ulang.';
    } else if (this.connectionStatus === 'RECONNECTING') {
      serverDisruptionNotice =
        'Menghubungkan ulang ke server Indonesia (ID-JKT-01) dengan retry otomatis...';
    } else if (this.packetLossPct >= 5 || this.currentPingMs >= 200) {
      serverDisruptionNotice =
        'Latensi/packet loss tinggi terdeteksi (faktor ISP atau jarak jaringan). Mode stabilisasi jaringan aktif.';
    } else if (this.serverResponseMs >= 45) {
      serverDisruptionNotice =
        'Waktu respons server meningkat sementara. Mengurangi overhead sinkronisasi agar tetap responsif.';
    }

    return {
      pingMs: this.currentPingMs,
      avgPingMs: this.avgPingMs || this.currentPingMs,
      jitterMs: this.jitterMs,
      serverResponseMs: this.serverResponseMs,
      packetLossPct: this.packetLossPct,
      downloadKbps: this.downloadKbps,
      uploadKbps: this.uploadKbps,
      stabilityPct,
      qualityGrade,
      connectionType: netEnv.connectionType,
      effectiveType: netEnv.effectiveType,
      saveData: netEnv.saveData,
      status: this.connectionStatus,
      reconnectAttempts: this.reconnectAttempts,
      nextRetryInMs:
        this.retryTargetAt !== null ? Math.max(0, this.retryTargetAt - Date.now()) : null,
      activeMode: this.smartProfile.activeMode,
      adaptiveSendRateHz: this.smartProfile.clientSendRateHz,
      adaptiveSnapshotHz: this.smartProfile.serverSnapshotHz,
      interestRadiusMeters: this.smartProfile.interestRadiusMeters,
      lowDataActive: this.smartProfile.lowDataActive,
      compressionActive: this.compressionActive,
      deltaPacketsSavedPct: this.deltaPacketsSavedPct,
      serverDisruptionNotice,
      lastDiagnostics: this.lastDiagnostics,
    };
  }

  public subscribeTelemetry(listener: (snap: NetworkTelemetrySnapshot) => void): () => void {
    this.telemetryListeners.add(listener);
    listener(this.getTelemetry());
    return () => {
      this.telemetryListeners.delete(listener);
    };
  }

  public async runNetworkDiagnostics(): Promise<NetworkDiagnosticsReport> {
    const netEnv = this.readNavigatorConnection();
    const rtts: number[] = [];
    const serverProcs: number[] = [];
    let failedProbes = 0;

    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      try {
        const res = await fetch('/api/network/ping', { cache: 'no-store' });
        if (!res.ok) {
          failedProbes += 1;
          continue;
        }
        const data = (await res.json()) as { procMs?: number };
        rtts.push(Math.max(1, Math.round(performance.now() - t0)));
        if (typeof data.procMs === 'number') {
          serverProcs.push(data.procMs);
        }
      } catch {
        failedProbes += 1;
      }
    }

    let measuredDownKbps = this.downloadKbps;
    try {
      const tDown0 = performance.now();
      const downRes = await fetch('/api/network/probe?bytes=24576', { cache: 'no-store' });
      if (downRes.ok) {
        const buf = await downRes.arrayBuffer();
        const elapsedSec = Math.max(0.002, (performance.now() - tDown0) / 1000);
        measuredDownKbps = Number((buf.byteLength / elapsedSec / 1024).toFixed(1));
      } else {
        failedProbes += 1;
      }
    } catch {
      failedProbes += 1;
    }

    let measuredUpKbps = this.uploadKbps;
    try {
      const probePayload = new Uint8Array(16384);
      probePayload.fill(75);
      const tUp0 = performance.now();
      const upRes = await fetch('/api/network/probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: probePayload,
      });
      if (upRes.ok) {
        const elapsedSec = Math.max(0.002, (performance.now() - tUp0) / 1000);
        measuredUpKbps = Number((probePayload.byteLength / elapsedSec / 1024).toFixed(1));
        const upJson = (await upRes.json().catch(() => null)) as { procMs?: number } | null;
        if (upJson && typeof upJson.procMs === 'number') {
          serverProcs.push(upJson.procMs);
        }
      } else {
        failedProbes += 1;
      }
    } catch {
      failedProbes += 1;
    }

    const pingMs =
      rtts.length > 0
        ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length)
        : this.currentPingMs;

    let jitterMs = this.jitterMs;
    if (rtts.length >= 2) {
      let diffSum = 0;
      for (let i = 1; i < rtts.length; i++) {
        diffSum += Math.abs(rtts[i] - rtts[i - 1]);
      }
      jitterMs = Math.round(diffSum / (rtts.length - 1));
    }

    const serverResponseMs =
      serverProcs.length > 0
        ? Number((serverProcs.reduce((a, b) => a + b, 0) / serverProcs.length).toFixed(2))
        : this.serverResponseMs;

    const probeLossPct = Number(((failedProbes / 5) * 100).toFixed(1));
    const packetLossPct = Math.max(this.packetLossPct, probeLossPct);

    const { stabilityPct, qualityGrade } = computeNetworkStabilityAndGrade({
      pingMs,
      jitterMs,
      packetLossPct,
      serverResponseMs,
      status: failedProbes >= 5 ? 'SERVER_UNAVAILABLE' : this.connectionStatus,
    });

    let ispOrServerWarning: string | null = null;
    if (netEnv.connectionType === 'offline' || failedProbes >= 5) {
      ispOrServerWarning =
        'Tidak dapat menghubungi server. Periksa koneksi WiFi/Data Seluler atau status jaringan ISP Anda.';
    } else if (serverResponseMs > 40) {
      ispOrServerWarning =
        'Waktu proses server di atas normal (>40ms). Masalah berasal dari beban server.';
    } else if (pingMs > 150 || packetLossPct >= 3 || jitterMs > 30) {
      ispOrServerWarning =
        'Server merespons cepat, namun latensi/jitter/packet loss jalur jaringan tinggi (dipengaruhi ISP, sinyal seluler, atau jarak rute).';
    }

    const summary =
      qualityGrade === 'good'
        ? 'Koneksi stabil & responsif untuk pertempuran real-time.'
        : qualityGrade === 'moderate'
        ? 'Koneksi cukup baik, disarankan mengaktifkan Auto atau Stable Connection Mode.'
        : 'Koneksi tidak stabil. Low Data / Stable Mode & Auto Reconnect disarankan.';

    const report: NetworkDiagnosticsReport = {
      testedAt: new Date().toISOString(),
      pingMs,
      jitterMs,
      serverResponseMs,
      downloadKbps: measuredDownKbps,
      uploadKbps: measuredUpKbps,
      packetLossPct,
      stabilityPct,
      qualityGrade,
      connectionType: netEnv.connectionType,
      effectiveType: netEnv.effectiveType,
      summary,
      ispOrServerWarning,
    };

    this.lastDiagnostics = report;
    if (pingMs > 0) this.currentPingMs = pingMs;
    this.serverResponseMs = serverResponseMs;
    this.emitTelemetry();
    return report;
  }

  public createParty() {
    this.send('party:create');
  }

  public joinParty(partyId: string) {
    this.send('party:join', { partyId });
  }

  public inviteToParty(toUid: string) {
    this.send('party:invite', { toUid });
  }

  public setReady(ready: boolean) {
    this.send('party:ready', { ready });
  }

  public setVoiceActive(active: boolean) {
    this.send('party:voice', { active });
  }

  public setPartyMode(mode?: GameMode, teamSize?: TeamSize) {
    this.send('party:mode', {
      ...(mode ? { mode } : {}),
      ...(teamSize ? { teamSize } : {}),
    });
  }

  public kickMember(targetUid: string) {
    this.send('party:kick', { targetUid });
  }

  public sendPartyChat(text: string) {
    this.send('party:chat', { text });
  }

  public sendWorldChat(text: string) {
    this.send('world:chat', { text });
  }

  public startMatchmaking(
    mode: GameMode,
    teamSize: TeamSize,
    options?: ServerRegion | { region?: ServerRegion; botDifficulty?: BotDifficulty; experienceLevel?: ExperienceLevel }
  ) {
    const opts = typeof options === 'string' ? { region: options } : options || {};
    this.setStatus('SEARCHING_FOR_PLAYERS');
    this.send('match:find', {
      mode,
      teamSize,
      region: 'ID' as ServerRegion,
      botDifficulty: opts.botDifficulty || this.profile?.settings?.botDifficulty || 'Easy',
      experienceLevel: opts.experienceLevel || this.profile?.experienceLevel || 'beginner',
    });
  }

  public cancelMatchmaking() {
    this.send('match:cancel');
    if (this.isConnected()) {
      this.setStatus('CONNECTED');
    }
  }

  public setPreMatchReady(ready: boolean) {
    this.send('prematch:ready', { ready });
  }

  public leavePreMatchLobby() {
    this.send('prematch:leave');
    if (this.isConnected()) {
      this.setStatus('CONNECTED');
    }
  }

  public sendCompactMatchInput(
    prevState: CompactPlayerInputState | null,
    nextState: CompactPlayerInputState,
    animState: string,
    scopeId?: string
  ): number {
    this.inputSeq += 1;
    const delta = encodeCompactInputDelta(prevState, nextState, this.inputSeq);
    if (!prevState || animState) {
      delta.animState = animState;
    }
    if (scopeId !== undefined) {
      delta.scopeId = scopeId;
    }
    this.send('match:input', delta);
    return this.inputSeq;
  }

  public sendMatchInput(input: {
    x: number;
    y: number;
    z: number;
    vx: number;
    vz: number;
    yaw: number;
    pitch?: number;
    stance: string;
    animState: string;
    dropPhase: DropPhase;
    weaponId: string;
    scopeId?: string;
    shooting: boolean;
  }): number {
    this.inputSeq += 1;
    this.send('match:input', {
      seq: this.inputSeq,
      ...input,
    });
    return this.inputSeq;
  }

  public sendCombatFire(payload: {
    weaponId: string;
    origin: { x: number; y: number; z: number };
    dir: { x: number; y: number; z: number };
    tracerEnd: { x: number; y: number; z: number };
    hitClaim?: {
      targetUid: string;
      clientTime: number;
      hitPoint: { x: number; y: number; z: number };
      isHeadshot: boolean;
      distance: number;
    };
  }) {
    this.send('combat:fire', payload);
  }

  public sendCombatGrenade(x: number, y: number, z: number) {
    this.send('combat:grenade', { x, y, z });
  }

  public sendCombatHeal(kind: 'medkit' | 'bandage') {
    this.send('combat:heal', { kind });
  }

  public sendCombatArmor(armor: number, helmet: number) {
    this.send('combat:armor', { armor, helmet });
  }

  public sendCombatState(state: {
    x: number;
    y: number;
    z: number;
    yaw: number;
    hp: number;
    armor: number;
    stance: string;
    weaponId: string;
    scopeId?: string;
    kills: number;
    shooting: boolean;
  }) {
    this.send('match:input', {
      seq: ++this.inputSeq,
      ...state,
      vx: 0,
      vz: 0,
      animState: 'idle',
      dropPhase: 'grounded',
    });
  }

  public sendLootPickup(lootId: string) {
    this.send('match:loot_pickup', { lootId });
  }

  public leaveMatch() {
    this.send('match:leave');
  }

  public async validateMatchResult(params: {
    matchId: string;
    profile: PlayerProfile;
    mode: GameMode;
    teamSize: TeamSize;
    placement: number;
    totalPlayers: number;
    eliminations: number;
    damageDealt: number;
    survivalSeconds: number;
  }): Promise<ValidatedMatchRewards | null> {
    try {
      const resp = await fetch('/api/match/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          matchId: params.matchId,
          uid: params.profile.uid,
          playerCode: params.profile.playerCode,
          nickname: params.profile.nickname,
          level: params.profile.level,
          characterId: params.profile.equipped.characterId,
          seasonNumber: params.profile.seasonNumber,
          currentRankPoints: params.profile.rankPoints,
          mode: params.mode,
          teamSize: params.teamSize,
          placement: params.placement,
          totalPlayers: params.totalPlayers,
          eliminations: params.eliminations,
          damageDealt: params.damageDealt,
          survivalSeconds: params.survivalSeconds,
        }),
      });
      if (!resp.ok) return null;
      return (await resp.json()) as ValidatedMatchRewards;
    } catch {
      return null;
    }
  }

  public async fetchServerLeaderboard(): Promise<LeaderboardEntry[]> {
    try {
      const resp = await fetch('/api/leaderboard');
      if (!resp.ok) return [];
      const data = await resp.json();
      return (data.entries || []) as LeaderboardEntry[];
    } catch {
      return [];
    }
  }

  public getPingMs(): number {
    return this.currentPingMs;
  }

  public disconnect() {
    this.disposed = true;
    this.stopHeartbeat();
    this.stopMetricsSampler();
    this.clearReconnectTimers();
    this.pendingPings.clear();
    this.ws?.close();
    this.ws = null;
  }
}

export const multiplayer = new MultiplayerClient();
