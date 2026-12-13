import React, { useEffect, useRef, useState } from 'react';
import {
  ScanSearch,
  Sparkles,
  ShieldAlert,
  Trash2,
  Spline,
  Check,
  AlertTriangle,
  AlertCircle,
  Info,
  Cpu,
  ChevronRight,
  ChevronDown,
  Loader2,
  CheckCircle2,
  Terminal,
  CircleDot,
  Plus,
  RotateCcw,
  Eye,
  EyeOff,
  Group,
  Crosshair,
  Layers,
  ShieldCheck,
  ShieldOff,
  RefreshCw,
  PaintBucket,
} from 'lucide-react';
import {
  AuditReport,
  BoardSide,
  ComponentCategory,
  CopperZone,
  DEFAULT_VIA_DIAMETER,
  DetectedComponent,
  NetOverlay,
  PinDefinition,
  Point2D,
  ScanLogEntry,
  ScanProgressState,
  ToolMode,
  TraceSegment,
  ViaPoint,
} from '../types/pcb';
import { inspectCopperZoneCollisions, ZoneCollisionItem } from '../utils/componentGeometry';

interface RightInspectorProps {
  components: DetectedComponent[];
  vias: ViaPoint[];
  traces: TraceSegment[];
  zones: CopperZone[];
  tracesCount: number;
  selectedComponent: DetectedComponent | null;
  selectedPinId: string | null;
  selectedVia: ViaPoint | null;
  selectedTrace: TraceSegment | null;
  selectedZone: CopperZone | null;
  selectedComponentIds: string[];
  selectedViaIds: string[];
  selectedTraceIds: string[];
  toolMode: ToolMode;
  nets: NetOverlay[];
  auditReport: AuditReport | null;
  isScanningBoard: boolean;
  isExtractingTraces: boolean;
  isIdentifyingRegion: boolean;
  isAuditingNetlist: boolean;
  scanProgress: ScanProgressState;
  scanLogs: ScanLogEntry[];
  onClearScanLogs: () => void;
  aiError: string | null;
  onDismissError: () => void;
  onScanFullBoard: () => void;
  onExtractTraces: () => void;
  onIdentifySelectedComponent: (comp: DetectedComponent) => void;
  onRunAuditNetlist: () => void;
  onSelectComponent: (id: string | null) => void;
  onSelectPin: (pinId: string | null) => void;
  onSelectVia: (id: string | null) => void;
  onSelectTrace: (traceId: string | null) => void;
  onSelectZone: (zoneId: string | null) => void;
  onUpdateComponent: (id: string, patch: Partial<DetectedComponent>) => void;
  onToggleComponentVisibility: (id: string) => void;
  onToggleViaVisibility: (viaId: string) => void;
  onMoveComponentPin: (compId: string, pinId: string, x: number, y: number) => void;
  placingPinForComponentId: string | null;
  onTogglePlacePinMode: (compId: string) => void;
  onAddComponentPin: (compId: string, coords?: Point2D) => void;
  onUpdateComponentPin: (
    compId: string,
    pinId: string,
    patch: Partial<Pick<PinDefinition, 'pinNumber' | 'pinName' | 'pinType' | 'isThroughHole'>>
  ) => void;
  onDeleteComponentPin: (compId: string, pinId: string) => void;
  onDeleteComponent: (id: string) => void;
  onUpdateVia: (viaId: string, patch: Partial<ViaPoint>) => void;
  onDeleteVia: (viaId: string) => void;
  onUpdateTrace: (traceId: string, patch: Partial<TraceSegment>) => void;
  onApplyTraceWidthToNet: (netId: string, width: number) => void;
  onDeleteTrace: (traceId: string) => void;
  onCreateNetForTrace: (traceId: string, netName: string) => void;
  onUpdateZone: (zoneId: string, patch: Partial<CopperZone>) => void;
  onToggleZoneVisibility: (zoneId: string) => void;
  onDeleteZone: (zoneId: string) => void;
  onCreateNetForZone: (zoneId: string, netName: string) => void;
  onToggleZoneCollisionItem: (zoneId: string, item: ZoneCollisionItem, connect: boolean) => void;
  onRescanZoneCollisions: (zoneId: string) => void;
  onActivateDrawZoneTool: () => void;
  onActivateDetectZoneTool: () => void;
  onClearBlockSelection: () => void;
  onBatchAssignBlockNet: (netId: string) => void;
  onBatchCreateNetForBlock: (netName: string) => void;
  onBatchUpdateBlockTracesWidth: (width: number) => void;
  onBatchUpdateBlockViasDiameter: (diameter: number) => void;
  onBatchSetBlockPartsVisibility: (visible: boolean) => void;
  onBatchSetBlockViasVisibility: (visible: boolean) => void;
  onDeleteBlockSelection: () => void;
  onActivateAddViaTool: () => void;
  onAssignPinNet: (compId: string, pinId: string, netId: string | null) => void;
  onStartRouteFromPin: (compId: string, pin: PinDefinition) => void;
  onApplyNetSuggestion: (netId: string, suggestedName: string) => void;
  onApplyAllNetSuggestions: () => void;
  hasBoardLoaded: boolean;
}

const CATEGORIES: ComponentCategory[] = [
  'ic',
  'resistor',
  'capacitor',
  'inductor',
  'diode',
  'led',
  'connector',
  'crystal',
  'switch',
  'transistor',
  'other',
];

