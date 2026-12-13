import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AuditReport,
  BoardSide,
  BoardVisibilitySettings,
  CopperZone,
  DEFAULT_VIA_DIAMETER,
  DetectedComponent,
  FiducialPair,
  ImageEnhancementSettings,
  LayerTransform,
  NetOverlay,
  PinDefinition,
  Point2D,
  ProjectBoardData,
  ScanLogEntry,
  ScanLogLevel,
  ScanProgressState,
  ToolMode,
  TraceSegment,
  TraceThicknessSettings,
  ViaPoint,
  ViewMode,
} from './types/pcb';
import { TopToolbar } from './components/TopToolbar';
import { LeftSidebar } from './components/LeftSidebar';
import { PcbCanvasHandle, PcbCanvasViewport } from './components/PcbCanvasViewport';
import { SchematicViewport } from './components/SchematicViewport';
import { RightInspector } from './components/RightInspector';
import { WelcomeModal } from './components/WelcomeModal';
import {
  buildComponentFromProposal,
  computeHomography4Points,
  createFramedScanView,
  createProposalContactSheets,
  extractCopperTracesAndNets,
  extractCvComponentProposals,
  snapDetectedComponentsToCvPads,
} from './utils/vision';
import {
  buildComponentFromGemini,
  isComponentThroughHolePackage,
  layoutPinsAroundBbox,
  reconcileCopperZonesWithViasAndPins,
  reconcilePinNetsFromTracesAndVias,
  syncThroughHolePinVias,
  ZoneCollisionItem,
} from './utils/componentGeometry';
import {
  generateBomCsv,
  generateKiCadSchematic,
  generateNetlistJson,
  parseAndMergeNetlistJson,
} from './utils/kicadExporter';

const NET_PALETTE = [
  '#06B6D4', // Cyan
  '#F59E0B', // Amber
  '#10B981', // Emerald
  '#F43F5E', // Rose
  '#8B5CF6', // Violet
  '#3B82F6', // Blue
  '#EC4899', // Pink
  '#84CC16', // Lime
  '#F97316', // Orange
  '#14B8A6', // Teal
];

const EMPTY_BOARD: ProjectBoardData = {
  projectName: '',
  boardWidth: 1200,
  boardHeight: 800,
  topImageUrl: null,
  bottomImageUrl: null,
  transform: {
    mirrorBottomHorizontal: true,
    offsetX: 0,
    offsetY: 0,
    rotationDeg: 0,
    scale: 1,
    xrayOpacity: 0.48,
    homographyMatrix: null,
    homographyRmsError: null,
  },
  fiducials: [
    { id: 'f1', label: 'F1', top: null, bottom: null },
    { id: 'f2', label: 'F2', top: null, bottom: null },
    { id: 'f3', label: 'F3', top: null, bottom: null },
    { id: 'f4', label: 'F4', top: null, bottom: null },
  ],
  components: [],
  nets: [],
  traces: [],
  vias: [],
  zones: [],
};

function downloadTextFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const INITIAL_SCAN_PROGRESS: ScanProgressState = {
  active: false,
  percent: 0,
  stage: '',
  startedAt: null,
  elapsedMs: 0,
};

function yieldUiFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 18));
}

function approxPayloadKb(base64OrDataUrl: string): number {
  return Math.max(1, Math.round((base64OrDataUrl.length * 0.75) / 1024));
}

