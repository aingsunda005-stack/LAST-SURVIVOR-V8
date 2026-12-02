import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Gauge,
  RefreshCw,
  Server,
  ShieldCheck,
  Signal,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { formatSpeedKbps } from '../game/networkOptimizer';
import type {
  NetworkDiagnosticsReport,
  NetworkQualityGrade,
  NetworkTelemetrySnapshot,
} from '../game/types';

function getQualityVisuals(grade: NetworkQualityGrade) {
  if (grade === 'good') {
    return {
      label: 'STABIL (HIJAU)',
      shortLabel: 'STABIL',
      textClass: 'text-emerald-400',
      borderClass: 'border-emerald-500/60',
      bgClass: 'bg-emerald-500/15',
      dotClass: 'bg-emerald-400',
      barClass: 'bg-emerald-400',
    };
  }
  if (grade === 'moderate') {
    return {
      label: 'SEDANG (KUNING)',
      shortLabel: 'SEDANG',
      textClass: 'text-amber-300',
      borderClass: 'border-amber-400/60',
      bgClass: 'bg-amber-400/15',
      dotClass: 'bg-amber-400',
      barClass: 'bg-amber-400',
    };
  }
  return {
    label: 'BURUK (MERAH)',
    shortLabel: 'BURUK',
    textClass: 'text-red-400',
    borderClass: 'border-red-500/70',
    bgClass: 'bg-red-500/15',
    dotClass: 'bg-red-500',
    barClass: 'bg-red-500',
  };
}

function formatConnectionLabel(telemetry: NetworkTelemetrySnapshot): string {
  const kindMap: Record<string, string> = {
    wifi: 'WiFi',
    cellular: 'Seluler',
    ethernet: 'Ethernet',
    offline: 'Offline',
    unknown: 'Terdeteksi Otomatis',
  };
  const base = kindMap[telemetry.connectionType] || 'Terdeteksi Otomatis';
  if (telemetry.effectiveType && telemetry.effectiveType !== 'unknown') {
    return `${base} (${telemetry.effectiveType.toUpperCase()})`;
  }
  return base;
}

function formatModeLabel(mode: NetworkTelemetrySnapshot['activeMode']): string {
  switch (mode) {
    case 'low_data':
      return 'LOW DATA';
    case 'stable':
      return 'STABLE';
    case 'high_performance':
      return 'HIGH PERF';
    default:
      return 'AUTO SMART';
  }
}

export interface NetworkMonitorPanelProps {
  telemetry: NetworkTelemetrySnapshot;
  mode?: 'overlay' | 'modal';
  onRunDiagnostics?: () => Promise<NetworkDiagnosticsReport>;
  onReconnect?: () => void;
  onClose?: () => void;
}