export const RightInspector: React.FC<RightInspectorProps> = ({
  components,
  vias,
  traces,
  zones,
  tracesCount,
  selectedComponent,
  selectedPinId,
  selectedVia,
  selectedTrace,
  selectedZone,
  selectedComponentIds,
  selectedViaIds,
  selectedTraceIds,
  toolMode,
  nets,
  auditReport,
  isScanningBoard,
  isExtractingTraces,
  isIdentifyingRegion,
  isAuditingNetlist,
  scanProgress,
  scanLogs,
  onClearScanLogs,
  aiError,
  onDismissError,
  onScanFullBoard,
  onExtractTraces,
  onIdentifySelectedComponent,
  onRunAuditNetlist,
  onSelectComponent,
  onSelectPin,
  onSelectVia,
  onSelectTrace,
  onSelectZone,
  onUpdateComponent,
  onToggleComponentVisibility,
  onToggleViaVisibility,
  onMoveComponentPin,
  placingPinForComponentId,
  onTogglePlacePinMode,
  onAddComponentPin,
  onUpdateComponentPin,
  onDeleteComponentPin,
  onDeleteComponent,
  onUpdateVia,
  onDeleteVia,
  onUpdateTrace,
  onApplyTraceWidthToNet,
  onDeleteTrace,
  onCreateNetForTrace,
  onUpdateZone,
  onToggleZoneVisibility,
  onDeleteZone,
  onCreateNetForZone,
  onToggleZoneCollisionItem,
  onRescanZoneCollisions,
  onActivateDrawZoneTool,
  onActivateDetectZoneTool,
  onClearBlockSelection,
  onBatchAssignBlockNet,
  onBatchCreateNetForBlock,
  onBatchUpdateBlockTracesWidth,
  onBatchUpdateBlockViasDiameter,
  onBatchSetBlockPartsVisibility,
  onBatchSetBlockViasVisibility,
  onDeleteBlockSelection,
  onActivateAddViaTool,
  onAssignPinNet,
  onStartRouteFromPin,
  onApplyNetSuggestion,
  onApplyAllNetSuggestions,
  hasBoardLoaded,
}) => {
  const [logExpanded, setLogExpanded] = useState(true);
  const [newTraceNetName, setNewTraceNetName] = useState('');
  const [creatingTraceNet, setCreatingTraceNet] = useState(false);
  const [newZoneNetName, setNewZoneNetName] = useState('');
  const [creatingZoneNet, setCreatingZoneNet] = useState(false);
  const [blockNetId, setBlockNetId] = useState('');
  const [newBlockNetName, setNewBlockNetName] = useState('');
  const [creatingBlockNet, setCreatingBlockNet] = useState(false);
  const [batchTraceWidth, setBatchTraceWidth] = useState(3.5);
  const [batchViaDiameter, setBatchViaDiameter] = useState(DEFAULT_VIA_DIAMETER);
  const logEndRef = useRef<HTMLDivElement>(null);

  const totalBlockSelected =
    selectedComponentIds.length + selectedViaIds.length + selectedTraceIds.length;
  const isBlockSelectionActive =
    totalBlockSelected > 1 || (toolMode === 'block_select' && totalBlockSelected >= 1);

  useEffect(() => {
    setCreatingTraceNet(false);
    setNewTraceNetName('');
  }, [selectedTrace?.id]);

  useEffect(() => {
    setCreatingZoneNet(false);
    setNewZoneNetName('');
  }, [selectedZone?.id]);

  useEffect(() => {
    if (totalBlockSelected === 0) {
      setCreatingBlockNet(false);
      setNewBlockNetName('');
      setBlockNetId('');
      return;
    }
    const firstTrace = traces.find((t) => selectedTraceIds.includes(t.id));
    const firstVia = vias.find((v) => selectedViaIds.includes(v.id));
    if (firstTrace) setBatchTraceWidth(Number((firstTrace.width || 3.5).toFixed(1)));
    if (firstVia) setBatchViaDiameter(Math.round(firstVia.diameter || DEFAULT_VIA_DIAMETER));
    setBlockNetId(firstTrace?.netId || firstVia?.netId || nets[0]?.id || '');
  }, [totalBlockSelected, selectedTraceIds, selectedViaIds, traces, vias, nets]);

  useEffect(() => {
    if (scanProgress.active) {
      setLogExpanded(true);
    }
  }, [scanProgress.active]);

  useEffect(() => {
    if (scanLogs.some((l) => l.level === 'error')) {
      setLogExpanded(true);
    }
  }, [scanLogs]);

  useEffect(() => {
    if (logExpanded) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [scanLogs.length, logExpanded]);

  const hasErrorLog = scanLogs.some((l) => l.level === 'error') || Boolean(aiError);

  return (
    <aside className="w-[350px] bg-[#FAFBFD] dark:bg-[#111827] border-l border-[#E2E7F2] dark:border-[#1F2937] flex flex-col shrink-0 overflow-hidden transition-colors duration-150">
      {/* AI Vision Scan Header Actions */}
      <div className="p-3 border-b border-[#E2E7F2] dark:border-[#1F2937] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
            AI Vision Inspector
          </span>
          <span className="text-[11px] font-mono text-[#64748B] dark:text-slate-400">
            {components.length} parts · {tracesCount} traces
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!hasBoardLoaded || isScanningBoard}
            onClick={onScanFullBoard}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md bg-[#C8E1FF] hover:bg-[#B4D4FC] text-[#153363] border border-[#A2C6F8] dark:border-transparent dark:bg-cyan-600 dark:hover:bg-cyan-500 dark:text-slate-950 font-semibold text-xs transition-colors disabled:opacity-40 whitespace-nowrap"
          >
            <ScanSearch className="w-3.5 h-3.5" />
            <span>{isScanningBoard ? 'Scanning...' : 'AI Scan Board'}</span>
          </button>

          <button
            type="button"
            disabled={!hasBoardLoaded || isExtractingTraces}
            onClick={onExtractTraces}
            title="Automatically detect copper tracks, pads & nets on active layer"
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-md bg-[#D7F5EA] hover:bg-[#C3EEDF] text-[#145D47] border border-[#9EE2C9] dark:bg-emerald-600/20 dark:border-emerald-500/40 dark:hover:bg-emerald-600/30 dark:text-emerald-300 font-medium text-xs transition-colors disabled:opacity-40 whitespace-nowrap"
          >
            <Spline className="w-3.5 h-3.5" />
            <span>{isExtractingTraces ? 'Tracing...' : 'Extract Traces'}</span>
          </button>
        </div>

        <button
          type="button"
          disabled={!hasBoardLoaded || isAuditingNetlist}
          onClick={onRunAuditNetlist}
          className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#F3F6FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#374151] hover:border-[#A9C9FF] dark:hover:border-cyan-500/50 text-[#334155] dark:text-slate-200 font-medium text-xs transition-colors disabled:opacity-40 whitespace-nowrap"
        >
          <ShieldAlert className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400" />
          <span>{isAuditingNetlist ? 'Auditing Netlist...' : 'Audit Netlist & Name Signals'}</span>
        </button>

        {/* Live Scan Progress & Comprehensive Activity Log */}
        {(scanProgress.active || scanLogs.length > 0) && (
          <div className="rounded-md bg-[#F3F6FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] overflow-hidden">
            <div className="px-2.5 py-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setLogExpanded((v) => !v)}
                  className="flex items-center gap-1.5 min-w-0 text-left"
                >
                  {scanProgress.active ? (
                    <Loader2 className="w-3.5 h-3.5 text-[#2E5AAC] dark:text-cyan-400 animate-spin shrink-0" />
                  ) : hasErrorLog ? (
                    <AlertCircle className="w-3.5 h-3.5 text-[#E11D48] dark:text-rose-400 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#059669] dark:text-emerald-400 shrink-0" />
                  )}
                  <span className="text-[11px] font-semibold text-[#1E293B] dark:text-slate-200 truncate">
                    {scanProgress.stage || 'Scan Log'}
                  </span>
                  {logExpanded ? (
                    <ChevronDown className="w-3 h-3 text-[#64748B] dark:text-slate-400 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-[#64748B] dark:text-slate-400 shrink-0" />
                  )}
                </button>

                <div className="flex items-center gap-2 shrink-0 text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                  <span>{scanProgress.percent}%</span>
                  <span>·</span>
                  <span>{(scanProgress.elapsedMs / 1000).toFixed(1)}s</span>
                  {!scanProgress.active && scanLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearScanLogs}
                      className="text-[#64748B] hover:text-[#1E293B] dark:text-slate-500 dark:hover:text-slate-200 underline ml-1"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div className="w-full h-1.5 rounded-full bg-[#DCE3F0] dark:bg-[#1F2937] overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    hasErrorLog && !scanProgress.active
                      ? 'bg-[#F43F5E]'
                      : scanProgress.percent >= 100 && !scanProgress.active
                        ? 'bg-[#10B981]'
                        : 'bg-[#5B8DEF] dark:bg-cyan-400'
                  }`}
                  style={{ width: `${Math.max(4, Math.min(100, scanProgress.percent))}%` }}
                />
              </div>
            </div>

            {logExpanded && scanLogs.length > 0 && (
              <div className="max-h-40 overflow-y-auto border-t border-[#E2E7F2] dark:border-[#1F2937] px-2 py-1.5 space-y-1 bg-white/75 dark:bg-[#070A10]/85">
                {scanLogs.map((entry) => {
                  const badgeClass =
                    entry.level === 'error'
                      ? 'bg-[#FFE8EE] text-[#9F1239] dark:bg-rose-500/20 dark:text-rose-300'
                      : entry.level === 'warning'
                        ? 'bg-[#FEF3D6] text-[#92400E] dark:bg-amber-500/20 dark:text-amber-300'
                        : entry.level === 'success'
                          ? 'bg-[#D7F5EA] text-[#145D47] dark:bg-emerald-500/20 dark:text-emerald-300'
                          : entry.level === 'progress'
                            ? 'bg-[#E6F0FF] text-[#234EA3] dark:bg-cyan-500/20 dark:text-cyan-300'
                            : 'bg-[#EFF3FA] text-[#475569] dark:bg-slate-800 dark:text-slate-300';

                  return (
                    <div
                      key={entry.id}
                      className="text-[10px] font-mono leading-snug flex items-start gap-1.5 py-0.5"
                    >
                      <span className="text-[#94A3B8] dark:text-slate-500 shrink-0">
                        {entry.timestamp}
                      </span>
                      <span className={`px-1 py-0 rounded font-semibold shrink-0 ${badgeClass}`}>
                        {entry.stage}
                      </span>
                      <div className="min-w-0 text-[#334155] dark:text-slate-300 break-words">
                        <span>{entry.message}</span>
                        {entry.detail && (
                          <div className="text-[9.5px] text-[#64748B] dark:text-slate-400">
                            {entry.detail}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div ref={logEndRef} />
              </div>
            )}

            {!logExpanded && scanLogs.length > 0 && (
              <div className="px-2.5 py-1 border-t border-[#E2E7F2] dark:border-[#1F2937] flex items-center gap-1.5 text-[10px] font-mono text-[#64748B] dark:text-slate-400 truncate">
                <Terminal className="w-3 h-3 shrink-0" />
                <span className="truncate">{scanLogs[scanLogs.length - 1]?.message}</span>
              </div>
            )}
          </div>
        )}

        {aiError && (
          <div className="p-2.5 rounded-md bg-[#FFE8EE] dark:bg-rose-950/50 border border-[#F8BBD0] dark:border-rose-500/40 text-xs text-[#881D3A] dark:text-rose-200 flex items-start justify-between gap-2">
            <span>{aiError}</span>
            <button
              type="button"
              onClick={onDismissError}
              className="text-[#BE123C] dark:text-rose-400 hover:underline text-[11px] shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {/* Scrollable Inspector Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#E2E7F2] dark:divide-[#1F2937]">
        {/* Block Selection Inspector */}
        {isBlockSelectionActive ? (
          <div className="p-3.5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Group className="w-4 h-4 text-[#234EA3] dark:text-cyan-300 shrink-0" />
                <div className="min-w-0">
                  <div className="font-mono text-xs font-semibold text-[#234EA3] dark:text-cyan-300 truncate">
                    Block Selection
                  </div>
                  <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    {selectedComponentIds.length} parts · {selectedTraceIds.length} wires ·{' '}
                    {selectedViaIds.length} vias
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={onClearBlockSelection}
                  className="px-2 py-1 rounded-md bg-[#F3F6FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] text-[11px] text-[#475569] dark:text-slate-300 hover:text-[#1E293B] dark:hover:text-white"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={onDeleteBlockSelection}
                  title="Delete selected elements (Del)"
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[#9F1239] dark:text-rose-300 bg-[#FFE8EE] dark:bg-rose-500/15 border border-[#F8BBD0] dark:border-rose-500/40 hover:bg-[#FFD6E0] dark:hover:bg-rose-500/25 text-[11px] font-medium"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Delete</span>
                </button>
              </div>
            </div>

            {selectedViaIds.length + selectedTraceIds.length > 0 && (
              <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    ASSIGN NET TO BLOCK ({selectedTraceIds.length}W + {selectedViaIds.length}V)
                  </span>
                  <button
                    type="button"
                    onClick={() => setCreatingBlockNet((v) => !v)}
                    className="flex items-center gap-1 text-[10px] font-medium text-[#2E5AAC] dark:text-cyan-400 hover:underline"
                  >
                    <Plus className="w-2.5 h-2.5" />
                    <span>{creatingBlockNet ? 'Cancel' : 'New Net'}</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    value={blockNetId}
                    onChange={(e) => setBlockNetId(e.target.value)}
                    className="flex-1 px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                  >
                    {nets.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!blockNetId}
                    onClick={() => blockNetId && onBatchAssignBlockNet(blockNetId)}
                    className="px-2.5 py-1 rounded bg-[#C8E1FF] hover:bg-[#B4D4FC] text-[#153363] dark:bg-cyan-600 dark:hover:bg-cyan-500 dark:text-slate-950 font-semibold text-[11px] disabled:opacity-40"
                  >
                    Apply
                  </button>
                </div>

                {creatingBlockNet && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const cleaned = newBlockNetName
                        .trim()
                        .toUpperCase()
                        .replace(/\s+/g, '_');
                      if (!cleaned) return;
                      onBatchCreateNetForBlock(cleaned);
                      setNewBlockNetName('');
                      setCreatingBlockNet(false);
                    }}
                    className="flex gap-1.5 pt-1"
                  >
                    <input
                      type="text"
                      autoFocus
                      value={newBlockNetName}
                      onChange={(e) => setNewBlockNetName(e.target.value)}
                      placeholder="e.g. GND or VCC_3V3"
                      className="flex-1 px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                    />
                    <button
                      type="submit"
                      disabled={!newBlockNetName.trim()}
                      className="px-2.5 py-1 rounded bg-[#C8E1FF] hover:bg-[#B4D4FC] text-[#153363] dark:bg-cyan-600 dark:hover:bg-cyan-500 dark:text-slate-950 font-semibold text-[11px] disabled:opacity-40"
                    >
                      Create
                    </button>
                  </form>
                )}
              </div>
            )}

            {selectedTraceIds.length > 0 && (
              <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    BATCH TRACK WIDTH ({selectedTraceIds.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={1}
                      max={24}
                      step={0.5}
                      value={batchTraceWidth}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (Number.isFinite(raw)) {
                          setBatchTraceWidth(Math.max(1, Math.min(24, raw)));
                        }
                      }}
                      className="w-14 px-1.5 py-0.5 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-right text-[#1E293B] dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => onBatchUpdateBlockTracesWidth(batchTraceWidth)}
                      className="px-2 py-0.5 rounded bg-[#E6F0FF] dark:bg-cyan-500/20 border border-[#A9C9FF] dark:border-cyan-500/40 text-[#234EA3] dark:text-cyan-300 text-[10px] font-semibold"
                    >
                      Apply
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[2, 3.5, 6, 10].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setBatchTraceWidth(val);
                        onBatchUpdateBlockTracesWidth(val);
                      }}
                      className="px-1.5 py-1 rounded text-[10px] font-mono bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] text-[#475569] dark:text-slate-300 hover:border-[#A9C9FF] dark:hover:border-cyan-500/40"
                    >
                      {val}u
                    </button>
                  ))}
                </div>
              </div>
            )}

            {selectedViaIds.length > 0 && (
              <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    BATCH VIA DIAMETER ({selectedViaIds.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={6}
                      max={80}
                      value={batchViaDiameter}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (Number.isFinite(raw)) {
                          setBatchViaDiameter(Math.max(6, Math.min(80, raw)));
                        }
                      }}
                      className="w-14 px-1.5 py-0.5 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-right text-[#1E293B] dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => onBatchUpdateBlockViasDiameter(batchViaDiameter)}
                      className="px-2 py-0.5 rounded bg-[#E6F0FF] dark:bg-cyan-500/20 border border-[#A9C9FF] dark:border-cyan-500/40 text-[#234EA3] dark:text-cyan-300 text-[10px] font-semibold"
                    >
                      Apply
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[14, DEFAULT_VIA_DIAMETER, 36, 50].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => {
                        setBatchViaDiameter(val);
                        onBatchUpdateBlockViasDiameter(val);
                      }}
                      className="px-1.5 py-1 rounded text-[10px] font-mono bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] text-[#475569] dark:text-slate-300 hover:border-[#A9C9FF] dark:hover:border-cyan-500/40"
                    >
                      Ø{val}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => onBatchSetBlockViasVisibility(true)}
                    className="flex items-center justify-center gap-1 px-2 py-1 rounded bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] text-[11px] text-[#1E293B] dark:text-slate-200 hover:border-[#A9C9FF]"
                  >
                    <Eye className="w-3 h-3" />
                    <span>Show Vias</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onBatchSetBlockViasVisibility(false)}
                    className="flex items-center justify-center gap-1 px-2 py-1 rounded bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] text-[11px] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B]"
                  >
                    <EyeOff className="w-3 h-3" />
                    <span>Hide Vias</span>
                  </button>
                </div>
              </div>
            )}

            {selectedComponentIds.length > 0 && (
              <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    SELECTED PARTS ({selectedComponentIds.length})
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onBatchSetBlockPartsVisibility(true)}
                      className="px-1.5 py-0.5 rounded bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] text-[10px] text-[#1E293B] dark:text-slate-200 flex items-center gap-1"
                    >
                      <Eye className="w-2.5 h-2.5" />
                      <span>Show</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onBatchSetBlockPartsVisibility(false)}
                      className="px-1.5 py-0.5 rounded bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] text-[10px] text-[#64748B] dark:text-slate-400 flex items-center gap-1"
                    >
                      <EyeOff className="w-2.5 h-2.5" />
                      <span>Hide</span>
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1">
                  {components
                    .filter((c) => selectedComponentIds.includes(c.id))
                    .map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => onSelectComponent(c.id)}
                        className="px-2 py-0.5 rounded bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#5B8DEF] dark:hover:border-cyan-500/50 text-[11px] font-mono text-[#234EA3] dark:text-cyan-300"
                        title={`Inspect ${c.designator} (${c.partNumber})`}
                      >
                        {c.designator}
                      </button>
                    ))}
                </div>
              </div>
            )}
          </div>
        ) : selectedComponent ? (
          <div className="p-3.5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectComponent(null)}
                  className="text-[11px] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200"
                >
                  All Parts
                </button>
                <span className="text-[#CBD5E7] dark:text-slate-600 text-xs">/</span>
                <span className="font-mono text-xs font-semibold text-[#234EA3] dark:text-cyan-300 truncate">
                  {selectedComponent.designator}
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onToggleComponentVisibility(selectedComponent.id)}
                  title={
                    selectedComponent.visible === false
                      ? 'Show component overlay'
                      : 'Hide component overlay'
                  }
                  className="p-1.5 rounded-md text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937]"
                >
                  {selectedComponent.visible === false ? (
                    <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  disabled={isIdentifyingRegion}
                  onClick={() => onIdentifySelectedComponent(selectedComponent)}
                  title="Crop & re-identify this component with Gemini Vision"
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#E6F0FF] dark:bg-cyan-500/15 border border-[#BBD4FC] dark:border-cyan-500/40 hover:bg-[#D5E6FF] dark:hover:bg-cyan-500/25 text-[11px] font-medium text-[#234EA3] dark:text-cyan-300 disabled:opacity-40"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{isIdentifyingRegion ? 'Identifying...' : 'AI Identify'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => onDeleteComponent(selectedComponent.id)}
                  title="Remove component"
                  className="p-1.5 rounded-md text-[#64748B] dark:text-slate-400 hover:text-[#E11D48] dark:hover:text-rose-400 hover:bg-[#FFE8EE] dark:hover:bg-[#1F2937]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Editable Metadata Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Designator
                </label>
                <input
                  type="text"
                  value={selectedComponent.designator}
                  onChange={(e) =>
                    onUpdateComponent(selectedComponent.id, {
                      designator: e.target.value,
                    })
                  }
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Package
                </label>
                <input
                  type="text"
                  value={selectedComponent.package}
                  onChange={(e) =>
                    onUpdateComponent(selectedComponent.id, {
                      package: e.target.value,
                    })
                  }
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="col-span-2 space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Part Number / Value
                </label>
                <input
                  type="text"
                  value={selectedComponent.partNumber}
                  onChange={(e) =>
                    onUpdateComponent(selectedComponent.id, {
                      partNumber: e.target.value,
                    })
                  }
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Top Marking
                </label>
                <input
                  type="text"
                  value={selectedComponent.topMarking}
                  onChange={(e) =>
                    onUpdateComponent(selectedComponent.id, {
                      topMarking: e.target.value,
                    })
                  }
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Category
                </label>
                <select
                  value={selectedComponent.category}
                  onChange={(e) =>
                    onUpdateComponent(selectedComponent.id, {
                      category: e.target.value as ComponentCategory,
                    })
                  }
                  className="w-full px-2 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs text-[#1E293B] dark:text-slate-200 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                >
                  {CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Box Geometry & Designator Label Controls */}
            <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                  BOX & LABEL GEOMETRY
                </span>
                {selectedComponent.labelOffset && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateComponent(selectedComponent.id, { labelOffset: undefined })
                    }
                    className="flex items-center gap-1 text-[10px] text-[#2E5AAC] dark:text-cyan-400 hover:underline"
                    title="Reset Designator label position above component box"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>Reset Label</span>
                  </button>
                )}
              </div>

              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { label: 'X', key: 'x' as const, min: 0 },
                  { label: 'Y', key: 'y' as const, min: 0 },
                  { label: 'W', key: 'width' as const, min: 12 },
                  { label: 'H', key: 'height' as const, min: 12 },
                ].map((field) => (
                  <div key={field.key} className="space-y-0.5">
                    <label className="block text-[9.5px] font-mono text-[#64748B] dark:text-slate-500">
                      {field.label}
                    </label>
                    <input
                      type="number"
                      min={field.min}
                      value={Math.round(selectedComponent.bbox[field.key])}
                      onChange={(e) => {
                        const raw = Number(e.target.value);
                        if (!Number.isFinite(raw)) return;
                        onUpdateComponent(selectedComponent.id, {
                          bbox: {
                            ...selectedComponent.bbox,
                            [field.key]: Math.max(field.min, raw),
                          },
                        });
                      }}
                      className="w-full px-1.5 py-0.5 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-[11px] font-mono text-[#1E293B] dark:text-slate-200 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                    />
                  </div>
                ))}
              </div>
              <p className="text-[10px] text-[#64748B] dark:text-slate-400">
                Drag corners/edges to resize · Drag box, pins, or designator tag to move
              </p>
            </div>

            {/* Datasheet Summary */}
            <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                <span>DATASHEET SUMMARY</span>
                <span>
                  {selectedComponent.side.toUpperCase()} ·{' '}
                  {Math.round(selectedComponent.confidence * 100)}% conf
                </span>
              </div>
              <p className="text-xs text-[#334155] dark:text-slate-300 leading-relaxed">
                {selectedComponent.datasheetSummary || 'No datasheet summary available.'}
              </p>
            </div>

            {/* Interactive Pinout Table */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                    Pinout Table
                  </span>
                  <span className="ml-1.5 text-[11px] font-mono text-[#64748B] dark:text-slate-400">
                    ({selectedComponent.pins.length})
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onTogglePlacePinMode(selectedComponent.id)}
                    title="Click directly on PCB pad to add a missing pin"
                    className={`flex items-center gap-1 px-2 py-1 rounded text-[10.5px] font-medium border transition-colors ${
                      placingPinForComponentId === selectedComponent.id
                        ? 'bg-[#FEF3D6] dark:bg-amber-500/20 border-[#F6D58E] dark:border-amber-500/50 text-[#92400E] dark:text-amber-300'
                        : 'bg-[#F3F6FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#334155] dark:text-slate-300 hover:border-[#A9C9FF] dark:hover:border-cyan-500/50'
                    }`}
                  >
                    <Crosshair className="w-3 h-3" />
                    <span>
                      {placingPinForComponentId === selectedComponent.id ? 'Click Pad...' : 'Place Pin'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onAddComponentPin(selectedComponent.id)}
                    title="Add a new pin to this component"
                    className="flex items-center gap-1 px-2 py-1 rounded bg-[#E6F0FF] hover:bg-[#D5E6FF] border border-[#BBD4FC] text-[#234EA3] dark:bg-cyan-500/15 dark:hover:bg-cyan-500/25 dark:border-cyan-500/40 dark:text-cyan-300 text-[10.5px] font-semibold transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Pin</span>
                  </button>
                </div>
              </div>

              {selectedPinId && (() => {
                const activePin = selectedComponent.pins.find((p) => p.id === selectedPinId);
                if (!activePin) return null;
                return (
                  <div className="p-2 bg-[#E6F0FF]/70 dark:bg-cyan-500/10 border border-[#A9C9FF] dark:border-cyan-500/35 rounded-md space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[10px] font-mono">
                      <span className="font-semibold text-[#234EA3] dark:text-cyan-300 truncate">
                        Pin {activePin.pinNumber} ({activePin.pinName})
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={selectedComponent.pins.length <= 1}
                          onClick={() => onDeleteComponentPin(selectedComponent.id, activePin.id)}
                          title={
                            selectedComponent.pins.length <= 1
                              ? 'Component must keep at least 1 pin'
                              : `Remove Pin ${activePin.pinNumber}`
                          }
                          className="flex items-center gap-0.5 text-[#9F1239] dark:text-rose-400 hover:underline disabled:opacity-35 disabled:no-underline"
                        >
                          <Trash2 className="w-2.5 h-2.5" />
                          <span>Remove</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectPin(null)}
                          className="text-[#64748B] dark:text-slate-400 hover:underline"
                        >
                          Done
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex items-center gap-1.5">
                        <label className="text-[10px] font-mono text-[#64748B] dark:text-slate-400 shrink-0">
                          Pin #
                        </label>
                        <input
                          type="text"
                          value={activePin.pinNumber}
                          onChange={(e) =>
                            onUpdateComponentPin(selectedComponent.id, activePin.id, {
                              pinNumber: e.target.value,
                            })
                          }
                          className="w-full px-1.5 py-0.5 bg-white dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-[11px] font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <label className="text-[10px] font-mono text-[#64748B] dark:text-slate-400 shrink-0">
                          Name
                        </label>
                        <input
                          type="text"
                          value={activePin.pinName}
                          onChange={(e) =>
                            onUpdateComponentPin(selectedComponent.id, activePin.id, {
                              pinName: e.target.value,
                            })
                          }
                          className="w-full px-1.5 py-0.5 bg-white dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-[11px] font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="flex items-center gap-1.5">
                        <label className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                          X
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={Math.round(activePin.x)}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (Number.isFinite(val)) {
                              onMoveComponentPin(selectedComponent.id, activePin.id, val, activePin.y);
                            }
                          }}
                          className="w-full px-1.5 py-0.5 bg-white dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-[11px] font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <label className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                          Y
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={Math.round(activePin.y)}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            if (Number.isFinite(val)) {
                              onMoveComponentPin(selectedComponent.id, activePin.id, activePin.x, val);
                            }
                          }}
                          className="w-full px-1.5 py-0.5 bg-white dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-[11px] font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                        />
                      </div>
                    </div>

                    <label className="flex items-center gap-1.5 text-[10.5px] text-[#334155] dark:text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={Boolean(activePin.isThroughHole)}
                        onChange={(e) =>
                          onUpdateComponentPin(selectedComponent.id, activePin.id, {
                            isThroughHole: e.target.checked,
                          })
                        }
                        className="rounded border-[#CBD5E7] dark:border-[#374151] accent-[#2E5AAC] dark:accent-cyan-500"
                      />
                      <span>Through-Hole Pin (auto-sync Bottom Via)</span>
                    </label>
                  </div>
                );
              })()}

              <div className="border border-[#DCE3F0] dark:border-[#1F2937] rounded-md overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-[#F2F5FC] dark:bg-[#0B0F17] border-b border-[#DCE3F0] dark:border-[#1F2937] text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      <th className="py-1.5 px-2">Pin</th>
                      <th className="py-1.5 px-2">Signal</th>
                      <th className="py-1.5 px-2">Assigned Net</th>
                      <th className="py-1.5 px-1.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E9EDF6] dark:divide-[#1F2937]/70 text-xs">
                    {selectedComponent.pins.map((pin) => {
                      const assignedNet = nets.find((n) => n.id === pin.netId);
                      const isRowSelected = selectedPinId === pin.id;
                      return (
                        <tr
                          key={pin.id}
                          onClick={() => onSelectPin(pin.id)}
                          className={`cursor-pointer transition-colors ${
                            isRowSelected
                              ? 'bg-[#E6F0FF]/70 dark:bg-cyan-500/15'
                              : 'hover:bg-[#F3F6FC] dark:hover:bg-[#161F30]'
                          }`}
                        >
                          <td className="py-1.5 px-2 font-mono text-[#475569] dark:text-slate-300">
                            {pin.pinNumber}
                          </td>
                          <td className="py-1.5 px-2 font-mono text-[#1E293B] dark:text-slate-100">
                            <div>{pin.pinName}</div>
                            <div className="text-[9.5px] text-[#64748B] dark:text-slate-500">
                              ({Math.round(pin.x)}, {Math.round(pin.y)})
                            </div>
                          </td>
                          <td
                            className="py-1 px-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <select
                              value={pin.netId || ''}
                              onChange={(e) =>
                                onAssignPinNet(
                                  selectedComponent.id,
                                  pin.id,
                                  e.target.value || null
                                )
                              }
                              style={{
                                color: assignedNet ? assignedNet.color : '#64748B',
                              }}
                              className="w-full bg-white dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded px-1.5 py-0.5 text-[11px] font-mono focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                            >
                              <option value="" className="text-slate-400">
                                Unassigned
                              </option>
                              {nets.map((n) => (
                                <option
                                  key={n.id}
                                  value={n.id}
                                  style={{ color: n.color }}
                                >
                                  {n.name}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td
                            className="py-1 px-1.5 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center justify-end gap-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  onStartRouteFromPin(selectedComponent.id, pin)
                                }
                                title={`Start tracing from ${selectedComponent.designator}.${pin.pinNumber}`}
                                className="p-1 rounded text-[#2E5AAC] dark:text-cyan-400 hover:bg-[#E6F0FF] dark:hover:bg-cyan-500/15"
                              >
                                <Spline className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={selectedComponent.pins.length <= 1}
                                onClick={() =>
                                  onDeleteComponentPin(selectedComponent.id, pin.id)
                                }
                                title={
                                  selectedComponent.pins.length <= 1
                                    ? 'Component must keep at least 1 pin'
                                    : `Remove Pin ${pin.pinNumber}`
                                }
                                className="p-1 rounded text-[#64748B] dark:text-slate-400 hover:text-[#E11D48] dark:hover:text-rose-400 hover:bg-[#FFE8EE] dark:hover:bg-rose-500/15 disabled:opacity-30 disabled:pointer-events-none"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : selectedVia ? (
          /* Selected Via Properties */
          <div className="p-3.5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectVia(null)}
                  className="text-[11px] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200"
                >
                  All Parts
                </button>
                <span className="text-[#CBD5E7] dark:text-slate-600 text-xs">/</span>
                <span className="font-mono text-xs font-semibold text-[#234EA3] dark:text-cyan-300 truncate flex items-center gap-1">
                  <CircleDot className="w-3.5 h-3.5" />
                  <span>{selectedVia.label || 'VIA'}</span>
                </span>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onToggleViaVisibility(selectedVia.id)}
                  title={selectedVia.visible === false ? 'Show via' : 'Hide via'}
                  className="p-1.5 rounded-md text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937]"
                >
                  {selectedVia.visible === false ? (
                    <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                  ) : (
                    <Eye className="w-3.5 h-3.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onDeleteVia(selectedVia.id)}
                  title="Remove Via (Delete)"
                  className="flex items-center gap-1 px-2 py-1 rounded-md text-[#9F1239] dark:text-rose-300 bg-[#FFE8EE] dark:bg-rose-500/15 border border-[#F8BBD0] dark:border-rose-500/40 hover:bg-[#FFD6E0] dark:hover:bg-rose-500/25 text-[11px] font-medium"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Via Label
                </label>
                <input
                  type="text"
                  value={selectedVia.label || ''}
                  onChange={(e) =>
                    onUpdateVia(selectedVia.id, { label: e.target.value })
                  }
                  placeholder="V1"
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Diameter (px) · r = {(selectedVia.diameter / 2).toFixed(1)}px
                </label>
                <input
                  type="number"
                  min={6}
                  max={80}
                  value={Math.round(selectedVia.diameter)}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val)) {
                      onUpdateVia(selectedVia.id, {
                        diameter: Math.max(6, Math.min(80, val)),
                      });
                    }
                  }}
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="col-span-2 grid grid-cols-4 gap-1">
                {[
                  { label: '14px', val: 14 },
                  { label: '25 (Default)', val: DEFAULT_VIA_DIAMETER },
                  { label: '36px', val: 36 },
                  { label: '50px', val: 50 },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    onClick={() => onUpdateVia(selectedVia.id, { diameter: preset.val })}
                    className={`px-1 py-1 rounded text-[10px] font-mono border transition-colors ${
                      Math.round(selectedVia.diameter) === preset.val
                        ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 border-[#A9C9FF] dark:border-cyan-500/50 text-[#234EA3] dark:text-cyan-300 font-semibold'
                        : 'bg-white dark:bg-[#111827] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="col-span-2 space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Assigned Net
                </label>
                <select
                  value={selectedVia.netId}
                  onChange={(e) =>
                    onUpdateVia(selectedVia.id, { netId: e.target.value })
                  }
                  className="w-full px-2 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-200 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                >
                  {nets.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  X Position (px)
                </label>
                <input
                  type="number"
                  value={Math.round(selectedVia.x)}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val)) onUpdateVia(selectedVia.id, { x: val });
                  }}
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-[#64748B] dark:text-slate-400">
                  Y Position (px)
                </label>
                <input
                  type="number"
                  value={Math.round(selectedVia.y)}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (Number.isFinite(val)) onUpdateVia(selectedVia.id, { y: val });
                  }}
                  className="w-full px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                />
              </div>
            </div>

            <p className="text-[11px] text-[#64748B] dark:text-slate-400 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md p-2.5">
              Drag the via directly on the PCB canvas to relocate it, or press{' '}
              <kbd className="px-1 bg-white dark:bg-[#111827] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">
                Del
              </kbd>{' '}
              to remove it.
            </p>
          </div>
        ) : selectedTrace ? (
          /* Selected Wire / Trace Properties */
          (() => {
            const wireNet = nets.find((n) => n.id === selectedTrace.netId);
            const widthVal = Number((selectedTrace.width || 3.5).toFixed(1));
            let wireLen = 0;
            for (let i = 0; i < selectedTrace.points.length - 1; i++) {
              wireLen += Math.hypot(
                selectedTrace.points[i + 1].x - selectedTrace.points[i].x,
                selectedTrace.points[i + 1].y - selectedTrace.points[i].y
              );
            }
            const firstPt = selectedTrace.points[0];
            const lastPt = selectedTrace.points[selectedTrace.points.length - 1];

            return (
              <div className="p-3.5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectTrace(null)}
                      className="text-[11px] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200"
                    >
                      All Parts
                    </button>
                    <span className="text-[#CBD5E7] dark:text-slate-600 text-xs">/</span>
                    <span className="font-mono text-xs font-semibold text-[#234EA3] dark:text-cyan-300 truncate flex items-center gap-1.5">
                      <Spline className="w-3.5 h-3.5 shrink-0" />
                      <span>Wire · {selectedTrace.side.toUpperCase()}</span>
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={() => onDeleteTrace(selectedTrace.id)}
                    title="Remove Wire (Delete)"
                    className="flex items-center gap-1 px-2 py-1 rounded-md text-[#9F1239] dark:text-rose-300 bg-[#FFE8EE] dark:bg-rose-500/15 border border-[#F8BBD0] dark:border-rose-500/40 hover:bg-[#FFD6E0] dark:hover:bg-rose-500/25 text-[11px] font-medium"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Remove</span>
                  </button>
                </div>

                {/* Assigned Net Change */}
                <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      ASSIGNED NET
                    </span>
                    <button
                      type="button"
                      onClick={() => setCreatingTraceNet((v) => !v)}
                      className="flex items-center gap-1 text-[10px] font-medium text-[#2E5AAC] dark:text-cyan-400 hover:underline"
                    >
                      <Plus className="w-2.5 h-2.5" />
                      <span>{creatingTraceNet ? 'Cancel' : 'New Net'}</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className="w-3 h-3 rounded-sm shrink-0 border border-black/10 dark:border-white/15"
                      style={{ backgroundColor: wireNet?.color || '#06B6D4' }}
                    />
                    <select
                      value={selectedTrace.netId}
                      onChange={(e) =>
                        onUpdateTrace(selectedTrace.id, { netId: e.target.value })
                      }
                      className="flex-1 px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                    >
                      {nets.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {creatingTraceNet && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const cleaned = newTraceNetName
                          .trim()
                          .toUpperCase()
                          .replace(/\s+/g, '_');
                        if (!cleaned) return;
                        onCreateNetForTrace(selectedTrace.id, cleaned);
                        setNewTraceNetName('');
                        setCreatingTraceNet(false);
                      }}
                      className="flex gap-1.5 pt-1"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={newTraceNetName}
                        onChange={(e) => setNewTraceNetName(e.target.value)}
                        placeholder="e.g. VCC_5V or GND"
                        className="flex-1 px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                      />
                      <button
                        type="submit"
                        disabled={!newTraceNetName.trim()}
                        className="px-2.5 py-1 rounded bg-[#C8E1FF] hover:bg-[#B4D4FC] text-[#153363] dark:bg-cyan-600 dark:hover:bg-cyan-500 dark:text-slate-950 font-semibold text-[11px] disabled:opacity-40"
                      >
                        Assign
                      </button>
                    </form>
                  )}
                </div>

                {/* Track Width Adjustment */}
                <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      TRACK WIDTH
                    </span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={1}
                        max={24}
                        step={0.5}
                        value={widthVal}
                        onChange={(e) => {
                          const raw = Number(e.target.value);
                          if (Number.isFinite(raw)) {
                            onUpdateTrace(selectedTrace.id, {
                              width: Math.max(1, Math.min(24, raw)),
                            });
                          }
                        }}
                        className="w-16 px-1.5 py-0.5 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-right text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                      />
                      <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-500">
                        unit
                      </span>
                    </div>
                  </div>

                  <input
                    type="range"
                    min={1}
                    max={20}
                    step={0.5}
                    value={Math.min(20, Math.max(1, widthVal))}
                    onChange={(e) =>
                      onUpdateTrace(selectedTrace.id, { width: Number(e.target.value) })
                    }
                    className="w-full engineering-slider"
                  />

                  <div className="grid grid-cols-4 gap-1">
                    {[
                      { label: 'Thin 2', val: 2 },
                      { label: 'Std 3.5', val: 3.5 },
                      { label: 'Med 6', val: 6 },
                      { label: 'Pwr 10', val: 10 },
                    ].map((preset) => (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() =>
                          onUpdateTrace(selectedTrace.id, { width: preset.val })
                        }
                        className={`px-1.5 py-1 rounded text-[10px] font-mono border transition-colors ${
                          Math.abs(widthVal - preset.val) < 0.25
                            ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 border-[#A9C9FF] dark:border-cyan-500/50 text-[#234EA3] dark:text-cyan-300 font-semibold'
                            : 'bg-white dark:bg-[#111827] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => onApplyTraceWidthToNet(selectedTrace.netId, widthVal)}
                    className="w-full py-1 px-2 rounded bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#A9C9FF] dark:hover:border-cyan-500/40 text-[11px] text-[#2E5AAC] dark:text-cyan-300 font-medium transition-colors"
                  >
                    Apply width {widthVal} to all wires in {wireNet?.name || 'net'}
                  </button>
                </div>

                {/* Layer & Wire Geometry */}
                <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      COPPER LAYER
                    </span>
                    <div className="flex items-center gap-1">
                      {(['top', 'bottom'] as BoardSide[]).map((layerOption) => (
                        <button
                          key={layerOption}
                          type="button"
                          onClick={() =>
                            onUpdateTrace(selectedTrace.id, { side: layerOption })
                          }
                          className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase border transition-colors ${
                            selectedTrace.side === layerOption
                              ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 border-[#A9C9FF] dark:border-cyan-500/50 text-[#234EA3] dark:text-cyan-300 font-semibold'
                              : 'bg-white dark:bg-[#111827] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400'
                          }`}
                        >
                          {layerOption}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#E2E7F2] dark:border-[#1F2937] text-[10px] font-mono text-[#475569] dark:text-slate-400">
                    <div>
                      <span className="text-[#94A3B8] dark:text-slate-500">Vertices: </span>
                      <span className="text-[#1E293B] dark:text-slate-200">
                        {selectedTrace.points.length}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#94A3B8] dark:text-slate-500">Length: </span>
                      <span className="text-[#1E293B] dark:text-slate-200">
                        {Math.round(wireLen)} px
                      </span>
                    </div>
                    {firstPt && lastPt && (
                      <div className="col-span-2 text-[9.5px] text-[#64748B] dark:text-slate-500">
                        ({Math.round(firstPt.x)}, {Math.round(firstPt.y)}) → ({Math.round(lastPt.x)},{' '}
                        {Math.round(lastPt.y)})
                      </div>
                    )}
                  </div>
                </div>

                <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                  Press{' '}
                  <kbd className="px-1 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">
                    Del
                  </kbd>{' '}
                  to delete this wire segment.
                </p>
              </div>
            );
          })()
        ) : selectedZone ? (
          /* Selected Ground Plane / Copper Zone Properties & Via Collision Matrix */
          (() => {
            const zoneNet = nets.find((n) => n.id === selectedZone.netId);
            const collisions = inspectCopperZoneCollisions(selectedZone, components, vias);
            const connectedCount = collisions.filter((c) => c.status === 'connected').length;
            const isolatedCount = collisions.length - connectedCount;

            return (
              <div className="p-3.5 space-y-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => onSelectZone(null)}
                      className="text-[11px] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200"
                    >
                      All Parts
                    </button>
                    <span className="text-[#CBD5E7] dark:text-slate-600 text-xs">/</span>
                    <span className="font-mono text-xs font-semibold text-[#047857] dark:text-emerald-300 truncate flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {selectedZone.label || zoneNet?.name || 'COPPER ZONE'} ·{' '}
                        {selectedZone.side.toUpperCase()}
                      </span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onToggleZoneVisibility(selectedZone.id)}
                      title={selectedZone.visible === false ? 'Show copper zone' : 'Hide copper zone'}
                      className="p-1.5 rounded-md text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937]"
                    >
                      {selectedZone.visible === false ? (
                        <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteZone(selectedZone.id)}
                      title="Delete Copper Zone (Del)"
                      className="flex items-center gap-1 px-2 py-1 rounded-md text-[#9F1239] dark:text-rose-300 bg-[#FFE8EE] dark:bg-rose-500/15 border border-[#F8BBD0] dark:border-rose-500/40 hover:bg-[#FFD6E0] dark:hover:bg-rose-500/25 text-[11px] font-medium"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>

                {/* Assigned Net */}
                <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      ASSIGNED POUR NET
                    </span>
                    <button
                      type="button"
                      onClick={() => setCreatingZoneNet((v) => !v)}
                      className="flex items-center gap-1 text-[10px] font-medium text-[#2E5AAC] dark:text-cyan-400 hover:underline"
                    >
                      <Plus className="w-2.5 h-2.5" />
                      <span>{creatingZoneNet ? 'Cancel' : 'New Net'}</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className="w-3 h-3 rounded-sm shrink-0 border border-black/10 dark:border-white/15"
                      style={{ backgroundColor: zoneNet?.color || '#10B981' }}
                    />
                    <select
                      value={selectedZone.netId}
                      onChange={(e) =>
                        onUpdateZone(selectedZone.id, { netId: e.target.value })
                      }
                      className="flex-1 px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                    >
                      {nets.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {creatingZoneNet && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const cleaned = newZoneNetName
                          .trim()
                          .toUpperCase()
                          .replace(/\s+/g, '_');
                        if (!cleaned) return;
                        onCreateNetForZone(selectedZone.id, cleaned);
                        setNewZoneNetName('');
                        setCreatingZoneNet(false);
                      }}
                      className="flex gap-1.5 pt-1"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={newZoneNetName}
                        onChange={(e) => setNewZoneNetName(e.target.value)}
                        placeholder="e.g. GND or AGND"
                        className="flex-1 px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                      />
                      <button
                        type="submit"
                        disabled={!newZoneNetName.trim()}
                        className="px-2.5 py-1 rounded bg-[#D7F5EA] hover:bg-[#C3EEDF] text-[#145D47] dark:bg-emerald-600 dark:hover:bg-emerald-500 dark:text-slate-950 font-semibold text-[11px] disabled:opacity-40"
                      >
                        Assign
                      </button>
                    </form>
                  )}
                </div>

                {/* Zone Layer, Label & Polygon Summary */}
                <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2.5">
                  <div className="space-y-1">
                    <label className="block text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      ZONE LABEL
                    </label>
                    <input
                      type="text"
                      value={selectedZone.label || ''}
                      onChange={(e) =>
                        onUpdateZone(selectedZone.id, { label: e.target.value })
                      }
                      placeholder="GND POUR"
                      className="w-full px-2 py-1 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded text-xs font-mono text-[#1E293B] dark:text-slate-100 focus:outline-none focus:border-[#5B8DEF] dark:focus:border-cyan-500"
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                      COPPER LAYER
                    </span>
                    <div className="flex items-center gap-1">
                      {(['top', 'bottom'] as BoardSide[]).map((layerOption) => (
                        <button
                          key={layerOption}
                          type="button"
                          onClick={() =>
                            onUpdateZone(selectedZone.id, { side: layerOption })
                          }
                          className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase border transition-colors ${
                            selectedZone.side === layerOption
                              ? 'bg-[#D7F5EA] dark:bg-emerald-500/20 border-[#9EE2C9] dark:border-emerald-500/50 text-[#145D47] dark:text-emerald-300 font-semibold'
                              : 'bg-white dark:bg-[#111827] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400'
                          }`}
                        >
                          {layerOption}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1 border-t border-[#E2E7F2] dark:border-[#1F2937] text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    <span>
                      {selectedZone.points.length} vertices · {selectedZone.holes?.length ?? 0} cutouts
                    </span>
                    <span className="uppercase">
                      {selectedZone.detectMode === 'cv_flood' ? '1-Click Flood' : 'Manual Polygon'}
                    </span>
                  </div>
                </div>

                {/* Collided Vias & THT Pins inside this Copper Zone */}
                <div className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[10px] font-mono font-semibold text-[#1E293B] dark:text-slate-200">
                        VIAS & THT PINS IN POUR ({collisions.length})
                      </div>
                      <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                        {connectedCount} connected · {isolatedCount} isolated/clearance
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRescanZoneCollisions(selectedZone.id)}
                      title="Re-scan unassigned vias & pins inside zone and link to pour net"
                      className="flex items-center gap-1 px-2 py-1 rounded bg-[#D7F5EA] hover:bg-[#C3EEDF] border border-[#9EE2C9] text-[#145D47] dark:bg-emerald-500/15 dark:border-emerald-500/40 dark:hover:bg-emerald-500/25 dark:text-emerald-300 text-[10.5px] font-semibold shrink-0"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Re-scan</span>
                    </button>
                  </div>

                  {collisions.length === 0 ? (
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400 py-2 text-center">
                      No vias or component pads overlap this zone polygon. Place a via inside to propagate {zoneNet?.name || 'GND'} across layers.
                    </p>
                  ) : (
                    <div className="space-y-1 max-h-60 overflow-y-auto pr-0.5">
                      {collisions.map((item) => {
                        const itemNet = nets.find((n) => n.id === item.netId);
                        const isConnected = item.status === 'connected';
                        const isConflict = item.status === 'conflict';

                        return (
                          <div
                            key={`${item.kind}_${item.id}`}
                            className="px-2 py-1.5 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#1F2937] rounded flex items-center justify-between gap-2"
                          >
                            <button
                              type="button"
                              onClick={() => {
                                if (item.kind === 'via') onSelectVia(item.id);
                                else if (item.compId) {
                                  onSelectComponent(item.compId);
                                  onSelectPin(item.id);
                                }
                              }}
                              className="min-w-0 flex-1 text-left"
                            >
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`px-1 py-0 rounded text-[9px] font-mono font-semibold ${
                                    item.kind === 'via'
                                      ? 'bg-[#E6F0FF] text-[#234EA3] dark:bg-cyan-500/15 dark:text-cyan-300'
                                      : 'bg-[#FEF3D6] text-[#92400E] dark:bg-amber-500/15 dark:text-amber-300'
                                  }`}
                                >
                                  {item.kind === 'via' ? 'VIA' : 'PIN'}
                                </span>
                                <span className="font-mono text-[11px] font-semibold text-[#1E293B] dark:text-slate-100 truncate">
                                  {item.label}
                                </span>
                              </div>
                              <div className="text-[9.5px] font-mono text-[#64748B] dark:text-slate-400 flex items-center gap-1.5 mt-0.5">
                                <span
                                  className={
                                    isConnected
                                      ? 'text-[#059669] dark:text-emerald-400 font-semibold'
                                      : isConflict
                                        ? 'text-[#D97706] dark:text-amber-400'
                                        : 'text-[#64748B] dark:text-slate-400'
                                  }
                                >
                                  {isConnected
                                    ? `Connected (${zoneNet?.name || 'POUR'})`
                                    : isConflict
                                      ? `Other Net: ${itemNet?.name || 'SIGNAL'}`
                                      : 'Isolated (Clearance)'}
                                </span>
                              </div>
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                onToggleZoneCollisionItem(selectedZone.id, item, !isConnected)
                              }
                              title={
                                isConnected
                                  ? 'Isolate pad/via from this copper zone (clearance gap)'
                                  : `Connect pad/via directly to ${zoneNet?.name || 'zone net'}`
                              }
                              className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold border shrink-0 transition-colors ${
                                isConnected
                                  ? 'bg-[#EFF3FA] hover:bg-[#FFE8EE] border-[#DCE3F0] hover:border-[#F8BBD0] text-[#475569] hover:text-[#9F1239] dark:bg-[#0B0F17] dark:border-[#374151] dark:text-slate-300 dark:hover:text-rose-300 dark:hover:border-rose-500/40'
                                  : 'bg-[#D7F5EA] hover:bg-[#C3EEDF] border-[#9EE2C9] text-[#145D47] dark:bg-emerald-500/15 dark:border-emerald-500/40 dark:hover:bg-emerald-500/25 dark:text-emerald-300'
                              }`}
                            >
                              {isConnected ? (
                                <>
                                  <ShieldOff className="w-3 h-3" />
                                  <span>Isolate</span>
                                </>
                              ) : (
                                <>
                                  <ShieldCheck className="w-3 h-3" />
                                  <span>Connect</span>
                                </>
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()
        ) : (
          /* Component & Via Inventory List when nothing selected */
          <div className="divide-y divide-[#E2E7F2] dark:divide-[#1F2937]">
            <div className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                  Detected Components
                </span>
                <span className="text-[11px] text-[#64748B] dark:text-slate-400">
                  Press <kbd className="px-1 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">C</kbd> to box-identify
                </span>
              </div>

              {components.length === 0 ? (
                <div className="p-4 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md text-center space-y-2">
                  <Cpu className="w-5 h-5 text-[#94A3B8] dark:text-slate-500 mx-auto" />
                  <p className="text-xs text-[#64748B] dark:text-slate-400">
                    No components mapped yet. Run AI Scan Board or drag a box with tool C.
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  {components.map((c) => {
                    const isPartHidden = c.visible === false;
                    return (
                      <div
                        key={c.id}
                        className={`px-2.5 py-2 bg-[#F5F7FC] dark:bg-[#0B0F17] hover:bg-[#EBF1FB] dark:hover:bg-[#161F30] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md flex items-center justify-between gap-2 transition-colors ${
                          isPartHidden ? 'opacity-55' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectComponent(c.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-[#234EA3] dark:text-cyan-300">
                              {c.designator}
                            </span>
                            <span className="font-mono text-xs text-[#1E293B] dark:text-slate-200 truncate">
                              {c.partNumber}
                            </span>
                          </div>
                          <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-500">
                            {c.package} · {c.pins.length} pins · {c.side.toUpperCase()}
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onToggleComponentVisibility(c.id)}
                            title={isPartHidden ? 'Show component' : 'Hide component'}
                            className="p-1 rounded text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 hover:bg-white dark:hover:bg-[#1F2937]"
                          >
                            {isPartHidden ? (
                              <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onSelectComponent(c.id)}
                            className="p-0.5 text-[#94A3B8] dark:text-slate-500"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Through-Hole Vias Management */}
            <div className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                  Through-Hole Vias ({vias.length})
                </span>
                <button
                  type="button"
                  disabled={!hasBoardLoaded}
                  onClick={onActivateAddViaTool}
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#E6F0FF] dark:bg-cyan-500/15 border border-[#BBD4FC] dark:border-cyan-500/40 hover:bg-[#D5E6FF] dark:hover:bg-cyan-500/25 text-[11px] font-medium text-[#234EA3] dark:text-cyan-300 disabled:opacity-40"
                >
                  <Plus className="w-3 h-3" />
                  <span>Add Via (P)</span>
                </button>
              </div>

              {vias.length === 0 ? (
                <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                  No vias placed. Use tool <kbd className="px-1 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">P</kbd> to click-place vias or drag existing vias to relocate.
                </p>
              ) : (
                <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                  {vias.map((v) => {
                    const net = nets.find((n) => n.id === v.netId);
                    const isViaHidden = v.visible === false;
                    return (
                      <div
                        key={v.id}
                        className={`px-2.5 py-1.5 bg-[#F5F7FC] dark:bg-[#0B0F17] hover:bg-[#EBF1FB] dark:hover:bg-[#161F30] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md flex items-center justify-between gap-2 transition-colors ${
                          isViaHidden ? 'opacity-55' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectVia(v.id)}
                          className="flex items-center gap-2 min-w-0 text-left flex-1"
                        >
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{ backgroundColor: net?.color || '#F59E0B' }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-mono font-semibold text-[#1E293B] dark:text-slate-200 truncate">
                              {v.label || 'VIA'} · {net?.name || 'UNASSIGNED'}
                            </div>
                            <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-500">
                              ({Math.round(v.x)}, {Math.round(v.y)}) · Ø{Math.round(v.diameter)}px
                            </div>
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onToggleViaVisibility(v.id)}
                            title={isViaHidden ? 'Show via' : 'Hide via'}
                            className="p-1 rounded text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 hover:bg-white dark:hover:bg-[#1F2937]"
                          >
                            {isViaHidden ? (
                              <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteVia(v.id)}
                            title="Remove Via"
                            className="p-1 rounded text-[#64748B] dark:text-slate-400 hover:text-[#E11D48] dark:hover:text-rose-400 hover:bg-[#FFE8EE] dark:hover:bg-[#1F2937] shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Copper Zones / Ground Planes Inventory */}
            <div className="p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                  Copper Zones / Planes ({zones.length})
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={!hasBoardLoaded}
                    onClick={onActivateDrawZoneTool}
                    title="Draw a manual polygon copper zone / ground pour (G)"
                    className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#D7F5EA] dark:bg-emerald-500/15 border border-[#9EE2C9] dark:border-emerald-500/40 hover:bg-[#C3EEDF] dark:hover:bg-emerald-500/25 text-[10.5px] font-medium text-[#145D47] dark:text-emerald-300 disabled:opacity-40"
                  >
                    <Layers className="w-3 h-3" />
                    <span>Draw (G)</span>
                  </button>
                  <button
                    type="button"
                    disabled={!hasBoardLoaded}
                    onClick={onActivateDetectZoneTool}
                    title="1-click auto-detect copper ground pour plate from PCB image (D)"
                    className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#E6F0FF] dark:bg-cyan-500/15 border border-[#BBD4FC] dark:border-cyan-500/40 hover:bg-[#D5E6FF] dark:hover:bg-cyan-500/25 text-[10.5px] font-medium text-[#234EA3] dark:text-cyan-300 disabled:opacity-40"
                  >
                    <PaintBucket className="w-3 h-3" />
                    <span>Detect (D)</span>
                  </button>
                </div>
              </div>

              {zones.length === 0 ? (
                <p className="text-[11px] text-[#64748B] dark:text-slate-400">
                  No copper ground planes defined. Press{' '}
                  <kbd className="px-1 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">
                    D
                  </kbd>{' '}
                  to 1-click auto-detect a copper plate or{' '}
                  <kbd className="px-1 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">
                    G
                  </kbd>{' '}
                  to draw one.
                </p>
              ) : (
                <div className="space-y-1 max-h-48 overflow-y-auto pr-0.5">
                  {zones.map((z) => {
                    const net = nets.find((n) => n.id === z.netId);
                    const isZoneHidden = z.visible === false;
                    const linkedCount = inspectCopperZoneCollisions(z, components, vias).filter(
                      (c) => c.status === 'connected'
                    ).length;

                    return (
                      <div
                        key={z.id}
                        className={`px-2.5 py-1.5 bg-[#F5F7FC] dark:bg-[#0B0F17] hover:bg-[#EBF1FB] dark:hover:bg-[#161F30] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md flex items-center justify-between gap-2 transition-colors ${
                          isZoneHidden ? 'opacity-55' : ''
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectZone(z.id)}
                          className="flex items-center gap-2 min-w-0 text-left flex-1"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-sm shrink-0 border border-black/10 dark:border-white/20"
                            style={{ backgroundColor: net?.color || '#10B981' }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-mono font-semibold text-[#1E293B] dark:text-slate-200 truncate">
                              {z.label || net?.name || 'COPPER POUR'} · {z.side.toUpperCase()}
                            </div>
                            <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-500">
                              {net?.name || 'UNASSIGNED'} · {z.points.length}pts · {linkedCount} linked
                            </div>
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => onToggleZoneVisibility(z.id)}
                            title={isZoneHidden ? 'Show zone' : 'Hide zone'}
                            className="p-1 rounded text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 hover:bg-white dark:hover:bg-[#1F2937]"
                          >
                            {isZoneHidden ? (
                              <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                            ) : (
                              <Eye className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteZone(z.id)}
                            title="Delete Zone"
                            className="p-1 rounded text-[#64748B] dark:text-slate-400 hover:text-[#E11D48] dark:hover:text-rose-400 hover:bg-[#FFE8EE] dark:hover:bg-[#1F2937] shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* AI Circuit & Netlist Auditor Results */}
        {auditReport && (
          <div className="p-3.5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                AI Netlist & ERC Audit
              </span>
              <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-500">
                {new Date(auditReport.timestamp).toLocaleTimeString()}
              </span>
            </div>

            <p className="text-xs text-[#334155] dark:text-slate-300 leading-relaxed bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md p-2.5">
              {auditReport.summary}
            </p>

            {/* Suggested Net Renames */}
            {auditReport.netSuggestions.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[#234EA3] dark:text-cyan-300">
                    Suggested Net Names
                  </span>
                  <button
                    type="button"
                    onClick={onApplyAllNetSuggestions}
                    className="text-[11px] text-[#2E5AAC] dark:text-cyan-400 hover:underline font-medium"
                  >
                    Apply All
                  </button>
                </div>

                {auditReport.netSuggestions.map((s) => (
                  <div
                    key={s.netId}
                    className="p-2 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] rounded-md space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-mono">
                        <span className="text-[#64748B] dark:text-slate-400">{s.currentName}</span>
                        <span className="text-[#94A3B8] dark:text-slate-600 mx-1.5">→</span>
                        <span className="text-[#059669] dark:text-emerald-400 font-semibold">
                          {s.suggestedName}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onApplyNetSuggestion(s.netId, s.suggestedName)
                        }
                        className="px-2 py-0.5 rounded bg-[#D7F5EA] dark:bg-emerald-500/15 border border-[#9EE2C9] dark:border-emerald-500/40 text-[#145D47] dark:text-emerald-300 text-[10px] font-medium flex items-center gap-1 hover:bg-[#C3EEDF] dark:hover:bg-emerald-500/25"
                      >
                        <Check className="w-3 h-3" />
                        <span>Apply</span>
                      </button>
                    </div>
                    <p className="text-[11px] text-[#64748B] dark:text-slate-400">{s.reason}</p>
                  </div>
                ))}
              </div>
            )}

            {/* ERC Findings */}
            {auditReport.findings.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[#334155] dark:text-slate-300">
                  ERC Findings ({auditReport.findings.length})
                </span>
                {auditReport.findings.map((f) => {
                  const icon =
                    f.severity === 'error' ? (
                      <AlertCircle className="w-3.5 h-3.5 text-[#E11D48] dark:text-rose-400 shrink-0 mt-0.5" />
                    ) : f.severity === 'warning' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400 shrink-0 mt-0.5" />
                    ) : (
                      <Info className="w-3.5 h-3.5 text-[#2E5AAC] dark:text-cyan-400 shrink-0 mt-0.5" />
                    );

                  return (
                    <div
                      key={f.id}
                      onClick={() => {
                        if (f.affectedComponentId) {
                          onSelectComponent(f.affectedComponentId);
                        }
                      }}
                      className="p-2.5 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#E2E7F2] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600 rounded-md flex items-start gap-2 cursor-pointer transition-colors"
                    >
                      {icon}
                      <div className="space-y-0.5 min-w-0">
                        <div className="text-xs font-medium text-[#1E293B] dark:text-slate-200">
                          {f.title}
                        </div>
                        <p className="text-[11px] text-[#64748B] dark:text-slate-400 leading-relaxed">
                          {f.description}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
};