async function postApiJson<T>(url: string, payload: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const rawText = await res.text();
  const trimmed = rawText.trim();

  if (!trimmed) {
    throw new Error(`Server returned an empty response (HTTP ${res.status})`);
  }

  if (trimmed.startsWith('<')) {
    throw new Error(
      `Server returned HTML instead of JSON (HTTP ${res.status}). Request payload may be too large or the API timed out.`
    );
  }

  let data: any;
  try {
    data = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Invalid JSON response from server (HTTP ${res.status}): ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  if (!res.ok) {
    throw new Error(data?.error || `Request failed (HTTP ${res.status})`);
  }

  return data as T;
}

function bboxIoU(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

function countSharedPins(a: DetectedComponent, b: DetectedComponent, maxDist = 10): number {
  if (a.pins.length === 0 || b.pins.length === 0) return 0;
  const usedB = new Set<number>();
  let shared = 0;
  for (const pa of a.pins) {
    let bestIdx = -1;
    let bestD = maxDist;
    for (let bi = 0; bi < b.pins.length; bi++) {
      if (usedB.has(bi)) continue;
      const d = Math.hypot(pa.x - b.pins[bi].x, pa.y - b.pins[bi].y);
      if (d <= bestD) {
        bestD = d;
        bestIdx = bi;
      }
    }
    if (bestIdx !== -1) {
      usedB.add(bestIdx);
      shared++;
    }
  }
  return shared;
}

function deduplicateDetectedComponents(items: DetectedComponent[]): DetectedComponent[] {
  const sorted = [...items].sort((a, b) => {
    const aManual = a.id.startsWith('comp_manual_') ? 1 : 0;
    const bManual = b.id.startsWith('comp_manual_') ? 1 : 0;
    if (aManual !== bManual) return bManual - aManual;
    return b.confidence - a.confidence;
  });
  const kept: DetectedComponent[] = [];

  for (const cand of sorted) {
    const candCx = cand.bbox.x + cand.bbox.width / 2;
    const candCy = cand.bbox.y + cand.bbox.height / 2;
    const candDes = cand.designator.trim().toUpperCase();
    const isGeneric = candDes === '' || candDes.endsWith('?');

    const duplicate = kept.some((existing) => {
      if (existing.side !== cand.side) return false;
      if (bboxIoU(existing.bbox, cand.bbox) >= 0.3) return true;

      const minPins = Math.min(existing.pins.length, cand.pins.length);
      if (minPins > 0) {
        const sharedPins = countSharedPins(existing, cand, 10);
        if (sharedPins / minPins >= 0.5) return true;
      }

      const exDes = existing.designator.trim().toUpperCase();
      if (!isGeneric && exDes === candDes) {
        const exCx = existing.bbox.x + existing.bbox.width / 2;
        const exCy = existing.bbox.y + existing.bbox.height / 2;
        const dist = Math.hypot(candCx - exCx, candCy - exCy);
        if (dist <= Math.max(70, Math.max(existing.bbox.width, cand.bbox.width) * 0.9)) {
          return true;
        }
      }
      return false;
    });

    if (!duplicate) {
      kept.push(cand);
    }
  }

  return kept;
}

function computeNextNetOffset(
  nets: NetOverlay[],
  traces: TraceSegment[],
  vias: ViaPoint[],
  components: DetectedComponent[],
  activeLayer: BoardSide
): number {
  const keptTraces = traces.filter(
    (t) => !(t.side === activeLayer && t.id.startsWith('tr_cv_'))
  );
  const keptVias = vias.filter((v) => !v.id.startsWith(`via_cv_${activeLayer}_`));
  const usedNetIds = new Set<string>([
    ...keptTraces.map((t) => t.netId),
    ...keptVias.map((v) => v.netId),
  ]);
  components.forEach((c) =>
    c.pins.forEach((p) => {
      if (p.netId) usedNetIds.add(p.netId);
    })
  );
  const keptNets = nets.filter((n) => !n.id.startsWith('net_cv_') || usedNetIds.has(n.id));
  let maxIndex = keptNets.length;
  for (const n of keptNets) {
    const m = n.name.match(/^NET_(\d+)$/);
    if (m) {
      const idx = parseInt(m[1], 10);
      if (idx > maxIndex) maxIndex = idx;
    }
  }
  return maxIndex;
}

function mergeCrossLayerExtraction(
  baseComponents: DetectedComponent[],
  keptTraces: TraceSegment[],
  keptVias: ViaPoint[],
  extracted: {
    nets: NetOverlay[];
    traces: TraceSegment[];
    vias: ViaPoint[];
    pinNetAssignments: Record<string, string>;
  }
) {
  const keptNetIds = new Set<string>([
    ...keptTraces.map((t) => t.netId),
    ...keptVias.filter((v) => v.netId && !v.id.startsWith('via_th_')).map((v) => v.netId),
  ]);
  for (const c of baseComponents) {
    for (const p of c.pins) {
      if (p.netId && keptNetIds.has(p.netId)) {
        keptNetIds.add(p.netId);
      }
    }
  }

  // If an extracted net touches a THT pin that is already connected on the opposite layer,
  // merge the newly extracted net into that existing kept net so Top & Bottom stay connected.
  const netRemap = new Map<string, string>();
  for (const c of baseComponents) {
    for (const p of c.pins) {
      const assigned = extracted.pinNetAssignments[p.id];
      if (assigned && p.netId && keptNetIds.has(p.netId)) {
        const targetNet = netRemap.get(p.netId) ?? p.netId;
        if (!netRemap.has(assigned)) {
          netRemap.set(assigned, targetNet);
        }
      }
    }
  }

  const resolveNet = (nid: string) => netRemap.get(nid) ?? nid;
  const remappedNets = extracted.nets.filter((n) => !netRemap.has(n.id));
  const remappedTraces = extracted.traces.map((t) => ({ ...t, netId: resolveNet(t.netId) }));
  const remappedVias = extracted.vias.map((v) => ({ ...v, netId: resolveNet(v.netId) }));

  const nextComponents = baseComponents.map((c) => ({
    ...c,
    pins: c.pins.map((p) => {
      const assigned = extracted.pinNetAssignments[p.id];
      if (!assigned) return p;
      const resolved = resolveNet(assigned);
      if (p.netId && keptNetIds.has(p.netId)) {
        return p;
      }
      return { ...p, netId: resolved };
    }),
  }));

  return {
    nets: remappedNets,
    traces: remappedTraces,
    vias: remappedVias,
    components: nextComponents,
  };
}

export default function App() {
  const canvasRef = useRef<PcbCanvasHandle>(null);

  const [board, setBoard] = useState<ProjectBoardData>(EMPTY_BOARD);
  const [history, setHistory] = useState<ProjectBoardData[]>([EMPTY_BOARD]);
  const [historyIndex, setHistoryIndex] = useState(0);

  const [viewMode, setViewMode] = useState<ViewMode>('top');
  const [activeLayer, setActiveLayer] = useState<BoardSide>('top');
  const [toolMode, setToolMode] = useState<ToolMode>('select');
  const [fiducialStage, setFiducialStage] = useState<{ side: BoardSide; index: number }>({
    side: 'top',
    index: 0,
  });

  const [enhancement, setEnhancement] = useState<ImageEnhancementSettings>({
    enabled: false,
    mode: 'copper_ridge',
    contrast: 1.55,
    brightness: 1.05,
    edgeStrength: 1.4,
  });
  const [traceThickness, setTraceThickness] = useState<TraceThicknessSettings>({
    mode: 'auto',
    manualWidth: 10,
  });
  const [showComponentNames, setShowComponentNames] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('tracelens-theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('tracelens-theme', theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(null);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [placingPinForComponentId, setPlacingPinForComponentId] = useState<string | null>(null);
  const [selectedViaId, setSelectedViaId] = useState<string | null>(null);
  const [selectedNetId, setSelectedNetId] = useState<string | null>(null);
  const [hoveredNetId, setHoveredNetId] = useState<string | null>(null);
  const [selectedTraceId, setSelectedTraceId] = useState<string | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [selectedComponentIds, setSelectedComponentIds] = useState<string[]>([]);
  const [selectedViaIds, setSelectedViaIds] = useState<string[]>([]);
  const [selectedTraceIds, setSelectedTraceIds] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<BoardVisibilitySettings>({
    showParts: true,
    showTraces: true,
    showVias: true,
    showZones: true,
  });
  const [pendingRouteStartPin, setPendingRouteStartPin] = useState<{
    compId: string;
    pinId: string;
    x: number;
    y: number;
    netId: string | null;
  } | null>(null);

  const [launcherOpen, setLauncherOpen] = useState(true);
  const [auditReport, setAuditReport] = useState<AuditReport | null>(null);
  const [isScanningBoard, setIsScanningBoard] = useState(false);
  const [isExtractingTraces, setIsExtractingTraces] = useState(false);
  const [isIdentifyingRegion, setIsIdentifyingRegion] = useState(false);
  const [isAuditingNetlist, setIsAuditingNetlist] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [scanLogs, setScanLogs] = useState<ScanLogEntry[]>([]);
  const [scanProgress, setScanProgress] = useState<ScanProgressState>(INITIAL_SCAN_PROGRESS);

  const hasBoardLoaded = Boolean(board.topImageUrl);

  const appendScanLog = useCallback(
    (stage: string, level: ScanLogLevel, message: string, detail?: string) => {
      const now = new Date();
      const timestamp = now.toTimeString().slice(0, 8);
      setScanLogs((prev) => [
        ...prev.slice(-79),
        {
          id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp,
          stage,
          level,
          message,
          detail,
        },
      ]);
    },
    []
  );

  useEffect(() => {
    if (!scanProgress.active || !scanProgress.startedAt) return;
    const timer = setInterval(() => {
      setScanProgress((prev) =>
        prev.active && prev.startedAt
          ? { ...prev, elapsedMs: Date.now() - prev.startedAt }
          : prev
      );
    }, 200);
    return () => clearInterval(timer);
  }, [scanProgress.active, scanProgress.startedAt]);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToastMessage(null), 3200);
    return () => clearTimeout(t);
  }, [toastMessage]);

  const commitBoardChange = useCallback(
    (updater: (prev: ProjectBoardData) => ProjectBoardData) => {
      setBoard((prev) => {
        const next = updater(prev);
        setHistory((h) => [...h.slice(0, historyIndex + 1), next].slice(-40));
        setHistoryIndex((idx) => Math.min(idx + 1, 39));
        return next;
      });
    },
    [historyIndex]
  );

  const handleUndo = useCallback(() => {
    if (historyIndex <= 0) return;
    const nextIdx = historyIndex - 1;
    setHistoryIndex(nextIdx);
    setBoard(history[nextIdx]);
  }, [history, historyIndex]);

  const handleRedo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    const nextIdx = historyIndex + 1;
    setHistoryIndex(nextIdx);
    setBoard(history[nextIdx]);
  }, [history, historyIndex]);

  // Global keyboard shortcuts for Undo/Redo and Delete
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT';
      if (isTyping) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const blockTotal =
          selectedComponentIds.length + selectedViaIds.length + selectedTraceIds.length;
        if (blockTotal > 1) {
          const compSet = new Set(selectedComponentIds);
          const viaSet = new Set(selectedViaIds);
          const traceSet = new Set(selectedTraceIds);
          commitBoardChange((prev) => {
            const remainingComps = prev.components.filter((c) => !compSet.has(c.id));
            const remainingVias = prev.vias.filter((v) => !viaSet.has(v.id));
            const synced = syncThroughHolePinVias(remainingComps, remainingVias, DEFAULT_VIA_DIAMETER);
            return {
              ...prev,
              components: synced.components,
              vias: synced.vias,
              traces: prev.traces.filter((t) => !traceSet.has(t.id)),
            };
          });
          setSelectedComponentIds([]);
          setSelectedViaIds([]);
          setSelectedTraceIds([]);
          setSelectedComponentId(null);
          setSelectedPinId(null);
          setSelectedViaId(null);
          setSelectedTraceId(null);
          showToast(`Deleted ${blockTotal} selected elements`);
        } else if (selectedTraceId) {
          commitBoardChange((prev) => ({
            ...prev,
            traces: prev.traces.filter((t) => t.id !== selectedTraceId),
          }));
          setSelectedTraceId(null);
          setSelectedTraceIds([]);
        } else if (selectedViaId) {
          commitBoardChange((prev) => {
            const target = prev.vias.find((v) => v.id === selectedViaId);
            const nextComps =
              target?.pinId
                ? prev.components.map((c) => ({
                    ...c,
                    pins: c.pins.map((p) =>
                      p.id === target.pinId ? { ...p, isThroughHole: false } : p
                    ),
                  }))
                : prev.components;
            return {
              ...prev,
              components: nextComps,
              vias: prev.vias.filter((v) => v.id !== selectedViaId),
            };
          });
          setSelectedViaId(null);
          setSelectedViaIds([]);
        } else if (selectedZoneId) {
          commitBoardChange((prev) => ({
            ...prev,
            zones: (prev.zones ?? []).filter((z) => z.id !== selectedZoneId),
          }));
          setSelectedZoneId(null);
          showToast('Copper zone removed');
        } else if (selectedComponentId) {
          commitBoardChange((prev) => {
            const synced = syncThroughHolePinVias(
              prev.components.filter((c) => c.id !== selectedComponentId),
              prev.vias,
              DEFAULT_VIA_DIAMETER
            );
            return {
              ...prev,
              components: synced.components,
              vias: synced.vias,
            };
          });
          setSelectedComponentId(null);
          setSelectedComponentIds([]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    selectedTraceId,
    selectedViaId,
    selectedZoneId,
    selectedComponentId,
    selectedComponentIds,
    selectedViaIds,
    selectedTraceIds,
    commitBoardChange,
    showToast,
  ]);

  const handleLoadCustomPhotos = (params: {
    projectName: string;
    topImageUrl: string;
    bottomImageUrl: string;
    width: number;
    height: number;
    netlistJsonText?: string;
  }) => {
    let custom: ProjectBoardData = {
      ...EMPTY_BOARD,
      projectName: params.projectName,
      boardWidth: params.width,
      boardHeight: params.height,
      topImageUrl: params.topImageUrl,
      bottomImageUrl: params.bottomImageUrl,
    };

    let presetStatsMsg: string | null = null;
    let presetParseError: string | null = null;
    if (params.netlistJsonText) {
      try {
        const imported = parseAndMergeNetlistJson(params.netlistJsonText, custom);
        custom = imported.nextBoard;
        presetStatsMsg = `Loaded ${params.projectName} (${custom.components.length} parts, ${custom.nets.length} nets, ${custom.traces.length} wires, ${custom.vias.length} vias).`;
      } catch (err) {
        presetParseError =
          err instanceof Error ? err.message : 'Failed to parse preset netlist';
      }
    }

    setBoard(custom);
    setHistory([custom]);
    setHistoryIndex(0);
    setViewMode('top');
    setActiveLayer('top');
    setToolMode('select');
    setSelectedComponentId(null);
    setSelectedPinId(null);
    setPlacingPinForComponentId(null);
    setSelectedViaId(null);
    setSelectedTraceId(null);
    setSelectedZoneId(null);
    setSelectedComponentIds([]);
    setSelectedViaIds([]);
    setSelectedTraceIds([]);
    setSelectedNetId(null);
    setVisibility({ showParts: true, showTraces: true, showVias: true, showZones: true });
    setAuditReport(null);
    setAiError(presetParseError);
    setScanLogs([]);
    setScanProgress(INITIAL_SCAN_PROGRESS);
    setLauncherOpen(false);
    showToast(
      presetStatsMsg ?? 'Custom PCB loaded. Use 4-Point Fiducial Alignment or AI Scan Board.'
    );
  };

  const handleViewModeChange = (mode: ViewMode) => {
    setViewMode(mode);
    if (mode === 'top') setActiveLayer('top');
    else if (mode === 'bottom') setActiveLayer('bottom');
    else if (mode === 'schematic') setPlacingPinForComponentId(null);
  };

  const handleTransformChange = (nextTransform: LayerTransform) => {
    setBoard((prev) => ({ ...prev, transform: nextTransform }));
  };

  const handleStartFiducialCalibration = () => {
    if (!board.bottomImageUrl) {
      showToast('Load a Bottom PCB photo first to run 4-Point Fiducial Alignment.');
      return;
    }
    setToolMode('fiducial');
    setViewMode('top');
    setActiveLayer('top');
    setFiducialStage({ side: 'top', index: 0 });
    setBoard((prev) => ({
      ...prev,
      transform: {
        ...prev.transform,
        offsetX: 0,
        offsetY: 0,
        rotationDeg: 0,
        scale: 1,
        homographyMatrix: null,
        homographyRmsError: null,
      },
      fiducials: prev.fiducials.map((f) => ({ ...f, top: null, bottom: null })),
    }));
    showToast('Click F1–F4 on TOP layer (e.g. TL → TR → BR → BL).');
  };

  const handleToolModeChange = (nextTool: ToolMode) => {
    if (nextTool !== 'select') {
      setPlacingPinForComponentId(null);
    }
    if (nextTool === 'fiducial') {
      handleStartFiducialCalibration();
      return;
    }
    setToolMode(nextTool);
  };

  const handleClearHomography = () => {
    commitBoardChange((prev) => ({
      ...prev,
      transform: {
        ...prev.transform,
        homographyMatrix: null,
        homographyRmsError: null,
      },
    }));
  };

  const handleFiducialClick = (rawPoint: Point2D) => {
    const { side, index } = fiducialStage;
    const nextFiducials: FiducialPair[] = board.fiducials.map((f, i) =>
      i === index ? { ...f, [side]: rawPoint } : f
    );

    if (side === 'top') {
      if (index < 3) {
        setBoard((prev) => ({ ...prev, fiducials: nextFiducials }));
        setFiducialStage({ side: 'top', index: index + 1 });
      } else {
        setBoard((prev) => ({ ...prev, fiducials: nextFiducials }));
        setFiducialStage({ side: 'bottom', index: 0 });
        setViewMode('bottom');
        setActiveLayer('bottom');
        showToast('Top 4 fiducials captured. Now click matching F1–F4 in the same order on Bottom.');
      }
      return;
    }

    // Bottom side
    if (index < 3) {
      setBoard((prev) => ({ ...prev, fiducials: nextFiducials }));
      setFiducialStage({ side: 'bottom', index: index + 1 });
    } else {
      // Solve 2D projective homography from raw unmirrored Bottom natural pixels -> Canonical Top pixels
      const srcPts = nextFiducials.map((f) => f.bottom!);
      const dstPts = nextFiducials.map((f) => f.top!);
      const solved = computeHomography4Points(srcPts, dstPts);

      commitBoardChange((prev) => ({
        ...prev,
        fiducials: nextFiducials,
        transform: {
          ...prev.transform,
          offsetX: 0,
          offsetY: 0,
          rotationDeg: 0,
          scale: 1,
          homographyMatrix: solved ? solved.matrix : null,
          homographyRmsError: solved ? Number(solved.rmsError.toFixed(3)) : null,
        },
      }));
      setToolMode('select');
      if (solved) {
        setViewMode('xray');
        appendScanLog(
          'CAL',
          'success',
          `4-Point Homography locked (RMS ${solved.rmsError.toFixed(3)} px)`
        );
        showToast(`4-Point Homography locked (RMS ${solved.rmsError.toFixed(2)} px)`);
      } else {
        appendScanLog(
          'CAL',
          'error',
          '4-Point Homography rejected: points are collinear or clicked in crossed/mismatched order.'
        );
        showToast(
          'Invalid F1–F4 points (collinear or crossed order). Click F1–F4 in matching corner order on Top & Bottom.'
        );
      }
    }
  };

  // Nets CRUD
  const createNetObject = useCallback(
    (existingNets: NetOverlay[], customName?: string): NetOverlay => {
      const idx = existingNets.length + 1;
      return {
        id: `net_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        name: customName || `NET_${String(idx).padStart(3, '0')}`,
        color: NET_PALETTE[(idx - 1) % NET_PALETTE.length],
        visible: true,
      };
    },
    []
  );

  const handleAddNet = (name: string) => {
    const newNet = createNetObject(board.nets, name);
    commitBoardChange((prev) => ({
      ...prev,
      nets: [...prev.nets, newNet],
    }));
    setSelectedNetId(newNet.id);
  };

  const handleRenameNet = (netId: string, newName: string) => {
    commitBoardChange((prev) => ({
      ...prev,
      nets: prev.nets.map((n) => (n.id === netId ? { ...n, name: newName } : n)),
    }));
  };

  const handleToggleNetVisibility = (netId: string) => {
    setBoard((prev) => ({
      ...prev,
      nets: prev.nets.map((n) => (n.id === netId ? { ...n, visible: !n.visible } : n)),
    }));
  };

  const handleSetAllNetsVisible = (visible: boolean) => {
    setBoard((prev) => ({
      ...prev,
      nets: prev.nets.map((n) => (n.visible === visible ? n : { ...n, visible })),
    }));
  };

  const handleDeleteNet = (netId: string) => {
    const deletedZoneIds = new Set(
      (board.zones ?? []).filter((z) => z.netId === netId).map((z) => z.id)
    );
    commitBoardChange((prev) => ({
      ...prev,
      nets: prev.nets.filter((n) => n.id !== netId),
      traces: prev.traces.filter((t) => t.netId !== netId),
      vias: prev.vias.filter((v) => v.netId !== netId),
      zones: (prev.zones ?? []).filter((z) => z.netId !== netId),
      components: prev.components.map((c) => ({
        ...c,
        pins: c.pins.map((p) => (p.netId === netId ? { ...p, netId: null } : p)),
      })),
    }));
    if (selectedNetId === netId) setSelectedNetId(null);
    if (selectedZoneId && deletedZoneIds.has(selectedZoneId)) setSelectedZoneId(null);
  };

  // Trace & Via Routing
  const handleCommitTrace = useCallback(
    (params: {
      points: Point2D[];
      side: BoardSide;
      netId: string | null;
      startPinId?: string;
      endPinId?: string;
      mergeWithNetId?: string;
    }): string => {
      let resolvedNetId = params.netId;
      let createdNet: NetOverlay | null = null;

      if (!resolvedNetId) {
        createdNet = createNetObject(board.nets);
        resolvedNetId = createdNet.id;
      }

      const newTrace: TraceSegment = {
        id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        netId: resolvedNetId,
        side: params.side,
        points: params.points,
        width: 4.5,
        startPinId: params.startPinId,
        endPinId: params.endPinId,
      };

      const mergeSource = params.mergeWithNetId;

      commitBoardChange((prev) => {
        let nextNets = createdNet ? [...prev.nets, createdNet] : [...prev.nets];
        let nextTraces = [...prev.traces, newTrace];
        let nextVias = [...prev.vias];
        let nextComponents = prev.components.map((c) => ({
          ...c,
          pins: c.pins.map((p) => {
            if (p.id === params.startPinId || p.id === params.endPinId) {
              return { ...p, netId: resolvedNetId };
            }
            return p;
          }),
        }));

        // Merge nets if trace joined two differently-named nets
        if (mergeSource && mergeSource !== resolvedNetId) {
          nextNets = nextNets.filter((n) => n.id !== mergeSource);
          nextTraces = nextTraces.map((t) =>
            t.netId === mergeSource ? { ...t, netId: resolvedNetId! } : t
          );
          nextVias = nextVias.map((v) =>
            v.netId === mergeSource ? { ...v, netId: resolvedNetId! } : v
          );
          nextComponents = nextComponents.map((c) => ({
            ...c,
            pins: c.pins.map((p) =>
              p.netId === mergeSource ? { ...p, netId: resolvedNetId! } : p
            ),
          }));
        }

        const reconciled = reconcilePinNetsFromTracesAndVias(
          nextComponents,
          nextTraces,
          nextVias,
          nextNets
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );

        return {
          ...prev,
          nets: nextNets,
          traces: nextTraces,
          vias: synced.vias,
          components: synced.components,
        };
      });

      setSelectedNetId(resolvedNetId);
      return resolvedNetId;
    },
    [board.nets, commitBoardChange, createNetObject]
  );

  const handlePlaceViaAndFlip = useCallback(
    (x: number, y: number, activeTraceNetId?: string | null): string => {
      let resolvedNetId = activeTraceNetId || selectedNetId;
      let createdNet: NetOverlay | null = null;
      if (!resolvedNetId) {
        createdNet = createNetObject(board.nets);
        resolvedNetId = createdNet.id;
      }

      const via: ViaPoint = {
        id: `via_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        netId: resolvedNetId,
        x,
        y,
        diameter: DEFAULT_VIA_DIAMETER,
        label: `V${board.vias.length + 1}`,
      };

      commitBoardChange((prev) => {
        const nextNets = createdNet ? [...prev.nets, createdNet] : prev.nets;
        const reconciled = reconcilePinNetsFromTracesAndVias(
          prev.components,
          prev.traces,
          [...prev.vias, via],
          nextNets
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          nets: nextNets,
          components: synced.components,
          vias: synced.vias,
        };
      });

      const nextLayer: BoardSide = activeLayer === 'top' ? 'bottom' : 'top';
      setActiveLayer(nextLayer);
      if (viewMode === 'top' || viewMode === 'bottom') {
        setViewMode(nextLayer);
      }
      setSelectedNetId(resolvedNetId);
      showToast(`Via ${via.label} placed at (${Math.round(x)}, ${Math.round(y)}) · Flipped to ${nextLayer.toUpperCase()}`);
      return resolvedNetId;
    },
    [
      activeLayer,
      board.nets,
      board.vias.length,
      commitBoardChange,
      createNetObject,
      selectedNetId,
      showToast,
      viewMode,
    ]
  );

  const handleAddVia = useCallback(
    (x: number, y: number, netIdOverride?: string | null): ViaPoint => {
      let resolvedNetId = netIdOverride || selectedNetId;
      let createdNet: NetOverlay | null = null;
      if (!resolvedNetId) {
        createdNet = createNetObject(board.nets);
        resolvedNetId = createdNet.id;
      }

      const via: ViaPoint = {
        id: `via_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        netId: resolvedNetId,
        x,
        y,
        diameter: DEFAULT_VIA_DIAMETER,
        label: `V${board.vias.length + 1}`,
      };

      commitBoardChange((prev) => {
        const nextNets = createdNet ? [...prev.nets, createdNet] : prev.nets;
        const reconciled = reconcilePinNetsFromTracesAndVias(
          prev.components,
          prev.traces,
          [...prev.vias, via],
          nextNets
        );
        const zoneReconciled = reconcileCopperZonesWithViasAndPins(
          reconciled.components,
          reconciled.vias,
          prev.zones ?? [],
          nextNets
        );
        const synced = syncThroughHolePinVias(
          zoneReconciled.components,
          zoneReconciled.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          nets: nextNets,
          components: synced.components,
          vias: synced.vias,
        };
      });

      setSelectedViaId(via.id);
      setSelectedViaIds([via.id]);
      setSelectedComponentId(null);
      setSelectedComponentIds([]);
      setSelectedTraceId(null);
      setSelectedTraceIds([]);
      setSelectedZoneId(null);
      setSelectedNetId(resolvedNetId);
      showToast(`Via ${via.label} added at (${Math.round(x)}, ${Math.round(y)})`);
      return via;
    },
    [board.nets, board.vias.length, commitBoardChange, createNetObject, selectedNetId, showToast]
  );

  const handleRelocateVia = useCallback(
    (viaId: string, nextX: number, nextY: number) => {
      const clampedX = Math.max(0, Math.min(board.boardWidth, nextX));
      const clampedY = Math.max(0, Math.min(board.boardHeight, nextY));
      commitBoardChange((prev) => {
        const target = prev.vias.find((v) => v.id === viaId);
        if (!target) return prev;
        const oldX = target.x;
        const oldY = target.y;
        const movedVias = prev.vias.map((v) =>
          v.id === viaId ? { ...v, x: clampedX, y: clampedY } : v
        );
        const zoneReconciled = reconcileCopperZonesWithViasAndPins(
          prev.components,
          movedVias,
          prev.zones ?? [],
          prev.nets
        );
        return {
          ...prev,
          components: zoneReconciled.components,
          vias: zoneReconciled.vias,
          traces: prev.traces.map((tr) => {
            let changed = false;
            const pts = tr.points.map((pt, idx) => {
              const isEndpoint = idx === 0 || idx === tr.points.length - 1;
              if (
                isEndpoint &&
                tr.netId === target.netId &&
                Math.hypot(pt.x - oldX, pt.y - oldY) <= 4
              ) {
                changed = true;
                return { x: clampedX, y: clampedY };
              }
              return pt;
            });
            return changed ? { ...tr, points: pts } : tr;
          }),
        };
      });
    },
    [board.boardHeight, board.boardWidth, commitBoardChange]
  );

  const handleUpdateVia = useCallback(
    (viaId: string, patch: Partial<ViaPoint>) => {
      commitBoardChange((prev) => {
        const target = prev.vias.find((v) => v.id === viaId);
        if (!target) return prev;
        const nextX =
          typeof patch.x === 'number'
            ? Math.max(0, Math.min(prev.boardWidth, patch.x))
            : target.x;
        const nextY =
          typeof patch.y === 'number'
            ? Math.max(0, Math.min(prev.boardHeight, patch.y))
            : target.y;
        const moved = nextX !== target.x || nextY !== target.y;

        const nextVias = prev.vias.map((v) =>
          v.id === viaId ? { ...v, ...patch, x: nextX, y: nextY } : v
        );
        const nextComponents =
          typeof patch.netId === 'string'
            ? prev.components.map((c) => ({
                ...c,
                pins: c.pins.map((p) => {
                  const isLinkedPin =
                    (target.pinId && p.id === target.pinId) ||
                    Math.hypot(p.x - nextX, p.y - nextY) <= 9;
                  if (isLinkedPin && (!p.netId || p.netId === target.netId || p.id === target.pinId)) {
                    return { ...p, netId: patch.netId || null };
                  }
                  return p;
                }),
              }))
            : prev.components;

        const nextTraces = moved
          ? prev.traces.map((tr) => {
              let changed = false;
              const pts = tr.points.map((pt, idx) => {
                const isEndpoint = idx === 0 || idx === tr.points.length - 1;
                if (
                  isEndpoint &&
                  tr.netId === target.netId &&
                  Math.hypot(pt.x - target.x, pt.y - target.y) <= 4
                ) {
                  changed = true;
                  return { x: nextX, y: nextY };
                }
                return pt;
              });
              return changed ? { ...tr, points: pts } : tr;
            })
          : prev.traces;

        const syncedPre = syncThroughHolePinVias(nextComponents, nextVias, DEFAULT_VIA_DIAMETER);
        const zoneReconciled = reconcileCopperZonesWithViasAndPins(
          syncedPre.components,
          syncedPre.vias,
          prev.zones ?? [],
          prev.nets
        );
        const synced = syncThroughHolePinVias(
          zoneReconciled.components,
          zoneReconciled.vias,
          DEFAULT_VIA_DIAMETER
        );

        return {
          ...prev,
          components: synced.components,
          vias: synced.vias,
          traces: nextTraces,
        };
      });
    },
    [commitBoardChange]
  );

  const handleDeleteVia = useCallback(
    (viaId: string) => {
      commitBoardChange((prev) => {
        const target = prev.vias.find((v) => v.id === viaId);
        const nextComps =
          target?.pinId
            ? prev.components.map((c) => ({
                ...c,
                pins: c.pins.map((p) =>
                  p.id === target.pinId ? { ...p, isThroughHole: false } : p
                ),
              }))
            : prev.components;
        return {
          ...prev,
          components: nextComps,
          vias: prev.vias.filter((v) => v.id !== viaId),
        };
      });
      setSelectedViaId((curr) => (curr === viaId ? null : curr));
      setSelectedViaIds((curr) => curr.filter((id) => id !== viaId));
      showToast('Via removed');
    },
    [commitBoardChange, showToast]
  );

  // Component Inspector Actions
  const handleUpdateComponent = (id: string, patch: Partial<DetectedComponent>) => {
    commitBoardChange((prev) => {
      const updated = prev.components.map((c) => (c.id === id ? { ...c, ...patch } : c));
      const synced = syncThroughHolePinVias(updated, prev.vias, DEFAULT_VIA_DIAMETER);
      return {
        ...prev,
        components: synced.components,
        vias: synced.vias,
      };
    });
  };

  const handleToggleComponentVisibility = useCallback((id: string) => {
    setBoard((prev) => ({
      ...prev,
      components: prev.components.map((c) =>
        c.id === id ? { ...c, visible: c.visible === false ? true : false } : c
      ),
    }));
  }, []);

  const handleToggleViaVisibility = useCallback((viaId: string) => {
    setBoard((prev) => ({
      ...prev,
      vias: prev.vias.map((v) =>
        v.id === viaId ? { ...v, visible: v.visible === false ? true : false } : v
      ),
    }));
  }, []);

  const handleUpdateComponentBbox = useCallback(
    (id: string, bbox: { x: number; y: number; width: number; height: number }) => {
      commitBoardChange((prev) => ({
        ...prev,
        components: prev.components.map((c) => (c.id === id ? { ...c, bbox } : c)),
      }));
    },
    [commitBoardChange]
  );

  const handleUpdateComponentLabelOffset = useCallback(
    (id: string, labelOffset: Point2D | undefined) => {
      commitBoardChange((prev) => ({
        ...prev,
        components: prev.components.map((c) =>
          c.id === id ? { ...c, labelOffset } : c
        ),
      }));
    },
    [commitBoardChange]
  );

  const handleMoveComponentPin = useCallback(
    (compId: string, pinId: string, nextX: number, nextY: number) => {
      const clampedX = Math.max(0, Math.min(board.boardWidth, nextX));
      const clampedY = Math.max(0, Math.min(board.boardHeight, nextY));
      commitBoardChange((prev) => {
        const comp = prev.components.find((c) => c.id === compId);
        const pin = comp?.pins.find((p) => p.id === pinId);
        if (!comp || !pin) return prev;
        const oldX = pin.x;
        const oldY = pin.y;
        const moved = oldX !== clampedX || oldY !== clampedY;
        if (!moved) return prev;

        const nextComps = prev.components.map((c) =>
          c.id === compId
            ? {
                ...c,
                pins: c.pins.map((p) =>
                  p.id === pinId ? { ...p, x: clampedX, y: clampedY } : p
                ),
              }
            : c
        );
        const syncedPre = syncThroughHolePinVias(nextComps, prev.vias, DEFAULT_VIA_DIAMETER);
        const zoneReconciled = reconcileCopperZonesWithViasAndPins(
          syncedPre.components,
          syncedPre.vias,
          prev.zones ?? [],
          prev.nets
        );
        const synced = syncThroughHolePinVias(
          zoneReconciled.components,
          zoneReconciled.vias,
          DEFAULT_VIA_DIAMETER
        );

        return {
          ...prev,
          components: synced.components,
          vias: synced.vias,
          traces: prev.traces.map((tr) => {
            if ((tr.side !== comp.side && !pin.isThroughHole) || tr.points.length < 2) return tr;
            let changed = false;
            const pts = tr.points.map((pt, idx) => {
              const isStart = idx === 0;
              const isEnd = idx === tr.points.length - 1;
              if (!isStart && !isEnd) return pt;
              const matchesId =
                (isStart && tr.startPinId === pinId) || (isEnd && tr.endPinId === pinId);
              const matchesPos =
                (!pin.netId || tr.netId === pin.netId) &&
                Math.hypot(pt.x - oldX, pt.y - oldY) <= 6;
              if (matchesId || matchesPos) {
                changed = true;
                return { x: clampedX, y: clampedY };
              }
              return pt;
            });
            return changed ? { ...tr, points: pts } : tr;
          }),
        };
      });
    },
    [board.boardHeight, board.boardWidth, commitBoardChange]
  );

  const handleDeleteComponent = (id: string) => {
    commitBoardChange((prev) => {
      const synced = syncThroughHolePinVias(
        prev.components.filter((c) => c.id !== id),
        prev.vias,
        DEFAULT_VIA_DIAMETER
      );
      return {
        ...prev,
        components: synced.components,
        vias: synced.vias,
      };
    });
    if (selectedComponentId === id) {
      setSelectedComponentId(null);
      setSelectedPinId(null);
    }
    if (placingPinForComponentId === id) {
      setPlacingPinForComponentId(null);
    }
    setSelectedComponentIds((curr) => curr.filter((cid) => cid !== id));
  };

  const handleAssignPinNet = (compId: string, pinId: string, netId: string | null) => {
    commitBoardChange((prev) => {
      const updated = prev.components.map((c) =>
        c.id === compId
          ? {
              ...c,
              pins: c.pins.map((p) => (p.id === pinId ? { ...p, netId } : p)),
            }
          : c
      );
      const synced = syncThroughHolePinVias(updated, prev.vias, DEFAULT_VIA_DIAMETER);
      return {
        ...prev,
        components: synced.components,
        vias: synced.vias,
      };
    });
  };

  const handleTogglePlacePinMode = useCallback(
    (compId: string) => {
      if (placingPinForComponentId === compId) {
        setPlacingPinForComponentId(null);
        return;
      }
      const comp = board.components.find((c) => c.id === compId);
      if (!comp) return;
      if (viewMode === 'schematic') {
        setViewMode(comp.side);
        setActiveLayer(comp.side);
      }
      setToolMode('select');
      setPlacingPinForComponentId(compId);
      showToast(`Click on PCB pad to add pin to ${comp.designator} (Esc to cancel).`);
    },
    [board.components, placingPinForComponentId, showToast, viewMode]
  );

  const handleAddComponentPin = useCallback(
    (compId: string, coords?: Point2D) => {
      const targetComp = board.components.find((c) => c.id === compId);
      if (!targetComp) return;

      const existingNums = new Set(targetComp.pins.map((p) => p.pinNumber.trim()));
      const numericVals = targetComp.pins
        .map((p) => Number.parseInt(p.pinNumber, 10))
        .filter((n) => Number.isFinite(n) && n > 0);
      let candidateNum =
        numericVals.length > 0 ? Math.max(...numericVals) + 1 : targetComp.pins.length + 1;
      while (existingNums.has(String(candidateNum))) {
        candidateNum++;
      }
      const nextPinNumber = String(candidateNum);

      let targetX = coords?.x;
      let targetY = coords?.y;

      if (typeof targetX !== 'number' || typeof targetY !== 'number') {
        const { x, y, width, height } = targetComp.bbox;
        const cx = x + width / 2;
        const cy = y + height / 2;
        const pad = 4;
        const candidates: Point2D[] = [
          { x: cx, y: cy },
          { x: cx, y: y + height - pad },
          { x: cx, y: y + pad },
          { x: x + pad, y: cy },
          { x: x + width - pad, y: cy },
          { x: x + width * 0.25, y: y + height - pad },
          { x: x + width * 0.75, y: y + height - pad },
          { x: x + width * 0.25, y: y + pad },
          { x: x + width * 0.75, y: y + pad },
        ];
        const totalSlots = targetComp.pins.length + 2;
        for (let i = 0; i < totalSlots; i++) {
          const frac = (i + 0.5) / totalSlots;
          candidates.push({ x: x + frac * width, y: cy });
          candidates.push({ x: x + frac * width, y: y + height - pad });
          candidates.push({ x: cx, y: y + frac * height });
        }
        const free = candidates.find((pt) =>
          targetComp.pins.every((p) => Math.hypot(p.x - pt.x, p.y - pt.y) >= 10)
        );
        if (free) {
          targetX = free.x;
          targetY = free.y;
        } else {
          const idx = targetComp.pins.length;
          targetX = cx + ((idx % 3) - 1) * 10;
          targetY = cy + (Math.floor(idx / 3) % 2 === 0 ? 8 : -8);
        }
      }

      const clampedX = Math.round(Math.max(0, Math.min(board.boardWidth, targetX)) * 10) / 10;
      const clampedY = Math.round(Math.max(0, Math.min(board.boardHeight, targetY)) * 10) / 10;
      const isTht =
        isComponentThroughHolePackage(targetComp.package, targetComp.category) ||
        targetComp.pins.some((p) => p.isThroughHole === true);

      const newPin: PinDefinition = {
        id: `${targetComp.id}_p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        pinNumber: nextPinNumber,
        pinName: nextPinNumber,
        pinType: 'passive',
        netId: null,
        x: clampedX,
        y: clampedY,
        isThroughHole: isTht,
      };

      commitBoardChange((prev) => {
        const updatedComps = prev.components.map((c) =>
          c.id === compId ? { ...c, pins: [...c.pins, newPin] } : c
        );
        const reconciled = reconcilePinNetsFromTracesAndVias(
          updatedComps,
          prev.traces,
          prev.vias,
          prev.nets
        );
        const zoneReconciled = reconcileCopperZonesWithViasAndPins(
          reconciled.components,
          reconciled.vias,
          prev.zones ?? [],
          prev.nets
        );
        const synced = syncThroughHolePinVias(
          zoneReconciled.components,
          zoneReconciled.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          components: synced.components,
          vias: synced.vias,
        };
      });

      setSelectedPinId(newPin.id);
      setPlacingPinForComponentId(null);
      showToast(`Added Pin ${newPin.pinNumber} to ${targetComp.designator}`);
    },
    [board.boardHeight, board.boardWidth, board.components, commitBoardChange, showToast]
  );

  const handleUpdateComponentPin = useCallback(
    (
      compId: string,
      pinId: string,
      patch: Partial<Pick<PinDefinition, 'pinNumber' | 'pinName' | 'pinType' | 'isThroughHole'>>
    ) => {
      commitBoardChange((prev) => {
        const updatedComps = prev.components.map((c) =>
          c.id === compId
            ? {
                ...c,
                pins: c.pins.map((p) => (p.id === pinId ? { ...p, ...patch } : p)),
              }
            : c
        );
        const synced = syncThroughHolePinVias(
          updatedComps,
          prev.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          components: synced.components,
          vias: synced.vias,
        };
      });
    },
    [commitBoardChange]
  );

  const handleDeleteComponentPin = useCallback(
    (compId: string, pinId: string) => {
      const targetComp = board.components.find((c) => c.id === compId);
      const targetPin = targetComp?.pins.find((p) => p.id === pinId);
      if (!targetComp || !targetPin) return;
      if (targetComp.pins.length <= 1) {
        showToast(`${targetComp.designator} must keep at least 1 pin.`);
        return;
      }

      commitBoardChange((prev) => {
        const nextComps = prev.components.map((c) =>
          c.id === compId
            ? { ...c, pins: c.pins.filter((p) => p.id !== pinId) }
            : c
        );
        const nextTraces = prev.traces.map((tr) => {
          if (tr.startPinId !== pinId && tr.endPinId !== pinId) return tr;
          return {
            ...tr,
            startPinId: tr.startPinId === pinId ? undefined : tr.startPinId,
            endPinId: tr.endPinId === pinId ? undefined : tr.endPinId,
          };
        });
        const cleanedVias = prev.vias
          .filter(
            (v) =>
              !(
                v.id === `via_th_${pinId}` ||
                (v.isThroughHolePin && v.pinId === pinId)
              )
          )
          .map((v) =>
            v.pinId === pinId
              ? { ...v, pinId: undefined, componentId: undefined }
              : v
          );
        const synced = syncThroughHolePinVias(
          nextComps,
          cleanedVias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          components: synced.components,
          vias: synced.vias,
          traces: nextTraces,
        };
      });

      setSelectedPinId((curr) => (curr === pinId ? null : curr));
      setPendingRouteStartPin((curr) => (curr?.pinId === pinId ? null : curr));
      showToast(`Removed Pin ${targetPin.pinNumber} from ${targetComp.designator}`);
    },
    [board.components, commitBoardChange, showToast]
  );

  const handleStartRouteFromPin = (compId: string, pin: PinDefinition) => {
    setToolMode('trace');
    if (viewMode === 'schematic') {
      setViewMode(activeLayer);
    }
    setPendingRouteStartPin({
      compId,
      pinId: pin.id,
      x: pin.x,
      y: pin.y,
      netId: pin.netId,
    });
    if (pin.netId) setSelectedNetId(pin.netId);
    showToast(`Routing from pin ${pin.pinNumber} (${pin.pinName}). Click trace path or press X for Via.`);
  };

  const handleExtractTraces = useCallback(
    async (silent = false, overrideComponents?: DetectedComponent[]) => {
      const layerCanvas = canvasRef.current?.getLayerCanvas(activeLayer);
      if (!layerCanvas) {
        const msg =
          activeLayer === 'bottom' && !board.bottomImageUrl
            ? 'No bottom PCB photo loaded for trace extraction.'
            : `${activeLayer.toUpperCase()} layer canvas is still initializing. Please try again in a moment.`;
        appendScanLog('ERR', 'error', msg);
        if (!silent) {
          setAiError(msg);
        }
        return { tracesAdded: 0, netsAdded: 0 };
      }

      const startedAt = Date.now();
      setIsExtractingTraces(true);
      setAiError(null);
      if (!silent) {
        setScanProgress({
          active: true,
          percent: 20,
          stage: `Tracing ${activeLayer.toUpperCase()}`,
          startedAt,
          elapsedMs: 0,
        });
        appendScanLog(
          'TRACE',
          'progress',
          `Extracting copper traces on ${activeLayer.toUpperCase()} layer (${board.boardWidth}×${board.boardHeight} px)...`
        );
        await yieldUiFrame();
      }

      try {
        const currentComponents = overrideComponents ?? board.components;
        const netOffset = computeNextNetOffset(
          board.nets,
          board.traces,
          board.vias,
          currentComponents,
          activeLayer
        );

        if (!silent) {
          setScanProgress((prev) => ({
            ...prev,
            percent: 60,
            stage: `Skeletonizing ${activeLayer.toUpperCase()} copper`,
          }));
          await yieldUiFrame();
        }

        const oppositeLayerCanvas =
          canvasRef.current?.getLayerCanvas(activeLayer === 'top' ? 'bottom' : 'top') ?? null;
        const extracted = extractCopperTracesAndNets({
          sourceCanvas: layerCanvas,
          side: activeLayer,
          boardWidth: board.boardWidth,
          boardHeight: board.boardHeight,
          existingComponents: currentComponents,
          existingNetsCount: netOffset,
          oppositeLayerCanvas,
        });

        commitBoardChange((prev) => {
          // Replace previously CV-extracted traces/vias on this same side so repeated clicks stay clean
          const keptTraces = prev.traces.filter(
            (t) => !(t.side === activeLayer && t.id.startsWith('tr_cv_'))
          );
          const keptVias = prev.vias.filter(
            (v) => !v.id.startsWith(`via_cv_${activeLayer}_`)
          );
          const merged = mergeCrossLayerExtraction(
            prev.components,
            keptTraces,
            keptVias,
            extracted
          );

          const usedNetIds = new Set<string>([
            ...keptTraces.map((t) => t.netId),
            ...keptVias.filter((v) => !v.id.startsWith('via_th_') && v.netId).map((v) => v.netId),
          ]);
          merged.components.forEach((c) =>
            c.pins.forEach((p) => {
              if (p.netId) usedNetIds.add(p.netId);
            })
          );
          const keptNets = prev.nets.filter(
            (n) => !n.id.startsWith('net_cv_') || usedNetIds.has(n.id)
          );

          const nextNetsAll = [...keptNets, ...merged.nets];
          const syncedPre = syncThroughHolePinVias(
            merged.components,
            [...keptVias, ...merged.vias],
            DEFAULT_VIA_DIAMETER
          );
          const zoneReconciled = reconcileCopperZonesWithViasAndPins(
            syncedPre.components,
            syncedPre.vias,
            prev.zones ?? [],
            nextNetsAll
          );
          const synced = syncThroughHolePinVias(
            zoneReconciled.components,
            zoneReconciled.vias,
            DEFAULT_VIA_DIAMETER
          );

          return {
            ...prev,
            nets: nextNetsAll,
            traces: [...keptTraces, ...merged.traces],
            vias: synced.vias,
            components: synced.components,
          };
        });

        if (extracted.nets.length > 0) {
          setSelectedNetId(extracted.nets[0].id);
        }

        const assignedPinCount = Object.keys(extracted.pinNetAssignments).length;
        if (!silent) {
          const elapsedMs = Date.now() - startedAt;
          setScanProgress({
            active: false,
            percent: 100,
            stage: `Traces complete (${activeLayer.toUpperCase()})`,
            startedAt,
            elapsedMs,
          });
          const prismSummary = extracted.prismStats
            ? ` · mask:${extracted.prismStats.maskHue} · planes:${extracted.prismStats.planeCount} · pairedVias:${extracted.prismStats.pairedViaCount}`
            : '';
          appendScanLog(
            'DONE',
            'success',
            `Extracted ${extracted.traces.length} trace segments across ${extracted.nets.length} nets on ${activeLayer.toUpperCase()} layer`,
            `${extracted.vias.length} vias detected · ${assignedPinCount} pin net assignments${prismSummary}`
          );
          showToast(
            `Extracted ${extracted.traces.length} copper traces across ${extracted.nets.length} nets on ${activeLayer.toUpperCase()} layer.`
          );
        }
        return {
          tracesAdded: extracted.traces.length,
          netsAdded: extracted.nets.length,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Copper trace extraction failed';
        appendScanLog('ERR', 'error', message);
        setAiError(message);
        setScanProgress((prev) => ({
          ...prev,
          active: false,
          stage: 'Trace extraction failed',
          elapsedMs: Date.now() - startedAt,
        }));
        return { tracesAdded: 0, netsAdded: 0 };
      } finally {
        setIsExtractingTraces(false);
      }
    },
    [
      activeLayer,
      appendScanLog,
      board.boardHeight,
      board.boardWidth,
      board.bottomImageUrl,
      board.components,
      board.nets,
      board.traces,
      board.vias,
      commitBoardChange,
      showToast,
    ]
  );

  // Gemini Vision + Computer Vision Hybrid Board Scan (works directly on Top & Bottom views)
  const handleScanFullBoard = async () => {
    const targetSide: BoardSide = activeLayer;
    const layerCanvas = canvasRef.current?.getLayerCanvas(targetSide) ?? null;
    const fallbackSnapshot = canvasRef.current?.getActiveLayerSnapshotBase64() ?? null;

    if (targetSide === 'bottom' && !board.bottomImageUrl) {
      const msg = 'Bottom PCB image is not loaded yet. Upload a Bottom photo or switch to Top view.';
      appendScanLog('ERR', 'error', msg);
      setAiError(msg);
      return;
    }

    if (!layerCanvas && !fallbackSnapshot) {
      const msg = `${targetSide.toUpperCase()} PCB layer canvas is still initializing. Please wait a moment and retry.`;
      appendScanLog('ERR', 'error', msg);
      setAiError(msg);
      return;
    }

    const startedAt = Date.now();
    setIsScanningBoard(true);
    setAiError(null);
    setScanProgress({
      active: true,
      percent: 5,
      stage: `Initializing ${targetSide.toUpperCase()} scan`,
      startedAt,
      elapsedMs: 0,
    });
    appendScanLog(
      'INIT',
      'info',
      `Starting AI + CV scan on ${targetSide.toUpperCase()} layer (${board.boardWidth}×${board.boardHeight} px)`
    );
    await yieldUiFrame();

    try {
      setScanProgress((prev) => ({
        ...prev,
        percent: 14,
        stage: `CV pad & courtyard scan (${targetSide.toUpperCase()})`,
      }));
      appendScanLog(
        'CV',
        'progress',
        `Detecting copper pads, via holes, and silkscreen courtyards on ${targetSide.toUpperCase()}...`
      );
      await yieldUiFrame();

      const { pads: cvPads, proposals: cvProposals } = layerCanvas
        ? extractCvComponentProposals(layerCanvas, board.boardWidth, board.boardHeight, targetSide)
        : { pads: [], proposals: [] };

      appendScanLog(
        'CV',
        'success',
        `CV pass found ${cvPads.length} pads and ${cvProposals.length} candidate footprints`,
        targetSide === 'bottom' && cvProposals.length === 0
          ? 'Bare-copper / zero-SMD bottom footprints; proceeding to copper & AI check'
          : undefined
      );

      const rawDetectedAll: DetectedComponent[] = [];

      if (layerCanvas && cvProposals.length >= 1) {
        // CV-Anchored Contact Sheet mode: exact CV bboxes & pad-centered pins, zoomed VLM identification
        const proposalMap = new Map(cvProposals.map((p) => [p.id, p]));
        const sheets = createProposalContactSheets(
          layerCanvas,
          cvProposals,
          board.boardWidth,
          board.boardHeight,
          8
        );

        appendScanLog(
          'AI',
          'progress',
          `Prepared ${sheets.length} compact JPEG contact sheet batch(es) (${cvProposals.length} proposals)`
        );

        for (let bIdx = 0; bIdx < sheets.length; bIdx++) {
          const sheet = sheets[bIdx];
          const pct = Math.round(25 + ((bIdx + 0.5) / sheets.length) * 48);
          setScanProgress((prev) => ({
            ...prev,
            percent: pct,
            stage: `AI identifying batch ${bIdx + 1}/${sheets.length}`,
          }));
          const payloadKb = approxPayloadKb(sheet.sheetBase64);
          appendScanLog(
            'AI',
            'progress',
            `Sending Contact Sheet ${bIdx + 1}/${sheets.length} (${sheet.items.length} tiles, ~${payloadKb} KB) to AI Vision...`
          );

          const data = await postApiJson<{ results?: any[] }>('/api/ai/identify-proposals', {
            sheetBase64: sheet.sheetBase64,
            mimeType: sheet.mimeType,
            side: targetSide,
            items: sheet.items,
          });

          const results = Array.isArray(data.results) ? data.results : [];
          let matched = 0;
          let skipped = 0;
          for (const item of results) {
            if (item?.skip) {
              skipped++;
              continue;
            }
            const prop = proposalMap.get(Number(item?.proposalId));
            if (!prop) continue;
            rawDetectedAll.push(buildComponentFromProposal(prop, item, targetSide));
            matched++;
          }

          appendScanLog(
            'AI',
            'success',
            `Batch ${bIdx + 1}/${sheets.length} complete: ${matched} identified, ${skipped} skipped`
          );
        }
      } else if (layerCanvas) {
        const scanTiles =
          targetSide === 'top'
            ? [
                { label: 'LEFT_HALF', xmin: 0, ymin: 0, xmax: 620, ymax: 1000 },
                { label: 'RIGHT_HALF', xmin: 380, ymin: 0, xmax: 1000, ymax: 1000 },
              ]
            : [{ label: 'BOTTOM_FULL', xmin: 0, ymin: 0, xmax: 1000, ymax: 1000 }];

        for (let tIdx = 0; tIdx < scanTiles.length; tIdx++) {
          const tile = scanTiles[tIdx];
          const pct = Math.round(28 + ((tIdx + 0.5) / scanTiles.length) * 44);
          setScanProgress((prev) => ({
            ...prev,
            percent: pct,
            stage: `AI scanning ${tile.label}`,
          }));

          const { imageBase64, padHints, proposalHints, mapTileBoxToGlobalNorm } =
            createFramedScanView(
              layerCanvas,
              tile,
              cvPads,
              cvProposals,
              board.boardWidth,
              board.boardHeight
            );
          const payloadKb = approxPayloadKb(imageBase64);
          appendScanLog(
            'AI',
            'progress',
            `Sending framed ${targetSide.toUpperCase()} view ${tile.label} (${tIdx + 1}/${scanTiles.length}, ~${payloadKb} KB) to AI Vision...`
          );

          const data = await postApiJson<{ components?: any[] }>('/api/ai/detect-components', {
            imageBase64,
            mimeType: 'image/jpeg',
            side: targetSide,
            tileLabel: tile.label,
            padHints,
            proposalHints,
          });

          const rawList = Array.isArray(data.components) ? data.components : [];
          let addedFromTile = 0;
          for (const raw of rawList) {
            const [tymin = 100, txmin = 100, tymax = 200, txmax = 200] = Array.isArray(raw.box_2d)
              ? raw.box_2d
              : [100, 100, 200, 200];
            if (txmax <= txmin || tymax <= tymin) continue;
            const globalBox = mapTileBoxToGlobalNorm([
              Math.max(0, Math.min(1000, tymin)),
              Math.max(0, Math.min(1000, txmin)),
              Math.max(0, Math.min(1000, tymax)),
              Math.max(0, Math.min(1000, txmax)),
            ]);
            if (globalBox[3] <= globalBox[1] || globalBox[2] <= globalBox[0]) continue;
            rawDetectedAll.push(
              buildComponentFromGemini(
                { ...raw, box_2d: globalBox },
                board.boardWidth,
                board.boardHeight,
                targetSide
              )
            );
            addedFromTile++;
          }

          appendScanLog(
            'AI',
            'success',
            `Tile ${tile.label} finished: ${addedFromTile} component(s) parsed`
          );
        }
      } else if (fallbackSnapshot) {
        setScanProgress((prev) => ({
          ...prev,
          percent: 45,
          stage: `AI scanning ${targetSide.toUpperCase()} snapshot`,
        }));
        appendScanLog(
          'AI',
          'progress',
          `Sending fallback ${targetSide.toUpperCase()} snapshot (~${approxPayloadKb(fallbackSnapshot)} KB) to AI Vision...`
        );
        const data = await postApiJson<{ components?: any[] }>('/api/ai/detect-components', {
          imageBase64: fallbackSnapshot,
          mimeType: 'image/png',
          side: targetSide,
        });
        const rawList = Array.isArray(data.components) ? data.components : [];
        rawDetectedAll.push(
          ...rawList.map((raw: any) =>
            buildComponentFromGemini(raw, board.boardWidth, board.boardHeight, targetSide)
          )
        );
        appendScanLog('AI', 'success', `Snapshot complete: ${rawList.length} component(s) returned`);
      }

      setScanProgress((prev) => ({
        ...prev,
        percent: 78,
        stage: 'Deduplicating & snapping pins',
      }));
      await yieldUiFrame();

      const deduped = deduplicateDetectedComponents(rawDetectedAll);
      const refined = snapDetectedComponentsToCvPads(
        deduped,
        cvPads,
        board.boardWidth,
        board.boardHeight
      );

      const isKeptOnRescan = (c: DetectedComponent) =>
        c.side !== targetSide || c.id.startsWith('comp_manual_');
      const keptExisting = board.components.filter(isKeptOnRescan);
      const mergedDedup = deduplicateDetectedComponents([...keptExisting, ...refined]);
      const refinedIdSet = new Set(refined.map((r) => r.id));
      const uniqueNew = mergedDedup.filter((c) => refinedIdSet.has(c.id));
      const mergedComponentsForSnap = [...keptExisting, ...uniqueNew];

      appendScanLog(
        'REFINE',
        'info',
        `Retained ${uniqueNew.length} deduplicated ${targetSide.toUpperCase()} component(s) after pad snapping`
      );

      setScanProgress((prev) => ({
        ...prev,
        percent: 86,
        stage: `Tracing ${targetSide.toUpperCase()} copper`,
      }));
      appendScanLog(
        'TRACE',
        'progress',
        `Extracting copper traces, vias, and net connectivity on ${targetSide.toUpperCase()} layer...`
      );
      await yieldUiFrame();

      // Run client-side CV copper trace & pad extraction so real copper tracks are traced accurately
      const oppositeLayerCanvas =
        canvasRef.current?.getLayerCanvas(targetSide === 'top' ? 'bottom' : 'top') ?? null;
      const cvExtracted = layerCanvas
        ? extractCopperTracesAndNets({
            sourceCanvas: layerCanvas,
            side: targetSide,
            boardWidth: board.boardWidth,
            boardHeight: board.boardHeight,
            existingComponents: mergedComponentsForSnap,
            existingNetsCount: computeNextNetOffset(
              board.nets,
              board.traces,
              board.vias,
              mergedComponentsForSnap,
              targetSide
            ),
            oppositeLayerCanvas,
          })
        : { nets: [], traces: [], vias: [], pinNetAssignments: {}, prismStats: undefined };

      setScanProgress((prev) => ({
        ...prev,
        percent: 95,
        stage: 'Committing board netlist',
      }));
      await yieldUiFrame();

      commitBoardChange((prev) => {
        const prevKept = prev.components.filter(isKeptOnRescan);
        const prevKeptIds = new Set(prevKept.map((c) => c.id));
        const finalMerged = deduplicateDetectedComponents([...prevKept, ...uniqueNew]);
        const combinedComps = [
          ...prevKept,
          ...finalMerged.filter((c) => !prevKeptIds.has(c.id)),
        ];

        const keptTraces = prev.traces.filter(
          (t) => !(t.side === targetSide && t.id.startsWith('tr_cv_'))
        );
        const keptVias = prev.vias.filter(
          (v) => !v.id.startsWith(`via_cv_${targetSide}_`)
        );

        const merged = mergeCrossLayerExtraction(
          combinedComps,
          keptTraces,
          keptVias,
          cvExtracted
        );

        const usedNetIds = new Set<string>([
          ...keptTraces.map((t) => t.netId),
          ...keptVias.filter((v) => !v.id.startsWith('via_th_') && v.netId).map((v) => v.netId),
        ]);
        merged.components.forEach((c) =>
          c.pins.forEach((p) => {
            if (p.netId) usedNetIds.add(p.netId);
          })
        );

        const keptNets = prev.nets.filter(
          (n) => !n.id.startsWith('net_cv_') || usedNetIds.has(n.id)
        );
        const nextNetsAll = [...keptNets, ...merged.nets];
        const syncedPre = syncThroughHolePinVias(
          merged.components,
          [...keptVias, ...merged.vias],
          DEFAULT_VIA_DIAMETER
        );
        const zoneReconciled = reconcileCopperZonesWithViasAndPins(
          syncedPre.components,
          syncedPre.vias,
          prev.zones ?? [],
          nextNetsAll
        );
        const synced = syncThroughHolePinVias(
          zoneReconciled.components,
          zoneReconciled.vias,
          DEFAULT_VIA_DIAMETER
        );

        return {
          ...prev,
          components: synced.components,
          nets: nextNetsAll,
          traces: [...keptTraces, ...merged.traces],
          vias: synced.vias,
        };
      });

      const elapsedMs = Date.now() - startedAt;
      setScanProgress({
        active: false,
        percent: 100,
        stage: `${targetSide.toUpperCase()} scan complete`,
        startedAt,
        elapsedMs,
      });

      const prismDetail = cvExtracted.prismStats
        ? ` · mask:${cvExtracted.prismStats.maskHue} · planes:${cvExtracted.prismStats.planeCount} · pairedVias:${cvExtracted.prismStats.pairedViaCount}`
        : '';
      if (targetSide === 'bottom' && uniqueNew.length === 0) {
        appendScanLog(
          'DONE',
          'success',
          `BOTTOM scan complete in ${(elapsedMs / 1000).toFixed(1)}s: ${cvExtracted.traces.length} copper traces, ${cvExtracted.nets.length} nets`,
          `${cvExtracted.vias.length} vias linked · 0 duplicate bottom parts${prismDetail}`
        );
        showToast(
          `Extracted ${cvExtracted.traces.length} copper traces across ${cvExtracted.nets.length} nets on BOTTOM layer (no duplicate bottom components created).`
        );
      } else {
        appendScanLog(
          'DONE',
          'success',
          `${targetSide.toUpperCase()} scan complete in ${(elapsedMs / 1000).toFixed(1)}s: ${uniqueNew.length} parts, ${cvExtracted.traces.length} traces, ${cvExtracted.nets.length} nets`,
          `${cvExtracted.vias.length} vias linked${prismDetail}`
        );
        showToast(
          `Detected ${uniqueNew.length} parts, ${cvExtracted.traces.length} copper traces, and ${cvExtracted.nets.length} nets on ${targetSide.toUpperCase()} layer.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI scan failed';
      setAiError(msg);
      appendScanLog('ERR', 'error', msg);
      setScanProgress((prev) => ({
        ...prev,
        active: false,
        stage: `${targetSide.toUpperCase()} scan failed`,
        elapsedMs: Date.now() - startedAt,
      }));
    } finally {
      setIsScanningBoard(false);
    }
  };

  const identifyCrop = async (
    bbox: { x: number; y: number; width: number; height: number },
    croppedBase64: string,
    targetCompId?: string
  ) => {
    const startedAt = Date.now();
    setIsIdentifyingRegion(true);
    setAiError(null);
    setScanProgress({
      active: true,
      percent: 35,
      stage: `AI identifying selection`,
      startedAt,
      elapsedMs: 0,
    });
    appendScanLog(
      'AI',
      'progress',
      `Identifying selected region on ${activeLayer.toUpperCase()} layer (~${approxPayloadKb(croppedBase64)} KB)...`
    );

    try {
      const data = await postApiJson<any>('/api/ai/identify-region', {
        croppedImageBase64: croppedBase64,
        mimeType: 'image/jpeg',
        side: activeLayer,
      });

      if (targetCompId) {
        commitBoardChange((prev) => {
          const updated = prev.components.map((c) => {
            if (c.id !== targetCompId) return c;
            const pkg = String(data.package || c.package);
            const rawPins = Array.isArray(data.pins) ? data.pins : c.pins;
            const pins = layoutPinsAroundBbox(c.id, c.bbox, rawPins, pkg);
            return {
              ...c,
              designator: String(data.designator || c.designator),
              partNumber: String(data.partNumber || c.partNumber),
              package: pkg,
              topMarking: String(data.topMarking || c.topMarking),
              datasheetSummary: String(data.datasheetSummary || c.datasheetSummary),
              confidence: typeof data.confidence === 'number' ? data.confidence : c.confidence,
              pins,
            };
          });
          const synced = syncThroughHolePinVias(updated, prev.vias, DEFAULT_VIA_DIAMETER);
          return {
            ...prev,
            components: synced.components,
            vias: synced.vias,
          };
        });
        appendScanLog('DONE', 'success', `Identified ${data.designator}: ${data.partNumber}`);
        showToast(`Identified ${data.designator}: ${data.partNumber}`);
      } else {
        const comp = buildComponentFromGemini(
          data,
          board.boardWidth,
          board.boardHeight,
          activeLayer,
          bbox
        );
        commitBoardChange((prev) => {
          const synced = syncThroughHolePinVias(
            [...prev.components, comp],
            prev.vias,
            DEFAULT_VIA_DIAMETER
          );
          return {
            ...prev,
            components: synced.components,
            vias: synced.vias,
          };
        });
        setSelectedComponentId(comp.id);
        setSelectedComponentIds([comp.id]);
        setToolMode('select');
        appendScanLog('DONE', 'success', `Added ${comp.designator} (${comp.partNumber})`);
        showToast(`Added ${comp.designator} (${comp.partNumber})`);
      }

      setScanProgress({
        active: false,
        percent: 100,
        stage: 'Identification complete',
        startedAt,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI identify failed';
      setAiError(msg);
      appendScanLog('ERR', 'error', msg);
      setScanProgress((prev) => ({
        ...prev,
        active: false,
        stage: 'Identification failed',
        elapsedMs: Date.now() - startedAt,
      }));
    } finally {
      setIsIdentifyingRegion(false);
    }
  };

  const handleCreateComponentFromBox = (
    bbox: { x: number; y: number; width: number; height: number },
    croppedBase64: string
  ) => {
    identifyCrop(bbox, croppedBase64);
  };

  const handleIdentifySelectedComponent = (comp: DetectedComponent) => {
    const crop = canvasRef.current?.cropActiveLayerBbox(comp.bbox);
    if (!crop) return;
    identifyCrop(comp.bbox, crop, comp.id);
  };

  const handleRunAuditNetlist = async () => {
    const startedAt = Date.now();
    setIsAuditingNetlist(true);
    setAiError(null);
    setScanProgress({
      active: true,
      percent: 40,
      stage: 'Auditing netlist & ERC',
      startedAt,
      elapsedMs: 0,
    });
    appendScanLog(
      'AUDIT',
      'progress',
      `Running AI ERC & net naming audit across ${board.components.length} components and ${board.nets.length} nets...`
    );
    try {
      const data = await postApiJson<AuditReport>('/api/ai/audit-netlist', {
        components: board.components,
        nets: board.nets,
        traces: board.traces,
        vias: board.vias,
      });
      setAuditReport(data);
      setScanProgress({
        active: false,
        percent: 100,
        stage: 'ERC Audit complete',
        startedAt,
        elapsedMs: Date.now() - startedAt,
      });
      appendScanLog(
        'DONE',
        'success',
        `Netlist audit complete: ${data.netSuggestions.length} signal suggestions, ${data.findings.length} ERC findings`
      );
      showToast('AI Netlist & ERC audit complete');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Netlist audit failed';
      setAiError(msg);
      appendScanLog('ERR', 'error', msg);
      setScanProgress((prev) => ({
        ...prev,
        active: false,
        stage: 'Audit failed',
        elapsedMs: Date.now() - startedAt,
      }));
    } finally {
      setIsAuditingNetlist(false);
    }
  };

  const handleApplyNetSuggestion = (netId: string, suggestedName: string) => {
    handleRenameNet(netId, suggestedName);
    setAuditReport((prev) =>
      prev
        ? {
            ...prev,
            netSuggestions: prev.netSuggestions.filter((s) => s.netId !== netId),
          }
        : null
    );
  };

  const handleApplyAllNetSuggestions = () => {
    if (!auditReport) return;
    const renameMap = new Map(
      auditReport.netSuggestions.map((s) => [s.netId, s.suggestedName])
    );
    commitBoardChange((prev) => ({
      ...prev,
      nets: prev.nets.map((n) =>
        renameMap.has(n.id) ? { ...n, name: renameMap.get(n.id)! } : n
      ),
    }));
    setAuditReport((prev) => (prev ? { ...prev, netSuggestions: [] } : null));
    showToast('Applied all suggested signal net names');
  };

  // Exports
  const safeBaseName = (board.projectName || 'tracelens_board')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');

  const handleExportKiCad = async (wiringMode?: 'auto' | 'direct_all' | 'labels') => {
    try {
      const content = await generateKiCadSchematic(board, undefined, wiringMode);
      downloadTextFile(`${safeBaseName}.kicad_sch`, content, 'application/x-kicad-schematic');
      showToast(`Exported ${safeBaseName}.kicad_sch`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'KiCad export failed';
      setAiError(msg);
    }
  };

  const handleExportNetlistJson = () => {
    const content = generateNetlistJson(board);
    downloadTextFile(`${safeBaseName}_netlist.json`, content, 'application/json');
    showToast(`Exported ${safeBaseName}_netlist.json`);
  };

  const handleExportBomCsv = () => {
    const content = generateBomCsv(board);
    downloadTextFile(`${safeBaseName}_bom.csv`, content, 'text/csv');
    showToast(`Exported ${safeBaseName}_bom.csv`);
  };

  const handleImportNetlistJson = useCallback(
    (rawText: string, filename: string) => {
      try {
        const result = parseAndMergeNetlistJson(rawText, board);
        commitBoardChange(() => result.nextBoard);
        setSelectedComponentId(null);
        setSelectedPinId(null);
        setSelectedViaId(null);
        setSelectedTraceId(null);
        setSelectedZoneId(null);
        const { stats } = result;
        const summaryParts = [
          `${stats.netsAdded} new / ${stats.netsMatched} matched nets`,
          `${stats.componentsUpdated} updated / ${stats.componentsAdded} added parts`,
        ];
        if (stats.tracesImported > 0) summaryParts.push(`${stats.tracesImported} wires`);
        if (stats.viasImported > 0) summaryParts.push(`${stats.viasImported} vias`);
        if (stats.zonesImported > 0) summaryParts.push(`${stats.zonesImported} zones`);
        const summaryText = summaryParts.join(', ');
        if (!stats.hadExactPositions && stats.componentsAdded > 0) {
          appendScanLog(
            'IMPORT',
            'info',
            `Imported legacy v1 netlist ${filename} (${summaryText})`,
            'File lacked saved box/pin coordinates; re-export with v2 to store exact positions.'
          );
          showToast(
            `Imported legacy netlist without saved coordinates (${summaryText}). Re-export to save exact positions.`
          );
        } else {
          appendScanLog('IMPORT', 'success', `Imported ${filename}`, summaryText);
          showToast(`Imported netlist (${summaryText})`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to import netlist JSON';
        setAiError(msg);
        appendScanLog('ERR', 'error', `Import ${filename} failed: ${msg}`);
      }
    },
    [appendScanLog, board, commitBoardChange, showToast]
  );

  const selectedComponent = useMemo(
    () => board.components.find((c) => c.id === selectedComponentId) || null,
    [board.components, selectedComponentId]
  );

  const selectedVia = useMemo(
    () => board.vias.find((v) => v.id === selectedViaId) || null,
    [board.vias, selectedViaId]
  );

  const selectedTrace = useMemo(
    () => board.traces.find((t) => t.id === selectedTraceId) || null,
    [board.traces, selectedTraceId]
  );

  const selectedZone = useMemo(
    () => (board.zones ?? []).find((z) => z.id === selectedZoneId) || null,
    [board.zones, selectedZoneId]
  );

  const handleSelectComponent = useCallback((id: string | null) => {
    setSelectedComponentId(id);
    setSelectedPinId(null);
    setPlacingPinForComponentId((curr) => (curr && curr === id ? curr : null));
    setSelectedComponentIds(id ? [id] : []);
    if (id !== null) {
      setSelectedViaId(null);
      setSelectedTraceId(null);
      setSelectedZoneId(null);
      setSelectedViaIds([]);
      setSelectedTraceIds([]);
    }
  }, []);

  const handleSelectVia = useCallback((id: string | null) => {
    setSelectedViaId(id);
    setSelectedViaIds(id ? [id] : []);
    if (id !== null) {
      setPlacingPinForComponentId(null);
      setSelectedComponentId(null);
      setSelectedPinId(null);
      setSelectedTraceId(null);
      setSelectedZoneId(null);
      setSelectedComponentIds([]);
      setSelectedTraceIds([]);
    }
  }, []);

  const handleSelectTrace = useCallback((id: string | null) => {
    setSelectedTraceId(id);
    setSelectedTraceIds(id ? [id] : []);
    if (id !== null) {
      setPlacingPinForComponentId(null);
      setSelectedComponentId(null);
      setSelectedPinId(null);
      setSelectedViaId(null);
      setSelectedZoneId(null);
      setSelectedComponentIds([]);
      setSelectedViaIds([]);
    }
  }, []);

  const handleSelectZone = useCallback((id: string | null) => {
    setSelectedZoneId(id);
    if (id !== null) {
      setPlacingPinForComponentId(null);
      setSelectedComponentId(null);
      setSelectedPinId(null);
      setSelectedViaId(null);
      setSelectedTraceId(null);
      setSelectedComponentIds([]);
      setSelectedViaIds([]);
      setSelectedTraceIds([]);
    }
  }, []);

  const handleBlockSelect = useCallback(
    (
      selection: { componentIds: string[]; traceIds: string[]; viaIds: string[] },
      additive = false
    ) => {
      setPlacingPinForComponentId(null);
      setSelectedZoneId(null);
      const nextComps = additive
        ? Array.from(new Set([...selectedComponentIds, ...selection.componentIds]))
        : selection.componentIds;
      const nextTraces = additive
        ? Array.from(new Set([...selectedTraceIds, ...selection.traceIds]))
        : selection.traceIds;
      const nextVias = additive
        ? Array.from(new Set([...selectedViaIds, ...selection.viaIds]))
        : selection.viaIds;

      setSelectedComponentIds(nextComps);
      setSelectedTraceIds(nextTraces);
      setSelectedViaIds(nextVias);

      const total = nextComps.length + nextTraces.length + nextVias.length;
      if (total === 1) {
        setSelectedComponentId(nextComps[0] ?? null);
        setSelectedViaId(nextVias[0] ?? null);
        setSelectedTraceId(nextTraces[0] ?? null);
        setSelectedPinId(null);
      } else {
        setSelectedComponentId(null);
        setSelectedViaId(null);
        setSelectedTraceId(null);
        setSelectedPinId(null);
      }
    },
    [selectedComponentIds, selectedTraceIds, selectedViaIds]
  );

  const handleClearBlockSelection = useCallback(() => {
    setPlacingPinForComponentId(null);
    setSelectedComponentIds([]);
    setSelectedViaIds([]);
    setSelectedTraceIds([]);
    setSelectedComponentId(null);
    setSelectedViaId(null);
    setSelectedTraceId(null);
    setSelectedPinId(null);
    setSelectedZoneId(null);
  }, []);

  // Batch net assignment & wire property actions
  const applyNetReassignment = (
    prev: ProjectBoardData,
    traceIdsToUpdate: Set<string>,
    viaIdsToUpdate: Set<string>,
    newNetId: string,
    extraNets: NetOverlay[] = []
  ): ProjectBoardData => {
    const nextNets = extraNets.length > 0 ? [...prev.nets, ...extraNets] : prev.nets;
    const forcedPinNetUpdates = new Map<string, string | null>();
    const replacedViaIds = new Set<string>(viaIdsToUpdate);

    // Collect endpoints of changed traces & relocated pins/vias
    const remainingTraces = prev.traces.filter((t) => !traceIdsToUpdate.has(t.id));
    for (const tr of prev.traces) {
      if (!traceIdsToUpdate.has(tr.id) || tr.points.length === 0) continue;
      const oldNetId = tr.netId;
      const endpoints = [tr.points[0], tr.points[tr.points.length - 1]];

      for (const comp of prev.components) {
        for (const pin of comp.pins) {
          const touchesEndpoint =
            pin.id === tr.startPinId ||
            pin.id === tr.endPinId ||
            endpoints.some((ep) => Math.hypot(pin.x - ep.x, pin.y - ep.y) <= 9);
          if (!touchesEndpoint) continue;
          if (!pin.netId || pin.netId === oldNetId) {
            const anchoredElsewhere = remainingTraces.some(
              (rt) =>
                rt.netId === oldNetId &&
                rt.points.length > 0 &&
                (rt.startPinId === pin.id ||
                  rt.endPinId === pin.id ||
                  Math.hypot(rt.points[0].x - pin.x, rt.points[0].y - pin.y) <= 9 ||
                  Math.hypot(
                    rt.points[rt.points.length - 1].x - pin.x,
                    rt.points[rt.points.length - 1].y - pin.y
                  ) <= 9)
            );
            if (!anchoredElsewhere) {
              forcedPinNetUpdates.set(pin.id, newNetId);
            }
          }
        }
      }

      for (const v of prev.vias) {
        if (
          endpoints.some((ep) => Math.hypot(v.x - ep.x, v.y - ep.y) <= 9) &&
          (!v.netId || v.netId === oldNetId)
        ) {
          replacedViaIds.add(v.id);
        }
      }
    }

    const nextVias = prev.vias.map((v) => {
      if (!viaIdsToUpdate.has(v.id) && !replacedViaIds.has(v.id)) return v;
      if (v.pinId) forcedPinNetUpdates.set(v.pinId, newNetId);
      for (const comp of prev.components) {
        for (const pin of comp.pins) {
          if (
            Math.hypot(pin.x - v.x, pin.y - v.y) <= 9 &&
            (viaIdsToUpdate.has(v.id) || !pin.netId || pin.netId === v.netId)
          ) {
            forcedPinNetUpdates.set(pin.id, newNetId);
          }
        }
      }
      return { ...v, netId: newNetId };
    });

    const nextTraces = prev.traces.map((t) =>
      traceIdsToUpdate.has(t.id) ? { ...t, netId: newNetId } : t
    );

    const reconciled = reconcilePinNetsFromTracesAndVias(
      prev.components,
      nextTraces,
      nextVias,
      nextNets,
      { forcedPinNetUpdates }
    );
    const synced = syncThroughHolePinVias(
      reconciled.components,
      reconciled.vias,
      DEFAULT_VIA_DIAMETER
    );

    return {
      ...prev,
      nets: nextNets,
      components: synced.components,
      vias: synced.vias,
      traces: nextTraces,
    };
  };

  const handleBatchAssignBlockNet = useCallback(
    (netId: string) => {
      if (!netId) return;
      const traceSet = new Set(selectedTraceIds);
      const viaSet = new Set(selectedViaIds);
      commitBoardChange((prev) => applyNetReassignment(prev, traceSet, viaSet, netId));
      setSelectedNetId(netId);
      const netName = board.nets.find((n) => n.id === netId)?.name || 'net';
      showToast(`Assigned ${selectedTraceIds.length} wires & ${selectedViaIds.length} vias to ${netName}`);
    },
    [board.nets, commitBoardChange, selectedTraceIds, selectedViaIds, showToast]
  );

  const handleBatchCreateNetForBlock = useCallback(
    (netName: string) => {
      const cleaned = netName.trim().toUpperCase().replace(/\s+/g, '_');
      if (!cleaned) return;
      const newNet = createNetObject(board.nets, cleaned);
      const traceSet = new Set(selectedTraceIds);
      const viaSet = new Set(selectedViaIds);
      commitBoardChange((prev) => applyNetReassignment(prev, traceSet, viaSet, newNet.id, [newNet]));
      setSelectedNetId(newNet.id);
      showToast(`Created net ${newNet.name} for selected block`);
    },
    [board.nets, commitBoardChange, createNetObject, selectedTraceIds, selectedViaIds, showToast]
  );

  const handleBatchUpdateBlockTracesWidth = useCallback(
    (width: number) => {
      const clamped = Math.max(1, Math.min(24, Number(width) || 3.5));
      const traceSet = new Set(selectedTraceIds);
      commitBoardChange((prev) => ({
        ...prev,
        traces: prev.traces.map((t) => (traceSet.has(t.id) ? { ...t, width: clamped } : t)),
      }));
      showToast(`Updated width to ${clamped} on ${selectedTraceIds.length} selected wire(s)`);
    },
    [commitBoardChange, selectedTraceIds, showToast]
  );

  const handleBatchUpdateBlockViasDiameter = useCallback(
    (diameter: number) => {
      const clamped = Math.max(6, Math.min(80, Number(diameter) || DEFAULT_VIA_DIAMETER));
      const viaSet = new Set(selectedViaIds);
      commitBoardChange((prev) => ({
        ...prev,
        vias: prev.vias.map((v) => (viaSet.has(v.id) ? { ...v, diameter: clamped } : v)),
      }));
      showToast(`Updated diameter to ${clamped}px on ${selectedViaIds.length} selected via(s)`);
    },
    [commitBoardChange, selectedViaIds, showToast]
  );

  const handleBatchSetBlockPartsVisibility = useCallback(
    (visible: boolean) => {
      const compSet = new Set(selectedComponentIds);
      setBoard((prev) => ({
        ...prev,
        components: prev.components.map((c) => (compSet.has(c.id) ? { ...c, visible } : c)),
      }));
      showToast(`${visible ? 'Shown' : 'Hidden'} ${selectedComponentIds.length} part(s)`);
    },
    [selectedComponentIds, showToast]
  );

  const handleBatchSetBlockViasVisibility = useCallback(
    (visible: boolean) => {
      const viaSet = new Set(selectedViaIds);
      setBoard((prev) => ({
        ...prev,
        vias: prev.vias.map((v) => (viaSet.has(v.id) ? { ...v, visible } : v)),
      }));
      showToast(`${visible ? 'Shown' : 'Hidden'} ${selectedViaIds.length} via(s)`);
    },
    [selectedViaIds, showToast]
  );

  const handleDeleteBlockSelection = useCallback(() => {
    const compSet = new Set(selectedComponentIds);
    const viaSet = new Set(selectedViaIds);
    const traceSet = new Set(selectedTraceIds);
    const total = compSet.size + viaSet.size + traceSet.size;
    if (total === 0) return;

    commitBoardChange((prev) => {
      const remainingComps = prev.components.filter((c) => !compSet.has(c.id));
      const remainingVias = prev.vias.filter((v) => !viaSet.has(v.id));
      const synced = syncThroughHolePinVias(remainingComps, remainingVias, DEFAULT_VIA_DIAMETER);
      return {
        ...prev,
        components: synced.components,
        vias: synced.vias,
        traces: prev.traces.filter((t) => !traceSet.has(t.id)),
      };
    });
    handleClearBlockSelection();
    showToast(`Deleted ${total} selected element(s)`);
  }, [
    commitBoardChange,
    handleClearBlockSelection,
    selectedComponentIds,
    selectedTraceIds,
    selectedViaIds,
    showToast,
  ]);

  const handleUpdateTrace = useCallback(
    (traceId: string, patch: Partial<TraceSegment>) => {
      commitBoardChange((prev) => {
        if (typeof patch.netId === 'string' && patch.netId) {
          const reassigned = applyNetReassignment(
            prev,
            new Set([traceId]),
            new Set(),
            patch.netId
          );
          const { netId: _ignoredNetId, ...restPatch } = patch;
          return Object.keys(restPatch).length > 0
            ? {
                ...reassigned,
                traces: reassigned.traces.map((t) =>
                  t.id === traceId ? { ...t, ...restPatch } : t
                ),
              }
            : reassigned;
        }
        return {
          ...prev,
          traces: prev.traces.map((t) => (t.id === traceId ? { ...t, ...patch } : t)),
        };
      });
      if (patch.netId) {
        setSelectedNetId(patch.netId);
      }
    },
    [commitBoardChange]
  );

  const handleApplyTraceWidthToNet = useCallback(
    (netId: string, width: number) => {
      const clampedWidth = Math.max(1, Math.min(20, Number(width) || 3.5));
      let updatedCount = 0;
      commitBoardChange((prev) => ({
        ...prev,
        traces: prev.traces.map((t) => {
          if (t.netId !== netId) return t;
          updatedCount++;
          return { ...t, width: clampedWidth };
        }),
      }));
      const netName = board.nets.find((n) => n.id === netId)?.name || 'Net';
      showToast(`Applied width ${clampedWidth} to ${updatedCount || 'all'} wire(s) in ${netName}`);
    },
    [board.nets, commitBoardChange, showToast]
  );

  const handleDeleteTrace = useCallback(
    (traceId: string) => {
      commitBoardChange((prev) => ({
        ...prev,
        traces: prev.traces.filter((t) => t.id !== traceId),
      }));
      setSelectedTraceId((curr) => (curr === traceId ? null : curr));
      setSelectedTraceIds((curr) => curr.filter((id) => id !== traceId));
      showToast('Wire removed');
    },
    [commitBoardChange, showToast]
  );

  const handleCreateNetForTrace = useCallback(
    (traceId: string, netName: string) => {
      const trimmed = netName.trim();
      const newNet = createNetObject(board.nets, trimmed || undefined);
      commitBoardChange((prev) =>
        applyNetReassignment(prev, new Set([traceId]), new Set(), newNet.id, [newNet])
      );
      setSelectedNetId(newNet.id);
      showToast(`Created net ${newNet.name} and assigned wire`);
    },
    [board.nets, commitBoardChange, createNetObject, showToast]
  );

  // Copper Zones / Ground Planes CRUD & Collision Handling
  const handleCommitZone = useCallback(
    (params: {
      points: Point2D[];
      holes?: Point2D[][];
      side: BoardSide;
      netId: string | null;
      detectMode: 'manual' | 'cv_flood';
      excludedPinIds?: string[];
      excludedViaIds?: string[];
      label?: string;
    }): string | null => {
      if (!params.points || params.points.length < 3) return null;

      let resolvedNetId = params.netId;
      let createdNet: NetOverlay | null = null;
      let resolvedNetName = '';

      if (!resolvedNetId) {
        const existingGnd = board.nets.find((n) =>
          /^(GND|AGND|DGND|PGND|VSS|GROUND)$/i.test(n.name.trim())
        );
        if (existingGnd) {
          resolvedNetId = existingGnd.id;
          resolvedNetName = existingGnd.name;
        } else {
          const base = createNetObject(board.nets, 'GND');
          createdNet = { ...base, color: '#10B981' };
          resolvedNetId = createdNet.id;
          resolvedNetName = createdNet.name;
        }
      } else {
        resolvedNetName =
          board.nets.find((n) => n.id === resolvedNetId)?.name || 'GND';
      }

      const zoneNumber = (board.zones?.length ?? 0) + 1;
      const newZone: CopperZone = {
        id: `zone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        netId: resolvedNetId,
        side: params.side,
        points: params.points,
        holes: params.holes && params.holes.length > 0 ? params.holes : undefined,
        excludedPinIds:
          params.excludedPinIds && params.excludedPinIds.length > 0
            ? params.excludedPinIds
            : undefined,
        excludedViaIds:
          params.excludedViaIds && params.excludedViaIds.length > 0
            ? params.excludedViaIds
            : undefined,
        detectMode: params.detectMode,
        label:
          params.label || `${resolvedNetName || 'GND'} PLANE ${zoneNumber}`,
        visible: true,
      };

      const previewNets = createdNet ? [...board.nets, createdNet] : board.nets;
      const previewReconcile = reconcileCopperZonesWithViasAndPins(
        board.components,
        board.vias,
        [...(board.zones ?? []), newZone],
        previewNets,
        { targetZoneId: newZone.id, connectUnassigned: true }
      );

      commitBoardChange((prev) => {
        const nextNets = createdNet ? [...prev.nets, createdNet] : prev.nets;
        const nextZones = [...(prev.zones ?? []), newZone];
        const reconciled = reconcileCopperZonesWithViasAndPins(
          prev.components,
          prev.vias,
          nextZones,
          nextNets,
          { targetZoneId: newZone.id, connectUnassigned: true }
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          nets: nextNets,
          zones: nextZones,
          components: synced.components,
          vias: synced.vias,
        };
      });

      handleSelectZone(newZone.id);
      setSelectedNetId(resolvedNetId);
      setToolMode('select');
      appendScanLog(
        'ZONE',
        'success',
        `${newZone.label} (${params.side.toUpperCase()}, ${params.detectMode}) added`,
        `${newZone.points.length} vertices · ${previewReconcile.connectedViaCount} vias & ${previewReconcile.connectedPinCount} pins linked to ${resolvedNetName}`
      );
      showToast(
        `${newZone.label} · ${previewReconcile.connectedViaCount} vias & ${previewReconcile.connectedPinCount} pins linked to ${resolvedNetName}`
      );
      return newZone.id;
    },
    [
      appendScanLog,
      board.components,
      board.nets,
      board.vias,
      board.zones,
      commitBoardChange,
      createNetObject,
      handleSelectZone,
      showToast,
    ]
  );

  const handleUpdateZone = useCallback(
    (zoneId: string, patch: Partial<CopperZone>) => {
      commitBoardChange((prev) => {
        const currentZone = (prev.zones ?? []).find((z) => z.id === zoneId);
        if (!currentZone) return prev;
        const updatedZone: CopperZone = { ...currentZone, ...patch };
        const nextZones = (prev.zones ?? []).map((z) =>
          z.id === zoneId ? updatedZone : z
        );

        let nextComps = prev.components;
        let nextVias = prev.vias;

        // If the zone's net changed, carry over non-traced vias/pins belonging to old net inside this zone
        if (patch.netId && patch.netId !== currentZone.netId) {
          const oldNetId = currentZone.netId;
          const newNetId = patch.netId;
          const excludedVias = new Set(updatedZone.excludedViaIds ?? []);
          const excludedPins = new Set(updatedZone.excludedPinIds ?? []);
          nextVias = nextVias.map((v) => {
            if (v.netId !== oldNetId || excludedVias.has(v.id)) return v;
            const anchoredByTrace = prev.traces.some(
              (tr) =>
                tr.netId === oldNetId &&
                tr.points.some((pt, idx) => (idx === 0 || idx === tr.points.length - 1) && Math.hypot(pt.x - v.x, pt.y - v.y) <= 9)
            );
            return anchoredByTrace ? v : { ...v, netId: newNetId };
          });
          nextComps = nextComps.map((c) => ({
            ...c,
            pins: c.pins.map((p) => {
              if (p.netId !== oldNetId || excludedPins.has(p.id)) return p;
              const anchoredByTrace = prev.traces.some(
                (tr) =>
                  tr.netId === oldNetId &&
                  (tr.startPinId === p.id ||
                    tr.endPinId === p.id ||
                    tr.points.some((pt, idx) => (idx === 0 || idx === tr.points.length - 1) && Math.hypot(pt.x - p.x, pt.y - p.y) <= 9))
              );
              return anchoredByTrace ? p : { ...p, netId: newNetId };
            }),
          }));
        }

        const reconciled = reconcileCopperZonesWithViasAndPins(
          nextComps,
          nextVias,
          nextZones,
          prev.nets,
          { targetZoneId: zoneId, connectUnassigned: true }
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );

        return {
          ...prev,
          zones: nextZones,
          components: synced.components,
          vias: synced.vias,
        };
      });
      if (patch.netId) {
        setSelectedNetId(patch.netId);
      }
    },
    [commitBoardChange]
  );

  const handleToggleZoneVisibility = useCallback((zoneId: string) => {
    setBoard((prev) => ({
      ...prev,
      zones: (prev.zones ?? []).map((z) =>
        z.id === zoneId ? { ...z, visible: z.visible === false ? true : false } : z
      ),
    }));
  }, []);

  const handleDeleteZone = useCallback(
    (zoneId: string) => {
      commitBoardChange((prev) => ({
        ...prev,
        zones: (prev.zones ?? []).filter((z) => z.id !== zoneId),
      }));
      setSelectedZoneId((curr) => (curr === zoneId ? null : curr));
      showToast('Copper zone removed');
    },
    [commitBoardChange, showToast]
  );

  const handleCreateNetForZone = useCallback(
    (zoneId: string, netName: string) => {
      const cleaned = netName.trim().toUpperCase().replace(/\s+/g, '_');
      if (!cleaned) return;
      const newNet = createNetObject(board.nets, cleaned);
      commitBoardChange((prev) => {
        const nextNets = [...prev.nets, newNet];
        const nextZones = (prev.zones ?? []).map((z) =>
          z.id === zoneId ? { ...z, netId: newNet.id } : z
        );
        const reconciled = reconcileCopperZonesWithViasAndPins(
          prev.components,
          prev.vias,
          nextZones,
          nextNets,
          { targetZoneId: zoneId, connectUnassigned: true }
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          nets: nextNets,
          zones: nextZones,
          components: synced.components,
          vias: synced.vias,
        };
      });
      setSelectedNetId(newNet.id);
      showToast(`Created net ${newNet.name} and assigned to zone`);
    },
    [board.nets, commitBoardChange, createNetObject, showToast]
  );

  const handleToggleZoneCollisionItem = useCallback(
    (zoneId: string, item: ZoneCollisionItem, connect: boolean) => {
      const targetZone = (board.zones ?? []).find((z) => z.id === zoneId);
      const zoneNetName =
        board.nets.find((n) => n.id === targetZone?.netId)?.name || 'ZONE NET';

      commitBoardChange((prev) => {
        const z = (prev.zones ?? []).find((zn) => zn.id === zoneId);
        if (!z) return prev;

        const nextExcludedVias = new Set(z.excludedViaIds ?? []);
        const nextExcludedPins = new Set(z.excludedPinIds ?? []);
        const matchingViaIds = new Set<string>();
        const matchingPinIds = new Set<string>();

        if (item.kind === 'via') {
          matchingViaIds.add(item.id);
          if (item.linkedPinId) matchingPinIds.add(item.linkedPinId);
        } else {
          matchingPinIds.add(item.id);
        }

        for (const v of prev.vias) {
          if (
            (item.kind === 'pin' && (v.pinId === item.id || Math.hypot(v.x - item.x, v.y - item.y) <= 9)) ||
            (item.kind === 'via' && v.id === item.id)
          ) {
            matchingViaIds.add(v.id);
            if (v.pinId) matchingPinIds.add(v.pinId);
          }
        }
        for (const comp of prev.components) {
          for (const pin of comp.pins) {
            if (
              matchingPinIds.has(pin.id) ||
              Math.hypot(pin.x - item.x, pin.y - item.y) <= 9
            ) {
              matchingPinIds.add(pin.id);
            }
          }
        }

        if (connect) {
          matchingViaIds.forEach((vid) => nextExcludedVias.delete(vid));
          matchingPinIds.forEach((pid) => nextExcludedPins.delete(pid));
        } else {
          matchingViaIds.forEach((vid) => nextExcludedVias.add(vid));
          matchingPinIds.forEach((pid) => nextExcludedPins.add(pid));
        }

        const updatedZone: CopperZone = {
          ...z,
          excludedViaIds: nextExcludedVias.size > 0 ? Array.from(nextExcludedVias) : undefined,
          excludedPinIds: nextExcludedPins.size > 0 ? Array.from(nextExcludedPins) : undefined,
        };
        const nextZones = (prev.zones ?? []).map((zn) =>
          zn.id === zoneId ? updatedZone : zn
        );

        const nextVias = prev.vias.map((v) => {
          if (!matchingViaIds.has(v.id)) return v;
          if (connect) return { ...v, netId: z.netId };
          if (v.netId === z.netId) return { ...v, netId: '' };
          return v;
        });

        const nextComps = prev.components.map((c) => ({
          ...c,
          pins: c.pins.map((p) => {
            if (!matchingPinIds.has(p.id)) return p;
            if (connect) return { ...p, netId: z.netId };
            if (p.netId === z.netId) {
              const anchoredByTrace = prev.traces.some(
                (tr) =>
                  tr.netId === z.netId &&
                  (tr.startPinId === p.id ||
                    tr.endPinId === p.id ||
                    tr.points.some((pt, idx) => (idx === 0 || idx === tr.points.length - 1) && Math.hypot(pt.x - p.x, pt.y - p.y) <= 9))
              );
              return anchoredByTrace ? p : { ...p, netId: null };
            }
            return p;
          }),
        }));

        const reconciled = reconcileCopperZonesWithViasAndPins(
          nextComps,
          nextVias,
          nextZones,
          prev.nets,
          { targetZoneId: zoneId, connectUnassigned: true }
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );

        return {
          ...prev,
          zones: nextZones,
          components: synced.components,
          vias: synced.vias,
        };
      });

      showToast(
        connect
          ? `Connected ${item.label} to ${zoneNetName}`
          : `Isolated ${item.label} (clearance ring)`
      );
    },
    [board.nets, board.zones, commitBoardChange, showToast]
  );

  const handleRescanZoneCollisions = useCallback(
    (zoneId: string) => {
      const targetZone = (board.zones ?? []).find((z) => z.id === zoneId);
      if (!targetZone) return;
      const zoneNetName =
        board.nets.find((n) => n.id === targetZone.netId)?.name || 'zone net';
      const preview = reconcileCopperZonesWithViasAndPins(
        board.components,
        board.vias,
        board.zones ?? [],
        board.nets,
        { targetZoneId: zoneId, connectUnassigned: true }
      );

      commitBoardChange((prev) => {
        const reconciled = reconcileCopperZonesWithViasAndPins(
          prev.components,
          prev.vias,
          prev.zones ?? [],
          prev.nets,
          { targetZoneId: zoneId, connectUnassigned: true }
        );
        const synced = syncThroughHolePinVias(
          reconciled.components,
          reconciled.vias,
          DEFAULT_VIA_DIAMETER
        );
        return {
          ...prev,
          components: synced.components,
          vias: synced.vias,
        };
      });

      showToast(
        `Re-scanned zone collisions: linked ${preview.connectedViaCount} vias & ${preview.connectedPinCount} pins to ${zoneNetName}`
      );
    },
    [board.components, board.nets, board.vias, board.zones, commitBoardChange, showToast]
  );

  return (
    <div className="h-screen w-screen flex flex-col bg-[#F2F4FA] dark:bg-[#0B0F17] text-[#1E293B] dark:text-slate-100 overflow-hidden transition-colors duration-150">
      {/* Zone 1: Top Toolbar */}
      <TopToolbar
        projectName={board.projectName}
        boardWidth={board.boardWidth}
        boardHeight={board.boardHeight}
        viewMode={viewMode}
        onViewModeChange={handleViewModeChange}
        enhancement={enhancement}
        onEnhancementChange={setEnhancement}
        traceThickness={traceThickness}
        onTraceThicknessChange={setTraceThickness}
        canUndo={historyIndex > 0}
        canRedo={historyIndex < history.length - 1}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onExportKiCad={() => {
          void handleExportKiCad();
        }}
        onExportNetlistJson={handleExportNetlistJson}
        onExportBomCsv={handleExportBomCsv}
        onImportNetlistJson={handleImportNetlistJson}
        onOpenLauncher={() => setLauncherOpen(true)}
        hasBoardLoaded={hasBoardLoaded}
        showComponentNames={showComponentNames}
        onToggleComponentNames={() => setShowComponentNames((v) => !v)}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
      />

      {/* 3-Column Lower Workbench */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Zone 2: Left Sidebar */}
        <LeftSidebar
          transform={board.transform}
          onTransformChange={handleTransformChange}
          fiducials={board.fiducials}
          toolMode={toolMode}
          fiducialStage={fiducialStage}
          onStartFiducialCalibration={handleStartFiducialCalibration}
          onClearHomography={handleClearHomography}
          visibility={visibility}
          onVisibilityChange={setVisibility}
          vias={board.vias}
          nets={board.nets}
          components={board.components}
          traces={board.traces}
          zones={board.zones ?? []}
          selectedNetId={selectedNetId}
          onSelectNet={setSelectedNetId}
          onHoverNet={setHoveredNetId}
          onToggleNetVisibility={handleToggleNetVisibility}
          onSetAllNetsVisible={handleSetAllNetsVisible}
          onRenameNet={handleRenameNet}
          onAddNet={handleAddNet}
          onDeleteNet={handleDeleteNet}
          onRunAudit={handleRunAuditNetlist}
          isAuditing={isAuditingNetlist}
          hasBoardLoaded={hasBoardLoaded}
        />

        {/* Zone 3: Center Viewport (Keep PCB Canvas mounted so switching to/from Schematic never drops decoded layers) */}
        {viewMode === 'schematic' && (
          <SchematicViewport
            projectName={board.projectName}
            components={board.components}
            nets={board.nets}
            traces={board.traces}
            vias={board.vias}
            selectedComponentId={selectedComponentId}
            selectedNetId={selectedNetId}
            hoveredNetId={hoveredNetId}
            onSelectComponent={handleSelectComponent}
            onSelectNet={setSelectedNetId}
            onHoverNet={setHoveredNetId}
            onExportKiCad={(mode) => {
              void handleExportKiCad(mode);
            }}
            theme={theme}
          />
        )}
        <div className={viewMode === 'schematic' ? 'hidden' : 'flex-1 flex min-w-0 min-h-0'}>
          <PcbCanvasViewport
            ref={canvasRef}
            boardWidth={board.boardWidth}
            boardHeight={board.boardHeight}
            topImageUrl={board.topImageUrl}
            bottomImageUrl={board.bottomImageUrl}
            viewMode={viewMode}
            activeLayer={activeLayer}
            toolMode={toolMode}
            onToolModeChange={handleToolModeChange}
            transform={board.transform}
            enhancement={enhancement}
            traceThickness={traceThickness}
            visibility={visibility}
            fiducials={board.fiducials}
            fiducialStage={fiducialStage}
            onFiducialClick={handleFiducialClick}
            components={board.components}
            nets={board.nets}
            traces={board.traces}
            vias={board.vias}
            zones={board.zones ?? []}
            selectedComponentId={selectedComponentId}
            selectedPinId={selectedPinId}
            selectedViaId={selectedViaId}
            selectedNetId={selectedNetId}
            hoveredNetId={hoveredNetId}
            selectedTraceId={selectedTraceId}
            selectedZoneId={selectedZoneId}
            selectedComponentIds={selectedComponentIds}
            selectedViaIds={selectedViaIds}
            selectedTraceIds={selectedTraceIds}
            onSelectComponent={handleSelectComponent}
            onSelectPin={setSelectedPinId}
            onSelectVia={handleSelectVia}
            onSelectNet={setSelectedNetId}
            onSelectTrace={handleSelectTrace}
            onSelectZone={handleSelectZone}
            onBlockSelect={handleBlockSelect}
            onClearBlockSelection={handleClearBlockSelection}
            onDeleteBlockSelection={handleDeleteBlockSelection}
            onCreateComponentFromBox={handleCreateComponentFromBox}
            onUpdateComponentBbox={handleUpdateComponentBbox}
            onUpdateComponentLabelOffset={handleUpdateComponentLabelOffset}
            onMoveComponentPin={handleMoveComponentPin}
            placingPinForComponentId={placingPinForComponentId}
            onAddComponentPin={handleAddComponentPin}
            onCancelPlacePinMode={() => setPlacingPinForComponentId(null)}
            onCommitTrace={handleCommitTrace}
            onCommitZone={handleCommitZone}
            onDeleteZone={handleDeleteZone}
            onAddVia={handleAddVia}
            onRelocateVia={handleRelocateVia}
            onDeleteVia={handleDeleteVia}
            onDeleteTrace={handleDeleteTrace}
            onPlaceViaAndFlip={handlePlaceViaAndFlip}
            pendingRouteStartPin={pendingRouteStartPin}
            onClearPendingRouteStart={() => setPendingRouteStartPin(null)}
            onNotify={showToast}
            showComponentNames={showComponentNames}
            theme={theme}
          />
        </div>

        {/* Zone 4: Right AI Inspector */}
        <RightInspector
          components={board.components}
          vias={board.vias}
          traces={board.traces}
          zones={board.zones ?? []}
          tracesCount={board.traces.length}
          selectedComponent={selectedComponent}
          selectedPinId={selectedPinId}
          selectedVia={selectedVia}
          selectedTrace={selectedTrace}
          selectedZone={selectedZone}
          selectedComponentIds={selectedComponentIds}
          selectedViaIds={selectedViaIds}
          selectedTraceIds={selectedTraceIds}
          toolMode={toolMode}
          nets={board.nets}
          auditReport={auditReport}
          isScanningBoard={isScanningBoard}
          isExtractingTraces={isExtractingTraces}
          isIdentifyingRegion={isIdentifyingRegion}
          isAuditingNetlist={isAuditingNetlist}
          scanProgress={scanProgress}
          scanLogs={scanLogs}
          onClearScanLogs={() => {
            setScanLogs([]);
            setScanProgress(INITIAL_SCAN_PROGRESS);
          }}
          aiError={aiError}
          onDismissError={() => setAiError(null)}
          onScanFullBoard={handleScanFullBoard}
          onExtractTraces={() => {
            void handleExtractTraces(false);
          }}
          onIdentifySelectedComponent={handleIdentifySelectedComponent}
          onRunAuditNetlist={handleRunAuditNetlist}
          onSelectComponent={handleSelectComponent}
          onSelectPin={setSelectedPinId}
          onSelectVia={handleSelectVia}
          onSelectTrace={handleSelectTrace}
          onSelectZone={handleSelectZone}
          onUpdateComponent={handleUpdateComponent}
          onToggleComponentVisibility={handleToggleComponentVisibility}
          onToggleViaVisibility={handleToggleViaVisibility}
          onMoveComponentPin={handleMoveComponentPin}
          placingPinForComponentId={placingPinForComponentId}
          onTogglePlacePinMode={handleTogglePlacePinMode}
          onAddComponentPin={handleAddComponentPin}
          onUpdateComponentPin={handleUpdateComponentPin}
          onDeleteComponentPin={handleDeleteComponentPin}
          onDeleteComponent={handleDeleteComponent}
          onUpdateVia={handleUpdateVia}
          onDeleteVia={handleDeleteVia}
          onUpdateTrace={handleUpdateTrace}
          onApplyTraceWidthToNet={handleApplyTraceWidthToNet}
          onDeleteTrace={handleDeleteTrace}
          onCreateNetForTrace={handleCreateNetForTrace}
          onUpdateZone={handleUpdateZone}
          onToggleZoneVisibility={handleToggleZoneVisibility}
          onDeleteZone={handleDeleteZone}
          onCreateNetForZone={handleCreateNetForZone}
          onToggleZoneCollisionItem={handleToggleZoneCollisionItem}
          onRescanZoneCollisions={handleRescanZoneCollisions}
          onActivateDrawZoneTool={() => handleToolModeChange('draw_zone')}
          onActivateDetectZoneTool={() => handleToolModeChange('detect_zone')}
          onClearBlockSelection={handleClearBlockSelection}
          onBatchAssignBlockNet={handleBatchAssignBlockNet}
          onBatchCreateNetForBlock={handleBatchCreateNetForBlock}
          onBatchUpdateBlockTracesWidth={handleBatchUpdateBlockTracesWidth}
          onBatchUpdateBlockViasDiameter={handleBatchUpdateBlockViasDiameter}
          onBatchSetBlockPartsVisibility={handleBatchSetBlockPartsVisibility}
          onBatchSetBlockViasVisibility={handleBatchSetBlockViasVisibility}
          onDeleteBlockSelection={handleDeleteBlockSelection}
          onActivateAddViaTool={() => handleToolModeChange('via')}
          onAssignPinNet={handleAssignPinNet}
          onStartRouteFromPin={handleStartRouteFromPin}
          onApplyNetSuggestion={handleApplyNetSuggestion}
          onApplyAllNetSuggestions={handleApplyAllNetSuggestions}
          hasBoardLoaded={hasBoardLoaded}
        />
      </div>

      {/* Welcome / Project Launcher Modal */}
      <WelcomeModal
        isOpen={launcherOpen}
        canClose={hasBoardLoaded}
        onClose={() => setLauncherOpen(false)}
        onLoadCustomPhotos={handleLoadCustomPhotos}
      />

      {/* Non-intrusive Action Notification */}
      {toastMessage && (
        <div className="fixed bottom-4 right-[366px] z-40 px-3.5 py-2 bg-white/95 dark:bg-[#111827] border border-[#A9C9FF] dark:border-cyan-500/40 rounded-lg shadow-lg shadow-slate-300/40 dark:shadow-xl text-xs font-mono text-[#1E3A8A] dark:text-cyan-200 pointer-events-none">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