export const NetworkMonitorPanel: React.FC<NetworkMonitorPanelProps> = ({
  telemetry,
  mode = 'modal',
  onRunDiagnostics,
  onReconnect,
  onClose,
}) => {
  const [runningDiag, setRunningDiag] = useState(false);
  const [diagReport, setDiagReport] = useState<NetworkDiagnosticsReport | undefined>(
    telemetry.lastDiagnostics
  );

  const q = getQualityVisuals(telemetry.qualityGrade);
  const effectiveDiag = diagReport || telemetry.lastDiagnostics;

  const handleRunDiagnostics = async () => {
    if (!onRunDiagnostics || runningDiag) return;
    setRunningDiag(true);
    try {
      const report = await onRunDiagnostics();
      setDiagReport(report);
    } finally {
      setRunningDiag(false);
    }
  };

  if (mode === 'overlay') {
    return (
      <div
        data-testid="network-monitor-overlay"
        className={`fixed top-12 right-2 sm:right-3 z-30 pointer-events-auto bg-[#090f1a]/88 backdrop-blur-sm border ${q.borderClass} px-2.5 py-1.5 text-[10px] font-mono-tabular text-slate-200 shadow-lg w-[235px] sm:w-[270px]`}
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1 mb-1">
          <div className="flex items-center gap-1.5 font-sans font-bold text-[10px]">
            <span className={`w-2 h-2 rounded-full ${q.dotClass}`} />
            <span className={q.textClass}>{q.shortLabel}</span>
            <span className="text-slate-400">· {formatModeLabel(telemetry.activeMode)}</span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Tutup Overlay Monitor Jaringan"
              className="text-slate-400 hover:text-white"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-x-2 gap-y-0.5 leading-tight">
          <div>
            <span className="text-slate-400 block text-[9px]">PING</span>
            <span className={`font-bold ${q.textClass}`}>
              {telemetry.pingMs > 0 ? `${telemetry.pingMs}ms` : '--'}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[9px]">LOSS / JITTER</span>
            <span className="text-white">
              {telemetry.packetLossPct.toFixed(1)}% / {telemetry.jitterMs}ms
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[9px]">STABILITY</span>
            <span className={q.textClass}>{telemetry.stabilityPct}%</span>
          </div>
          <div>
            <span className="text-slate-400 block text-[9px]">DOWN</span>
            <span className="text-sky-300">{formatSpeedKbps(telemetry.downloadKbps)}</span>
          </div>
          <div>
            <span className="text-slate-400 block text-[9px]">UP</span>
            <span className="text-emerald-300">{formatSpeedKbps(telemetry.uploadKbps)}</span>
          </div>
          <div>
            <span className="text-slate-400 block text-[9px]">SERVER</span>
            <span className="text-slate-100">{telemetry.serverResponseMs.toFixed(1)}ms</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="network-monitor-modal"
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-3 sm:p-4 ls-safe-area"
    >
      <div className="bg-[#0c1320] border border-slate-600 max-w-xl w-full max-h-[92dvh] overflow-y-auto ls-scroll p-4 sm:p-5 space-y-4 text-xs">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <Activity className={`w-4 h-4 ${q.textClass}`} />
              <h3 className="font-display text-base sm:text-lg font-bold text-white tracking-wide">
                REAL-TIME NETWORK MONITOR
              </h3>
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Pengukuran langsung latensi WebSocket, throughput paket, jitter, &amp; stabilitas server (ID-JKT-01).
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              data-testid="network-quality-badge"
              className={`px-2 py-1 border ${q.borderClass} ${q.bgClass} ${q.textClass} font-bold text-[10px] flex items-center gap-1.5`}
            >
              <span className={`w-2 h-2 rounded-full ${q.dotClass}`} />
              {q.label}
            </span>
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Tutup Network Monitor"
                className="p-1.5 bg-slate-900 border border-slate-700 hover:border-amber-400 text-slate-300"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Disruption / Reconnect Warning */}
        {telemetry.serverDisruptionNotice && (
          <div
            data-testid="network-disruption-banner"
            className={`border ${q.borderClass} ${q.bgClass} p-3 flex items-start justify-between gap-3`}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className={`w-4 h-4 shrink-0 mt-0.5 ${q.textClass}`} />
              <div className="space-y-0.5">
                <p className="text-white font-semibold text-[11px]">
                  {telemetry.serverDisruptionNotice}
                </p>
                {telemetry.nextRetryInMs !== null && (
                  <p className="text-[10px] text-slate-300 font-mono-tabular">
                    Percobaan reconnect #{telemetry.reconnectAttempts} dalam{' '}
                    {(telemetry.nextRetryInMs / 1000).toFixed(1)}s...
                  </p>
                )}
              </div>
            </div>
            {onReconnect && (
              <button
                type="button"
                onClick={onReconnect}
                className="px-2.5 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[10px] shrink-0 flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" /> Reconnect
              </button>
            )}
          </div>
        )}

        {/* Primary Live Metrics Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <div className="bg-slate-950/90 border border-slate-800 p-3">
            <span className="text-slate-400 text-[10px] flex items-center gap-1">
              <Signal className="w-3 h-3 text-sky-400" /> Ping (RTT)
            </span>
            <p data-testid="nm-ping" className={`font-mono-tabular text-lg font-bold mt-0.5 ${q.textClass}`}>
              {telemetry.pingMs > 0 ? `${telemetry.pingMs} ms` : 'Mengukur...'}
            </p>
            <span className="text-[10px] text-slate-400 font-mono-tabular">
              Avg {telemetry.avgPingMs}ms · Jitter {telemetry.jitterMs}ms
            </span>
          </div>

          <div className="bg-slate-950/90 border border-slate-800 p-3">
            <span className="text-slate-400 text-[10px] flex items-center gap-1">
              <ArrowDown className="w-3 h-3 text-sky-400" /> Download Speed
            </span>
            <p data-testid="nm-download" className="font-mono-tabular text-lg font-bold text-sky-300 mt-0.5">
              {formatSpeedKbps(telemetry.downloadKbps)}
            </p>
            <span className="text-[10px] text-slate-400">
              Delta hemat {telemetry.deltaPacketsSavedPct}% bandwidth
            </span>
          </div>

          <div className="bg-slate-950/90 border border-slate-800 p-3">
            <span className="text-slate-400 text-[10px] flex items-center gap-1">
              <ArrowUp className="w-3 h-3 text-emerald-400" /> Upload Speed
            </span>
            <p data-testid="nm-upload" className="font-mono-tabular text-lg font-bold text-emerald-300 mt-0.5">
              {formatSpeedKbps(telemetry.uploadKbps)}
            </p>
            <span className="text-[10px] text-slate-400">
              Adaptive TX {telemetry.adaptiveSendRateHz} Hz
            </span>
          </div>

          <div className="bg-slate-950/90 border border-slate-800 p-3">
            <span className="text-slate-400 text-[10px] flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 text-amber-400" /> Packet Loss
            </span>
            <p data-testid="nm-packet-loss" className={`font-mono-tabular text-lg font-bold mt-0.5 ${q.textClass}`}>
              {telemetry.packetLossPct.toFixed(1)}%
            </p>
            <span className="text-[10px] text-slate-400">
              Ping seq &amp; timeout check
            </span>
          </div>

          <div className="bg-slate-950/90 border border-slate-800 p-3">
            <span className="text-slate-400 text-[10px] flex items-center gap-1">
              <Server className="w-3 h-3 text-purple-400" /> Server Response Time
            </span>
            <p data-testid="nm-server-proc" className="font-mono-tabular text-lg font-bold text-white mt-0.5">
              {telemetry.serverResponseMs.toFixed(2)} ms
            </p>
            <span className="text-[10px] text-slate-400">
              Compression {telemetry.compressionActive ? 'ON (Deflate)' : 'OFF'}
            </span>
          </div>

          <div className="bg-slate-950/90 border border-slate-800 p-3">
            <span className="text-slate-400 text-[10px] flex items-center gap-1">
              {telemetry.connectionType === 'offline' ? (
                <WifiOff className="w-3 h-3 text-red-400" />
              ) : (
                <Wifi className="w-3 h-3 text-emerald-400" />
              )}{' '}
              Connection Status
            </span>
            <p data-testid="nm-status" className={`font-bold text-sm mt-1 ${q.textClass}`}>
              {telemetry.status.replace(/_/g, ' ')}
            </p>
            <span className="text-[10px] text-slate-400 block truncate">
              {formatConnectionLabel(telemetry)}
            </span>
          </div>
        </div>

        {/* Network Stability Meter */}
        <div className="bg-slate-950 border border-slate-800 p-3 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold text-slate-200 flex items-center gap-1.5">
              <Gauge className="w-3.5 h-3.5 text-amber-400" /> Network Stability
            </span>
            <span data-testid="nm-stability" className={`font-mono-tabular font-bold ${q.textClass}`}>
              {telemetry.stabilityPct}% ({q.shortLabel})
            </span>
          </div>
          <div className="w-full h-2 bg-slate-900 border border-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${q.barClass}`}
              style={{ width: `${Math.max(4, telemetry.stabilityPct)}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 pt-0.5">
            <span>
              Mode: <strong className="text-slate-200">{formatModeLabel(telemetry.activeMode)}</strong>
              {telemetry.lowDataActive ? ' · Hemat Kuota Seluler Aktif' : ''}
            </span>
            <span>
              Sync Server {telemetry.adaptiveSnapshotHz}Hz · Interest {telemetry.interestRadiusMeters}m
            </span>
          </div>
        </div>

        {/* Live Diagnostics Section */}
        <div className="bg-slate-950 border border-slate-800 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-400" /> Network Diagnostics
            </span>
            {onRunDiagnostics && (
              <button
                type="button"
                data-testid="btn-run-network-diagnostics"
                disabled={runningDiag}
                onClick={handleRunDiagnostics}
                className="px-3 py-1.5 bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 font-bold text-[11px] flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${runningDiag ? 'animate-spin' : ''}`} />
                {runningDiag ? 'Menguji Koneksi...' : 'Jalankan Network Diagnostics'}
              </button>
            )}
          </div>

          {effectiveDiag ? (
            <div className="space-y-1.5 text-[11px]" data-testid="network-diagnostics-report">
              <p className="text-slate-200 font-semibold">{effectiveDiag.summary}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono-tabular text-[10px] text-slate-300">
                <div className="bg-slate-900 border border-slate-800 p-2">
                  <span className="text-slate-400 block">HTTP Ping / Jitter</span>
                  <span>
                    {effectiveDiag.pingMs}ms / {effectiveDiag.jitterMs}ms
                  </span>
                </div>
                <div className="bg-slate-900 border border-slate-800 p-2">
                  <span className="text-slate-400 block">Server Proc</span>
                  <span>{effectiveDiag.serverResponseMs.toFixed(2)}ms</span>
                </div>
                <div className="bg-slate-900 border border-slate-800 p-2">
                  <span className="text-slate-400 block">Probe Down</span>
                  <span>{formatSpeedKbps(effectiveDiag.downloadKbps)}</span>
                </div>
                <div className="bg-slate-900 border border-slate-800 p-2">
                  <span className="text-slate-400 block">Probe Up</span>
                  <span>{formatSpeedKbps(effectiveDiag.uploadKbps)}</span>
                </div>
              </div>
              {effectiveDiag.ispOrServerWarning && (
                <p className="text-amber-300 bg-amber-500/10 border border-amber-400/40 p-2 text-[10px]">
                  {effectiveDiag.ispOrServerWarning}
                </p>
              )}
            </div>
          ) : (
            <p className="text-[11px] text-slate-400">
              Jalankan diagnostik untuk menguji ping HTTP/WS nyata, kecepatan unggah/unduh, dan mendeteksi apakah gangguan berasal dari ISP atau server.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
