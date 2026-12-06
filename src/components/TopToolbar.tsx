import React, { useState, useRef, useEffect } from 'react';
import {
  Layers,
  Eye,
  Cpu,
  Undo2,
  Redo2,
  Download,
  Sparkles,
  FolderOpen,
  SlidersHorizontal,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  ChevronDown,
  Tag,
  Sun,
  Moon,
  Spline,
  Upload,
} from 'lucide-react';
import {
  computeSmartAutoTraceWidth,
  ImageEnhancementSettings,
  TraceThicknessSettings,
  ViewMode,
} from '../types/pcb';

interface TopToolbarProps {
  projectName: string;
  boardWidth: number;
  boardHeight: number;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  enhancement: ImageEnhancementSettings;
  onEnhancementChange: (next: ImageEnhancementSettings) => void;
  traceThickness: TraceThicknessSettings;
  onTraceThicknessChange: (next: TraceThicknessSettings) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onExportKiCad: () => void;
  onExportNetlistJson: () => void;
  onExportBomCsv: () => void;
  onImportNetlistJson: (rawText: string, filename: string) => void;
  onOpenLauncher: () => void;
  hasBoardLoaded: boolean;
  showComponentNames: boolean;
  onToggleComponentNames: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  projectName,
  boardWidth,
  boardHeight,
  viewMode,
  onViewModeChange,
  enhancement,
  onEnhancementChange,
  traceThickness,
  onTraceThicknessChange,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onExportKiCad,
  onExportNetlistJson,
  onExportBomCsv,
  onImportNetlistJson,
  onOpenLauncher,
  hasBoardLoaded,
  showComponentNames,
  onToggleComponentNames,
  theme,
  onToggleTheme,
}) => {
  const [filterOpen, setFilterOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const traceRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const importNetlistInputRef = useRef<HTMLInputElement>(null);

  const handleImportFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      onImportNetlistJson(text, file.name);
    } finally {
      e.target.value = '';
    }
  };

  const smartAutoWidth = computeSmartAutoTraceWidth(boardWidth, boardHeight);
  const effectiveTraceWidth =
    traceThickness.mode === 'auto' ? smartAutoWidth : traceThickness.manualWidth;

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
      if (traceRef.current && !traceRef.current.contains(e.target as Node)) {
        setTraceOpen(false);
      }
      if (exportRef.current && !exportRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const viewTabs: Array<{ id: ViewMode; label: string; icon: React.ReactNode }> = [
    { id: 'top', label: 'Top Photo', icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'bottom', label: 'Bottom (Mirrored)', icon: <Layers className="w-3.5 h-3.5" /> },
    { id: 'xray', label: 'X-Ray Blend', icon: <Eye className="w-3.5 h-3.5" /> },
    { id: 'schematic', label: 'Schematic View', icon: <Cpu className="w-3.5 h-3.5" /> },
  ];

  return (
    <header className="h-12 bg-[#FAFBFD] dark:bg-[#111827] border-b border-[#E2E7F2] dark:border-[#1F2937] px-3 flex items-center justify-between gap-4 shrink-0 select-none z-30 transition-colors duration-150">
      {/* Left: Brand & Project */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-7 h-7 rounded-md bg-[#E6F0FF] dark:bg-cyan-500/15 border border-[#BBD4FC] dark:border-cyan-500/40 flex items-center justify-center text-[#2E5AAC] dark:text-cyan-400">
            <Cpu className="w-4 h-4" />
          </div>
          <span className="font-semibold text-sm tracking-tight text-[#1E293B] dark:text-slate-100 whitespace-nowrap">
            TraceLens AI
          </span>
        </div>

        <span className="text-[#CBD5E7] dark:text-slate-600 text-xs" aria-hidden="true">
          /
        </span>

        <button
          type="button"
          onClick={onOpenLauncher}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#F2F5FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600 text-xs text-[#334155] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white transition-colors min-w-0 max-w-[240px]"
          title="Upload custom PCB photos"
        >
          <FolderOpen className="w-3.5 h-3.5 text-[#3B6FD8] dark:text-cyan-400 shrink-0" />
          <span className="truncate font-mono">{projectName || 'No Board Loaded'}</span>
        </button>
      </div>

      {/* Center: Layer / View Switcher */}
      <nav
        aria-label="Workbench Views"
        className="flex items-center gap-1 p-1 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-lg shrink-0"
      >
        {viewTabs.map((tab) => {
          const active = viewMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              disabled={!hasBoardLoaded}
              onClick={() => onViewModeChange(tab.id)}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-white dark:bg-cyan-500/15 text-[#234EA3] dark:text-cyan-300 border border-[#C5D8FA] dark:border-cyan-500/40 shadow-xs dark:shadow-none'
                  : 'text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200 border border-transparent disabled:opacity-40 disabled:pointer-events-none'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Right: Theme Switch, Component Names, Copper Filter, Undo/Redo, Exports */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onToggleTheme}
          title={theme === 'light' ? 'Switch to Dark Theme' : 'Switch to Soft Pastel Light Theme'}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#F2F5FC] dark:bg-[#0B0F17] text-[#334155] dark:text-slate-300 border border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
        >
          {theme === 'light' ? (
            <>
              <Sun className="w-3.5 h-3.5 text-[#D97706]" />
              <span>Light</span>
            </>
          ) : (
            <>
              <Moon className="w-3.5 h-3.5 text-cyan-400" />
              <span>Dark</span>
            </>
          )}
        </button>

        <button
          type="button"
          disabled={!hasBoardLoaded || viewMode === 'schematic'}
          onClick={onToggleComponentNames}
          title={
            showComponentNames
              ? 'Showing full component names (e.g. D2 · Diode-DO41). Click to show designator only.'
              : 'Showing designators only (e.g. D2). Click to show full component names.'
          }
          className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
            showComponentNames
              ? 'bg-[#EDE9FE] dark:bg-cyan-500/15 text-[#553DB5] dark:text-cyan-300 border-[#CFC4FC] dark:border-cyan-500/40'
              : 'bg-[#F2F5FC] dark:bg-[#0B0F17] text-[#475569] dark:text-slate-300 border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600'
          } disabled:opacity-40 disabled:pointer-events-none`}
        >
          <Tag className="w-3.5 h-3.5" />
          <span>Part Names</span>
        </button>

        {/* Copper Contrast Enhancement Filter */}
        <div className="relative" ref={filterRef}>
          <div className="flex items-center">
            <button
              type="button"
              disabled={!hasBoardLoaded || viewMode === 'schematic'}
              onClick={() =>
                onEnhancementChange({ ...enhancement, enabled: !enhancement.enabled })
              }
              title="Toggle Copper Trace Contrast Filter (Sobel / CLAHE / Green-Channel)"
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-l-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
                enhancement.enabled
                  ? 'bg-[#D7F5EA] dark:bg-emerald-500/15 text-[#145D47] dark:text-emerald-300 border-[#9EE2C9] dark:border-emerald-500/40'
                  : 'bg-[#F2F5FC] dark:bg-[#0B0F17] text-[#475569] dark:text-slate-300 border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600'
              } disabled:opacity-40 disabled:pointer-events-none`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Copper Filter</span>
            </button>
            <button
              type="button"
              disabled={!hasBoardLoaded || viewMode === 'schematic'}
              onClick={() => setFilterOpen((v) => !v)}
              title="Configure Copper Enhancement Filter"
              className={`px-1.5 py-1.5 rounded-r-md border-y border-r transition-colors ${
                enhancement.enabled
                  ? 'bg-[#D7F5EA] dark:bg-emerald-500/15 text-[#145D47] dark:text-emerald-300 border-[#9EE2C9] dark:border-emerald-500/40'
                  : 'bg-[#F2F5FC] dark:bg-[#0B0F17] text-[#64748B] dark:text-slate-400 border-[#DCE3F0] dark:border-[#1F2937] hover:text-[#1E293B] dark:hover:text-slate-200'
              } disabled:opacity-40 disabled:pointer-events-none`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>

          {filterOpen && (
            <div className="absolute right-0 mt-1.5 w-64 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#374151] rounded-lg shadow-lg dark:shadow-xl p-3 z-50 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                  Copper Enhancement
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onEnhancementChange({
                      enabled: !enhancement.enabled,
                      mode: enhancement.mode,
                      contrast: 1.55,
                      brightness: 1.05,
                      edgeStrength: 1.4,
                    })
                  }
                  className="text-[11px] text-[#2E5AAC] dark:text-cyan-400 hover:underline"
                >
                  Reset
                </button>
              </div>

              <div className="space-y-1">
                <label className="block text-[11px] text-[#64748B] dark:text-slate-400">
                  Filter Kernel
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {[
                    { id: 'copper_ridge', label: 'CLAHE' },
                    { id: 'sobel_edge', label: 'Sobel' },
                    { id: 'green_isolate', label: 'Green' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        onEnhancementChange({
                          ...enhancement,
                          enabled: true,
                          mode: m.id as ImageEnhancementSettings['mode'],
                        })
                      }
                      className={`px-2 py-1 text-[11px] font-mono rounded border transition-colors ${
                        enhancement.mode === m.id
                          ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 border-[#A9C9FF] dark:border-cyan-500/50 text-[#234EA3] dark:text-cyan-300'
                          : 'bg-[#F5F7FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">Contrast</span>
                  <span className="font-mono text-[#1E293B] dark:text-slate-200">
                    {enhancement.contrast.toFixed(2)}x
                  </span>
                </div>
                <input
                  type="range"
                  min={0.8}
                  max={2.6}
                  step={0.05}
                  value={enhancement.contrast}
                  onChange={(e) =>
                    onEnhancementChange({
                      ...enhancement,
                      enabled: true,
                      contrast: Number(e.target.value),
                    })
                  }
                  className="w-full engineering-slider"
                />
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">Brightness</span>
                  <span className="font-mono text-[#1E293B] dark:text-slate-200">
                    {Math.round(enhancement.brightness * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.6}
                  max={1.6}
                  step={0.05}
                  value={enhancement.brightness}
                  onChange={(e) =>
                    onEnhancementChange({
                      ...enhancement,
                      enabled: true,
                      brightness: Number(e.target.value),
                    })
                  }
                  className="w-full engineering-slider"
                />
              </div>
            </div>
          )}
        </div>

        {/* Trace Line Thickness Control (Default Smart Auto-Adjust) */}
        <div className="relative" ref={traceRef}>
          <button
            type="button"
            disabled={!hasBoardLoaded || viewMode === 'schematic'}
            onClick={() => setTraceOpen((v) => !v)}
            title={`Trace Line Thickness (${
              traceThickness.mode === 'auto'
                ? `Smart Auto · ${smartAutoWidth}px`
                : `Manual · ${traceThickness.manualWidth}px`
            })`}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${
              traceOpen || traceThickness.mode === 'manual'
                ? 'bg-[#E6F0FF] dark:bg-cyan-500/15 text-[#234EA3] dark:text-cyan-300 border-[#A9C9FF] dark:border-cyan-500/40'
                : 'bg-[#F2F5FC] dark:bg-[#0B0F17] text-[#475569] dark:text-slate-300 border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600'
            } disabled:opacity-40 disabled:pointer-events-none`}
          >
            <Spline className="w-3.5 h-3.5" />
            <span className="font-mono">
              {traceThickness.mode === 'auto'
                ? `Trace Auto`
                : `Trace ${traceThickness.manualWidth}px`}
            </span>
          </button>

          {traceOpen && (
            <div className="absolute right-0 mt-1.5 w-64 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#374151] rounded-lg shadow-lg dark:shadow-xl p-3 z-50 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#1E293B] dark:text-slate-200">
                  Trace Line Thickness
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onTraceThicknessChange({
                      mode: 'auto',
                      manualWidth: smartAutoWidth,
                    })
                  }
                  className="text-[11px] text-[#2E5AAC] dark:text-cyan-400 hover:underline"
                >
                  Auto ({smartAutoWidth}px)
                </button>
              </div>

              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() =>
                    onTraceThicknessChange({
                      ...traceThickness,
                      mode: 'auto',
                    })
                  }
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors ${
                    traceThickness.mode === 'auto'
                      ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 border-[#A9C9FF] dark:border-cyan-500/50 text-[#234EA3] dark:text-cyan-300'
                      : 'bg-[#F5F7FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200'
                  }`}
                >
                  Smart Auto
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onTraceThicknessChange({
                      mode: 'manual',
                      manualWidth:
                        traceThickness.mode === 'auto'
                          ? smartAutoWidth
                          : traceThickness.manualWidth,
                    })
                  }
                  className={`px-2 py-1 text-[11px] font-medium rounded border transition-colors ${
                    traceThickness.mode === 'manual'
                      ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 border-[#A9C9FF] dark:border-cyan-500/50 text-[#234EA3] dark:text-cyan-300'
                      : 'bg-[#F5F7FC] dark:bg-[#0B0F17] border-[#DCE3F0] dark:border-[#1F2937] text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-200'
                  }`}
                >
                  Manual
                </button>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#64748B] dark:text-slate-400">Stroke Width</span>
                  <span className="font-mono text-[#1E293B] dark:text-slate-200">
                    {effectiveTraceWidth.toFixed(1)}px
                    {traceThickness.mode === 'auto' ? ' (Auto)' : ''}
                  </span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={32}
                  step={0.5}
                  value={effectiveTraceWidth}
                  onChange={(e) =>
                    onTraceThicknessChange({
                      mode: 'manual',
                      manualWidth: Number(e.target.value),
                    })
                  }
                  className="w-full engineering-slider"
                />
              </div>

              <p className="text-[10px] leading-snug text-[#64748B] dark:text-slate-400">
                Smart Auto scales stroke width proportionally for {boardWidth}×{boardHeight}px boards.
              </p>
            </div>
          )}
        </div>

        {/* Undo / Redo */}
        <div className="flex items-center bg-[#F2F5FC] dark:bg-[#0B0F17] border border-[#DCE3F0] dark:border-[#1F2937] rounded-md">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            title="Undo (Ctrl+Z)"
            className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white disabled:opacity-30 disabled:pointer-events-none border-r border-[#DCE3F0] dark:border-[#1F2937]"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            title="Redo (Ctrl+Y)"
            className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white disabled:opacity-30 disabled:pointer-events-none"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Import Netlist JSON */}
        <input
          ref={importNetlistInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleImportFileChange}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => importNetlistInputRef.current?.click()}
          title="Import saved netlist JSON (*_netlist.json) to restore or merge nets, components, wires, and vias"
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium bg-[#F2F5FC] dark:bg-[#0B0F17] text-[#334155] dark:text-slate-300 border border-[#DCE3F0] dark:border-[#1F2937] hover:border-[#AEC2E8] dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
        >
          <Upload className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400" />
          <span>Import Netlist</span>
        </button>

        {/* Export Menu + Direct KiCad Export */}
        <div className="relative flex items-center" ref={exportRef}>
          <button
            type="button"
            disabled={!hasBoardLoaded}
            onClick={onExportKiCad}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-l-md bg-[#C8E1FF] hover:bg-[#B4D4FC] text-[#153363] border border-[#A2C6F8] dark:border-transparent dark:bg-cyan-600 dark:hover:bg-cyan-500 dark:text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:pointer-events-none"
            title="Download valid KiCad 8/9 schematic (.kicad_sch)"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export .kicad_sch</span>
          </button>
          <button
            type="button"
            disabled={!hasBoardLoaded}
            onClick={() => setExportOpen((v) => !v)}
            className="px-1.5 py-1.5 rounded-r-md bg-[#BBD8FC] hover:bg-[#A7CBFA] text-[#153363] border-y border-r border-[#A2C6F8] dark:border-y-0 dark:border-r-0 dark:bg-cyan-700 dark:hover:bg-cyan-600 dark:text-slate-950 dark:border-l dark:border-cyan-800 transition-colors disabled:opacity-40 disabled:pointer-events-none"
            title="Additional Export Formats"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>

          {exportOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-52 bg-white dark:bg-[#111827] border border-[#DCE3F0] dark:border-[#374151] rounded-lg shadow-lg dark:shadow-xl py-1 z-50">
              <button
                type="button"
                onClick={() => {
                  onExportKiCad();
                  setExportOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs text-[#1E293B] dark:text-slate-200 hover:bg-[#F2F5FC] dark:hover:bg-[#1F2937] flex items-center gap-2"
              >
                <FileCode2 className="w-3.5 h-3.5 text-[#3B6FD8] dark:text-cyan-400" />
                <span>Export KiCad (.kicad_sch)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onExportNetlistJson();
                  setExportOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs text-[#1E293B] dark:text-slate-200 hover:bg-[#F2F5FC] dark:hover:bg-[#1F2937] flex items-center gap-2"
              >
                <FileJson className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400" />
                <span>Export Netlist JSON</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onExportBomCsv();
                  setExportOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs text-[#1E293B] dark:text-slate-200 hover:bg-[#F2F5FC] dark:hover:bg-[#1F2937] flex items-center gap-2"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-[#059669] dark:text-emerald-400" />
                <span>Export BOM CSV</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
