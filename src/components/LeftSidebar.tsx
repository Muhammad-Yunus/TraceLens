import React, { useState } from 'react';
import {
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal2,
  Plus,
  RotateCcw,
  Search,
  ChevronDown,
  ChevronRight,
  Check,
  Pencil,
  Trash2,
  ShieldAlert,
  Spline,
  Cpu,
  CircleDot,
  Layers,
} from 'lucide-react';
import {
  BoardVisibilitySettings,
  CopperZone,
  DetectedComponent,
  FiducialPair,
  LayerTransform,
  NetOverlay,
  ToolMode,
  TraceSegment,
  ViaPoint,
} from '../types/pcb';

interface LeftSidebarProps {
  transform: LayerTransform;
  onTransformChange: (next: LayerTransform) => void;
  fiducials: FiducialPair[];
  toolMode: ToolMode;
  fiducialStage: { side: 'top' | 'bottom'; index: number };
  onStartFiducialCalibration: () => void;
  onClearHomography: () => void;
  visibility: BoardVisibilitySettings;
  onVisibilityChange: (next: BoardVisibilitySettings) => void;
  vias: ViaPoint[];
  zones: CopperZone[];
  nets: NetOverlay[];
  components: DetectedComponent[];
  traces: TraceSegment[];
  selectedNetId: string | null;
  onSelectNet: (netId: string | null) => void;
  onHoverNet: (netId: string | null) => void;
  onToggleNetVisibility: (netId: string) => void;
  onSetAllNetsVisible: (visible: boolean) => void;
  onRenameNet: (netId: string, newName: string) => void;
  onAddNet: (name: string) => void;
  onDeleteNet: (netId: string) => void;
  onRunAudit: () => void;
  isAuditing: boolean;
  hasBoardLoaded: boolean;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  transform,
  onTransformChange,
  fiducials,
  toolMode,
  fiducialStage,
  onStartFiducialCalibration,
  onClearHomography,
  visibility,
  onVisibilityChange,
  vias,
  zones,
  nets,
  components,
  traces,
  selectedNetId,
  onSelectNet,
  onHoverNet,
  onToggleNetVisibility,
  onSetAllNetsVisible,
  onRenameNet,
  onAddNet,
  onDeleteNet,
  onRunAudit,
  isAuditing,
  hasBoardLoaded,
}) => {
  const [alignOpen, setAlignOpen] = useState(true);
  const [objectsOpen, setObjectsOpen] = useState(true);
  const [netQuery, setNetQuery] = useState('');
  const [editingNetId, setEditingNetId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [newNetName, setNewNetName] = useState('');

  const visiblePartCount = visibility.showParts
    ? components.filter((c) => c.visible !== false).length
    : 0;
  const visibleViaCount = visibility.showVias
    ? vias.filter((v) => v.visible !== false).length
    : 0;
  const hiddenNetSet = new Set(nets.filter((n) => !n.visible).map((n) => n.id));
  const visibleTraceCount = visibility.showTraces
    ? traces.filter((t) => !hiddenNetSet.has(t.netId)).length
    : 0;
  const visibleZoneCount = visibility.showZones
    ? zones.filter((z) => z.visible !== false && !hiddenNetSet.has(z.netId)).length
    : 0;

  const filteredNets = nets.filter((n) =>
    n.name.toLowerCase().includes(netQuery.trim().toLowerCase())
  );

  const countPinsForNet = (netId: string) =>
    components.reduce(
      (sum, c) => sum + c.pins.filter((p) => p.netId === netId).length,
      0
    );

  const countTracesForNet = (netId: string) =>
    traces.filter((t) => t.netId === netId).length;

  const countZonesForNet = (netId: string) =>
    zones.filter((z) => z.netId === netId).length;

  const commitRename = (netId: string) => {
    const cleaned = editingName.trim().toUpperCase().replace(/\s+/g, '_');
    if (cleaned) {
      onRenameNet(netId, cleaned);
    }
    setEditingNetId(null);
  };

  const handleCreateNet = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newNetName.trim().toUpperCase().replace(/\s+/g, '_');
    if (!cleaned) return;
    onAddNet(cleaned);
    setNewNetName('');
  };

  return (
    <aside className="w-[300px] bg-[#FAFBFD] dark:bg-[#111827] border-r border-[#E2E7F2] dark:border-[#1F2937] flex flex-col shrink-0 overflow-hidden select-none transition-colors duration-150">
      {/* Section 1: Layer Alignment & Calibration */}
      <div className="border-b border-[#E2E7F2] dark:border-[#1F2937]">
        <button
          type="button"
          onClick={() => setAlignOpen((v) => !v)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-[#1E293B] dark:text-slate-200 hover:bg-[#EFF3FA] dark:hover:bg-[#161F30] transition-colors"
        >
          <span>Layer Alignment & Calibration</span>
          {alignOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B] dark:text-slate-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#64748B] dark:text-slate-400" />
          )}
        </button>

        {alignOpen && (
          <div className="px-3.5 pb-3.5 space-y-3">
            {/* Mirror & Reset Row */}
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={!hasBoardLoaded || Boolean(transform.homographyMatrix)}
                title={
                  transform.homographyMatrix
                    ? 'Orientation locked by 4-Point Homography (click Clear below to adjust mirror)'
                    : 'Toggle horizontal mirror on Bottom photo before calibration'
                }
                onClick={() =>
                  onTransformChange({
                    ...transform,
                    mirrorBottomHorizontal: !transform.mirrorBottomHorizontal,
                  })
                }
                className={`flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                  transform.mirrorBottomHorizontal
                    ? 'bg-[#E6F0FF] dark:bg-cyan-500/15 border-[#B6D2FF] dark:border-cyan-500/40 text-[#234EA3] dark:text-cyan-300'
                    : 'bg-[#F3F6FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200'
                } disabled:opacity-40`}
              >
                <FlipHorizontal2 className="w-3.5 h-3.5" />
                <span>Mirror Bottom</span>
              </button>

              <button
                type="button"
                disabled={!hasBoardLoaded}
                onClick={() =>
                  onTransformChange({
                    ...transform,
                    offsetX: 0,
                    offsetY: 0,
                    rotationDeg: 0,
                    scale: 1,
                  })
                }
                title="Reset manual X/Y/Rotation/Scale offsets"
                className="px-2 py-1.5 rounded-md bg-[#F3F6FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] text-xs text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 disabled:opacity-40"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* X-Ray Opacity */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#64748B] dark:text-slate-400">X-Ray Bottom Opacity</span>
                <span className="font-mono text-[#1E293B] dark:text-slate-200">
                  {Math.round(transform.xrayOpacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                disabled={!hasBoardLoaded}
                value={transform.xrayOpacity}
                onChange={(e) =>
                  onTransformChange({ ...transform, xrayOpacity: Number(e.target.value) })
                }
                className="w-full engineering-slider"
              />
            </div>

            {/* Fine Transform Controls */}
            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">X Offset</span>
                  <span className="font-mono text-[#334155] dark:text-slate-300">
                    {transform.offsetX}px
                  </span>
                </div>
                <input
                  type="range"
                  min={-80}
                  max={80}
                  step={0.5}
                  disabled={!hasBoardLoaded}
                  value={transform.offsetX}
                  onChange={(e) =>
                    onTransformChange({ ...transform, offsetX: Number(e.target.value) })
                  }
                  className="w-full engineering-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">Y Offset</span>
                  <span className="font-mono text-[#334155] dark:text-slate-300">
                    {transform.offsetY}px
                  </span>
                </div>
                <input
                  type="range"
                  min={-80}
                  max={80}
                  step={0.5}
                  disabled={!hasBoardLoaded}
                  value={transform.offsetY}
                  onChange={(e) =>
                    onTransformChange({ ...transform, offsetY: Number(e.target.value) })
                  }
                  className="w-full engineering-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">Rotation</span>
                  <span className="font-mono text-[#334155] dark:text-slate-300">
                    {transform.rotationDeg.toFixed(1)}°
                  </span>
                </div>
                <input
                  type="range"
                  min={-15}
                  max={15}
                  step={0.1}
                  disabled={!hasBoardLoaded}
                  value={transform.rotationDeg}
                  onChange={(e) =>
                    onTransformChange({ ...transform, rotationDeg: Number(e.target.value) })
                  }
                  className="w-full engineering-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">Scale</span>
                  <span className="font-mono text-[#334155] dark:text-slate-300">
                    {(transform.scale * 100).toFixed(1)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.85}
                  max={1.15}
                  step={0.002}
                  disabled={!hasBoardLoaded}
                  value={transform.scale}
                  onChange={(e) =>
                    onTransformChange({ ...transform, scale: Number(e.target.value) })
                  }
                  className="w-full engineering-slider"
                />
              </div>
            </div>

            {/* 4-Point Fiducial Alignment */}
            <div className="pt-2 border-t border-[#E2E7F2] dark:border-[#1F2937] space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#334155] dark:text-slate-300">
                  4-Point Fiducial Homography
                </span>
                {transform.homographyMatrix && (
                  <button
                    type="button"
                    onClick={onClearHomography}
                    className="text-[11px] text-[#BE123C] dark:text-rose-400 hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={!hasBoardLoaded}
                onClick={onStartFiducialCalibration}
                className={`w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                  toolMode === 'fiducial'
                    ? 'bg-[#FEF3D6] dark:bg-amber-500/20 border-[#F6D58E] dark:border-amber-500/50 text-[#7A4A0B] dark:text-amber-300'
                    : 'bg-[#F3F6FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#1E293B] dark:text-slate-200 hover:border-[#A9C9FF] dark:hover:border-cyan-500/40'
                } disabled:opacity-40`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>
                  {toolMode === 'fiducial'
                    ? `Click F${fiducialStage.index + 1} on ${fiducialStage.side.toUpperCase()} layer`
                    : '4-Point Fiducial Alignment'}
                </span>
              </button>

              {/* Fiducial Progress Grid */}
              <div className="grid grid-cols-4 gap-1 text-[10px] font-mono">
                {fiducials.map((f, i) => (
                  <div
                    key={f.id}
                    className={`px-1.5 py-1 rounded border text-center ${
                      f.top && f.bottom
                        ? 'bg-[#D7F5EA] dark:bg-emerald-500/10 border-[#9EE2C9] dark:border-emerald-500/30 text-[#145D47] dark:text-emerald-300'
                        : 'bg-[#F3F6FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-500'
                    }`}
                  >
                    F{i + 1} {f.top ? 'T' : '·'}
                    {f.bottom ? 'B' : '·'}
                  </div>
                ))}
              </div>

              {transform.homographyRmsError !== null && (
                <div className="text-[11px] font-mono text-[#145D47] dark:text-emerald-400 flex items-center justify-between">
                  <span>Homography Locked</span>
                  <span>RMS {transform.homographyRmsError.toFixed(2)} px</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Section 1.5: KiCad-style Objects Visibility */}
      <div className="border-b border-[#E2E7F2] dark:border-[#1F2937]">
        <button
          type="button"
          onClick={() => setObjectsOpen((v) => !v)}
          className="w-full px-3.5 py-2 flex items-center justify-between text-xs font-semibold text-[#1E293B] dark:text-slate-200 hover:bg-[#EFF3FA] dark:hover:bg-[#161F30] transition-colors"
        >
          <span>Objects Visibility</span>
          {objectsOpen ? (
            <ChevronDown className="w-3.5 h-3.5 text-[#64748B] dark:text-slate-400" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 text-[#64748B] dark:text-slate-400" />
          )}
        </button>

        {objectsOpen && (
          <div className="px-3 pb-2.5 space-y-1">
            {[
              {
                key: 'showTraces' as const,
                label: 'Wire Traces',
                countText: `${visibleTraceCount}/${traces.length}`,
                icon: <Spline className="w-3.5 h-3.5 text-[#0284C7] dark:text-cyan-400" />,
                active: visibility.showTraces,
              },
              {
                key: 'showParts' as const,
                label: 'Parts / Components',
                countText: `${visiblePartCount}/${components.length}`,
                icon: <Cpu className="w-3.5 h-3.5 text-[#145D47] dark:text-emerald-400" />,
                active: visibility.showParts,
              },
              {
                key: 'showVias' as const,
                label: 'Vias (Cross-Layer)',
                countText: `${visibleViaCount}/${vias.length}`,
                icon: <CircleDot className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400" />,
                active: visibility.showVias,
              },
              {
                key: 'showZones' as const,
                label: 'Copper / Ground Zones',
                countText: `${visibleZoneCount}/${zones.length}`,
                icon: <Layers className="w-3.5 h-3.5 text-[#059669] dark:text-emerald-400" />,
                active: visibility.showZones,
              },
            ].map((row) => (
              <div
                key={row.key}
                onClick={() =>
                  onVisibilityChange({
                    ...visibility,
                    [row.key]: !row.active,
                  })
                }
                className={`px-2 py-1.5 rounded-md border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  row.active
                    ? 'bg-[#F5F7FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] hover:bg-[#EBF2FF] dark:hover:bg-[#161F30]'
                    : 'bg-[#F3F4F6]/60 dark:bg-[#0B0F17]/50 border-[#E2E7F2] dark:border-[#1F2937]/60 opacity-60'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {row.icon}
                  <span className="text-xs text-[#1E293B] dark:text-slate-200 truncate">
                    {row.label}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-[10px] font-mono text-[#64748B] dark:text-slate-400">
                    {row.countText}
                  </span>
                  {row.active ? (
                    <Eye className="w-3.5 h-3.5 text-[#234EA3] dark:text-cyan-300" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500" />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Section 2: Active Overlays (Nets Manager) */}
      <div className="flex-1 flex flex-col min-h-0">
        <div className="px-3.5 py-2.5 border-b border-[#E2E7F2] dark:border-[#1F2937] space-y-1.5">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200 truncate">
                Active Overlays (Nets)
              </span>
              <span className="text-[11px] font-mono text-[#64748B] dark:text-slate-400">
                {nets.length}
              </span>
            </div>
            <button
              type="button"
              disabled={!hasBoardLoaded || isAuditing}
              onClick={onRunAudit}
              title="Run Gemini Netlist Auditor for signal naming & ERC checks"
              className="flex items-center gap-1 px-2 py-1 rounded-md bg-[#E6F0FF] dark:bg-cyan-500/10 border border-[#BBD4FC] dark:border-cyan-500/30 hover:bg-[#D5E6FF] dark:hover:bg-cyan-500/20 text-[11px] font-medium text-[#234EA3] dark:text-cyan-300 transition-colors disabled:opacity-40 shrink-0"
            >
              <ShieldAlert className="w-3 h-3" />
              <span>{isAuditing ? 'Auditing...' : 'AI Audit'}</span>
            </button>
          </div>
          {nets.length > 0 && (
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-[#64748B] dark:text-slate-500 font-mono">
                {nets.filter((n) => n.visible).length}/{nets.length} visible
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSetAllNetsVisible(true)}
                  className="px-1.5 py-0.5 rounded bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] text-[#234EA3] dark:text-cyan-300 hover:bg-[#E1EAF8] dark:hover:bg-[#161F30] font-medium"
                >
                  All On
                </button>
                <button
                  type="button"
                  onClick={() => onSetAllNetsVisible(false)}
                  className="px-1.5 py-0.5 rounded bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 font-medium"
                >
                  All Off
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Search & Add Net */}
        <div className="p-2.5 space-y-2 border-b border-[#E2E7F2] dark:border-[#1F2937]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#94A3B8] dark:text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={netQuery}
              onChange={(e) => setNetQuery(e.target.value)}
              placeholder="Filter nets..."
              className="w-full pl-8 pr-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs text-[#1E293B] dark:text-slate-200 placeholder:text-[#94A3B8] dark:placeholder:text-slate-500 focus:outline-none focus:border-[#7BA7F7] dark:focus:border-cyan-500/60"
            />
          </div>

          <form onSubmit={handleCreateNet} className="flex gap-1.5">
            <input
              type="text"
              value={newNetName}
              onChange={(e) => setNewNetName(e.target.value)}
              placeholder="New net (e.g. I2C_SDA)"
              disabled={!hasBoardLoaded}
              className="flex-1 px-2.5 py-1 bg-[#F5F7FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-xs font-mono text-[#1E293B] dark:text-slate-200 placeholder:text-[#94A3B8] dark:placeholder:text-slate-500 focus:outline-none focus:border-[#7BA7F7] dark:focus:border-cyan-500/60 disabled:opacity-40"
            />
            <button
              type="submit"
              disabled={!hasBoardLoaded || !newNetName.trim()}
              className="px-2 py-1 rounded-md bg-[#E8EEF9] dark:bg-[#1F2937] hover:bg-[#D8E2F5] dark:hover:bg-slate-700 text-[#334155] dark:text-slate-200 text-xs flex items-center gap-1 disabled:opacity-40"
              title="Add new net"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>

        {/* Nets List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#E9EDF6] dark:divide-[#1F2937]/60">
          {filteredNets.length === 0 ? (
            <div className="p-4 text-center text-xs text-[#64748B] dark:text-slate-500">
              {hasBoardLoaded
                ? 'No nets match filter.'
                : 'Load a board to trace and inspect nets.'}
            </div>
          ) : (
            filteredNets.map((net) => {
              const isSelected = selectedNetId === net.id;
              const isEditing = editingNetId === net.id;
              const pinCount = countPinsForNet(net.id);
              const traceCount = countTracesForNet(net.id);
              const zoneCount = countZonesForNet(net.id);

              return (
                <div
                  key={net.id}
                  onMouseEnter={() => onHoverNet(net.id)}
                  onMouseLeave={() => onHoverNet(null)}
                  onClick={() => onSelectNet(net.id)}
                  className={`px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-[#EBF2FF] dark:bg-cyan-500/10'
                      : 'hover:bg-[#F1F5FC] dark:hover:bg-[#161F30]'
                  } ${net.visible ? '' : 'opacity-55'}`}
                >
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{
                        backgroundColor: net.color,
                        boxShadow: `0 0 6px ${net.color}55`,
                      }}
                    />

                    {isEditing ? (
                      <div
                        className="flex items-center gap-1 flex-1 min-w-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          autoFocus
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') commitRename(net.id);
                            if (e.key === 'Escape') setEditingNetId(null);
                          }}
                          className="w-full px-1.5 py-0.5 bg-white dark:bg-[#0B0F17] border border-[#5B8DEF] dark:border-cyan-500 rounded text-xs font-mono text-[#1E293B] dark:text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => commitRename(net.id)}
                          className="p-0.5 text-[#059669] dark:text-emerald-400 hover:text-[#047857] dark:hover:text-emerald-300"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`text-xs font-mono truncate ${
                              isSelected
                                ? 'text-[#234EA3] dark:text-cyan-300 font-semibold'
                                : 'text-[#1E293B] dark:text-slate-200'
                            }`}
                          >
                            {net.name}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono text-[#64748B] dark:text-slate-500">
                          {pinCount} pins · {traceCount} segs{zoneCount > 0 ? ` · ${zoneCount} pour` : ''}
                        </div>
                      </div>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-1 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingNetId(net.id);
                        setEditingName(net.name);
                      }}
                      title="Rename net"
                      className="p-1 text-[#94A3B8] dark:text-slate-500 hover:text-[#1E293B] dark:hover:text-slate-200 rounded"
                    >
                      <Pencil className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleNetVisibility(net.id)}
                      title={net.visible ? 'Hide net overlay' : 'Show net overlay'}
                      className="p-1 text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 rounded"
                    >
                      {net.visible ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-[#CBD5E1] dark:text-slate-600" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteNet(net.id)}
                      title="Delete net"
                      className="p-1 text-[#94A3B8] dark:text-slate-500 hover:text-[#E11D48] dark:hover:text-rose-400 rounded"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </aside>
  );
};
