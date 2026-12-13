import React, { useEffect, useRef, useState, useCallback, useImperativeHandle, forwardRef } from 'react';
import {
  MousePointer2,
  Group,
  SquareDashedMousePointer,
  Spline,
  Wand2,
  Crosshair,
  Maximize2,
  ZoomIn,
  ZoomOut,
  ArrowLeftRight,
  CircleDot,
  Trash2,
  Check,
  X as XIcon,
  Layers,
  PaintBucket,
} from 'lucide-react';
import {
  BoardSide,
  BoardVisibilitySettings,
  CopperZone,
  DEFAULT_VIA_DIAMETER,
  DetectedComponent,
  FiducialPair,
  ImageEnhancementSettings,
  LayerTransform,
  NetOverlay,
  Point2D,
  ToolMode,
  TraceSegment,
  TraceThicknessSettings,
  ViaPoint,
  ViewMode,
  computeSmartAutoTraceWidth,
} from '../types/pcb';
import {
  applyCopperEnhancement,
  autoTraceCopperPath,
  cropRegionToBase64,
  detectCopperZoneAtPoint,
  mapDisplayedToRawBottom,
  mapRawBottomToDisplayed,
  renderAlignedBottomCanvas,
} from '../utils/vision';
import {
  inspectCopperZoneCollisions,
  isPointInCopperZone,
} from '../utils/componentGeometry';

export interface PcbCanvasHandle {
  getActiveLayerSnapshotBase64: () => string | null;
  getLayerCanvas: (side: BoardSide) => HTMLCanvasElement | null;
  cropActiveLayerBbox: (bbox: { x: number; y: number; width: number; height: number }) => string | null;
}

interface PcbCanvasViewportProps {
  boardWidth: number;
  boardHeight: number;
  topImageUrl: string | null;
  bottomImageUrl: string | null;
  viewMode: ViewMode;
  activeLayer: BoardSide;
  toolMode: ToolMode;
  onToolModeChange: (tool: ToolMode) => void;
  transform: LayerTransform;
  enhancement: ImageEnhancementSettings;
  traceThickness: TraceThicknessSettings;
  visibility: BoardVisibilitySettings;
  fiducials: FiducialPair[];
  fiducialStage: { side: BoardSide; index: number };
  onFiducialClick: (rawPoint: Point2D) => void;
  components: DetectedComponent[];
  nets: NetOverlay[];
  traces: TraceSegment[];
  vias: ViaPoint[];
  zones: CopperZone[];
  selectedComponentId: string | null;
  selectedPinId: string | null;
  selectedViaId: string | null;
  selectedNetId: string | null;
  hoveredNetId: string | null;
  selectedTraceId: string | null;
  selectedZoneId: string | null;
  selectedComponentIds: string[];
  selectedViaIds: string[];
  selectedTraceIds: string[];
  onSelectComponent: (id: string | null) => void;
  onSelectPin: (id: string | null) => void;
  onSelectVia: (id: string | null) => void;
  onSelectNet: (id: string | null) => void;
  onSelectTrace: (id: string | null) => void;
  onSelectZone: (id: string | null) => void;
  onBlockSelect: (
    selection: { componentIds: string[]; traceIds: string[]; viaIds: string[] },
    additive?: boolean
  ) => void;
  onClearBlockSelection: () => void;
  onDeleteBlockSelection: () => void;
  onCreateComponentFromBox: (
    bbox: { x: number; y: number; width: number; height: number },
    croppedBase64: string
  ) => void;
  onUpdateComponentBbox: (
    id: string,
    bbox: { x: number; y: number; width: number; height: number }
  ) => void;
  onUpdateComponentLabelOffset: (id: string, labelOffset: Point2D | undefined) => void;
  onMoveComponentPin: (compId: string, pinId: string, x: number, y: number) => void;
  placingPinForComponentId?: string | null;
  onAddComponentPin?: (compId: string, coords: Point2D) => void;
  onCancelPlacePinMode?: () => void;
  onCommitTrace: (params: {
    points: Point2D[];
    side: BoardSide;
    netId: string | null;
    startPinId?: string;
    endPinId?: string;
    mergeWithNetId?: string;
  }) => string; // returns resolved netId
  onCommitZone: (params: {
    points: Point2D[];
    holes?: Point2D[][];
    side: BoardSide;
    netId: string | null;
    detectMode: 'manual' | 'cv_flood';
    excludedPinIds?: string[];
    excludedViaIds?: string[];
    label?: string;
  }) => string | null;
  onDeleteZone?: (zoneId: string) => void;
  onAddVia: (x: number, y: number, netIdOverride?: string | null) => ViaPoint;
  onRelocateVia: (viaId: string, x: number, y: number) => void;
  onDeleteVia: (viaId: string) => void;
  onDeleteTrace?: (traceId: string) => void;
  onPlaceViaAndFlip: (x: number, y: number, activeTraceNetId?: string | null) => string;
  onAssignPinToNet?: (pinId: string, netId: string) => void;
  onNotify?: (msg: string) => void;
  pendingRouteStartPin?: { compId: string; pinId: string; x: number; y: number; netId: string | null } | null;
  onClearPendingRouteStart?: () => void;
  showComponentNames: boolean;
  theme: 'light' | 'dark';
}

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

type CanvasDragState =
  | {
      kind: 'resize_box';
      compId: string;
      handle: ResizeHandle;
      startPt: Point2D;
      origBbox: { x: number; y: number; width: number; height: number };
      currentBbox: { x: number; y: number; width: number; height: number };
    }
  | {
      kind: 'move_box';
      compId: string;
      startPt: Point2D;
      origBbox: { x: number; y: number; width: number; height: number };
      currentBbox: { x: number; y: number; width: number; height: number };
    }
  | {
      kind: 'move_label';
      compId: string;
      startPt: Point2D;
      origOffset: Point2D;
      currentOffset: Point2D;
    }
  | {
      kind: 'move_via';
      viaId: string;
      startPt: Point2D;
      origPos: Point2D;
      currentPos: Point2D;
    }
  | {
      kind: 'move_pin';
      compId: string;
      pinId: string;
      startPt: Point2D;
      origPos: Point2D;
      currentPos: Point2D;
    };

export const PcbCanvasViewport = forwardRef<PcbCanvasHandle, PcbCanvasViewportProps>(
  (
    {
      boardWidth,
      boardHeight,
      topImageUrl,
      bottomImageUrl,
      viewMode,
      activeLayer,
      toolMode,
      onToolModeChange,
      transform,
      enhancement,
      traceThickness,
      visibility,
      fiducials,
      fiducialStage,
      onFiducialClick,
      components,
      nets,
      traces,
      vias,
      zones,
      selectedComponentId,
      selectedPinId,
      selectedViaId,
      selectedNetId,
      hoveredNetId,
      selectedTraceId,
      selectedZoneId,
      selectedComponentIds,
      selectedViaIds,
      selectedTraceIds,
      onSelectComponent,
      onSelectPin,
      onSelectVia,
      onSelectNet,
      onSelectTrace,
      onSelectZone,
      onBlockSelect,
      onClearBlockSelection,
      onDeleteBlockSelection,
      onCreateComponentFromBox,
      onUpdateComponentBbox,
      onUpdateComponentLabelOffset,
      onMoveComponentPin,
      placingPinForComponentId,
      onAddComponentPin,
      onCancelPlacePinMode,
      onCommitTrace,
      onCommitZone,
      onDeleteZone,
      onAddVia,
      onRelocateVia,
      onDeleteVia,
      onDeleteTrace,
      onPlaceViaAndFlip,
      onNotify,
      pendingRouteStartPin,
      onClearPendingRouteStart,
      showComponentNames,
      theme,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);

    // Offscreen source canvases
    const topImgRef = useRef<HTMLImageElement | null>(null);
    const bottomImgRef = useRef<HTMLImageElement | null>(null);
    const topBaseCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const bottomAlignedCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const topRenderCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const bottomRenderCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const enhancementRef = useRef(enhancement);
    enhancementRef.current = enhancement;
    const [bottomReadyTick, setBottomReadyTick] = useState(0);
    const [imagesVersion, setImagesVersion] = useState(0);

    const effectiveBaseTraceWidth =
      traceThickness.mode === 'auto'
        ? computeSmartAutoTraceWidth(boardWidth, boardHeight)
        : traceThickness.manualWidth;
    const pinBoardScale = Math.max(
      1,
      Math.min(2.4, Math.max(boardWidth, boardHeight) / 1400)
    );

    // Viewport pan/zoom
    const [zoom, setZoom] = useState(0.85);
    const [pan, setPan] = useState<Point2D>({ x: 40, y: 30 });
    const [isPanning, setIsPanning] = useState(false);
    const [spaceDown, setSpaceDown] = useState(false);
    const panStartRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(null);
    const [cursorBoardPos, setCursorBoardPos] = useState<Point2D>({ x: 0, y: 0 });

    // Interactive tool states
    const [boxDrag, setBoxDrag] = useState<{ start: Point2D; current: Point2D } | null>(null);
    const [blockDrag, setBlockDrag] = useState<{
      start: Point2D;
      current: Point2D;
      additive: boolean;
    } | null>(null);
    const [dragState, setDragState] = useState<CanvasDragState | null>(null);
    const [hoverCursor, setHoverCursor] = useState<string | null>(null);
    const [activeTrace, setActiveTrace] = useState<{
      points: Point2D[];
      netId: string | null;
      startPinId?: string;
    } | null>(null);
    const [activeZone, setActiveZone] = useState<{
      points: Point2D[];
      netId: string | null;
    } | null>(null);
    const [autoTracePreview, setAutoTracePreview] = useState<Point2D[] | null>(null);

    const fitBoardToViewport = useCallback(() => {
      const container = containerRef.current;
      if (!container || boardWidth <= 0 || boardHeight <= 0) return;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      const pad = 48;
      const scale = Math.min((cw - pad) / boardWidth, (ch - pad) / boardHeight, 1.5);
      const nextZoom = Math.max(0.15, scale);
      setZoom(nextZoom);
      setPan({
        x: (cw - boardWidth * nextZoom) / 2,
        y: (ch - boardHeight * nextZoom) / 2,
      });
    }, [boardWidth, boardHeight]);

    // Auto-fit when board images first load
    useEffect(() => {
      fitBoardToViewport();
    }, [topImageUrl, boardWidth, boardHeight, fitBoardToViewport]);

    // Decode Top image into offscreen canvas
    useEffect(() => {
      let cancelled = false;
      if (!topImageUrl) {
        topImgRef.current = null;
        topBaseCanvasRef.current = null;
        topRenderCanvasRef.current = null;
        setImagesVersion((v) => v + 1);
        return;
      }

      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        topImgRef.current = img;
        const c = document.createElement('canvas');
        c.width = boardWidth;
        c.height = boardHeight;
        c.getContext('2d')?.drawImage(img, 0, 0, boardWidth, boardHeight);
        topBaseCanvasRef.current = c;
        topRenderCanvasRef.current = applyCopperEnhancement(c, enhancementRef.current);
        setImagesVersion((v) => v + 1);
      };
      img.onerror = () => {
        if (cancelled) return;
        topImgRef.current = null;
        topBaseCanvasRef.current = null;
        topRenderCanvasRef.current = null;
        setImagesVersion((v) => v + 1);
      };
      img.src = topImageUrl;

      return () => {
        cancelled = true;
      };
    }, [topImageUrl, boardWidth, boardHeight]);

    // Decode Bottom image into ref and notify alignment effect reliably via bottomReadyTick
    useEffect(() => {
      let cancelled = false;
      if (!bottomImageUrl) {
        bottomImgRef.current = null;
        bottomAlignedCanvasRef.current = null;
        bottomRenderCanvasRef.current = null;
        setBottomReadyTick(0);
        setImagesVersion((v) => v + 1);
        return;
      }

      bottomImgRef.current = null;
      bottomAlignedCanvasRef.current = null;
      bottomRenderCanvasRef.current = null;
      setImagesVersion((v) => v + 1);

      const img = new Image();
      img.onload = () => {
        if (cancelled) return;
        bottomImgRef.current = img;
        setBottomReadyTick((t) => t + 1);
      };
      img.onerror = () => {
        if (cancelled) return;
        bottomImgRef.current = null;
        bottomAlignedCanvasRef.current = null;
        bottomRenderCanvasRef.current = null;
        setImagesVersion((v) => v + 1);
      };
      img.src = bottomImageUrl;

      return () => {
        cancelled = true;
      };
    }, [bottomImageUrl]);

    // Rebuild aligned bottom canvas (and enhanced cache) whenever decoded bottom image or transform changes
    useEffect(() => {
      if (!bottomImgRef.current) {
        bottomAlignedCanvasRef.current = null;
        bottomRenderCanvasRef.current = null;
        return;
      }
      const aligned = renderAlignedBottomCanvas(
        bottomImgRef.current,
        boardWidth,
        boardHeight,
        transform
      );
      bottomAlignedCanvasRef.current = aligned;
      bottomRenderCanvasRef.current = applyCopperEnhancement(aligned, enhancementRef.current);
      setImagesVersion((v) => v + 1);
    }, [bottomImageUrl, bottomReadyTick, boardWidth, boardHeight, transform]);

    // Recompute enhanced Top/Bottom canvases whenever enhancement settings change
    useEffect(() => {
      topRenderCanvasRef.current = topBaseCanvasRef.current
        ? applyCopperEnhancement(topBaseCanvasRef.current, enhancement)
        : null;
      bottomRenderCanvasRef.current = bottomAlignedCanvasRef.current
        ? applyCopperEnhancement(bottomAlignedCanvasRef.current, enhancement)
        : null;
      setImagesVersion((v) => v + 1);
    }, [enhancement]);

    // Sync pendingRouteStartPin from Right Sidebar ("Route from Pin" button)
    useEffect(() => {
      if (pendingRouteStartPin) {
        setActiveTrace({
          points: [{ x: pendingRouteStartPin.x, y: pendingRouteStartPin.y }],
          netId: pendingRouteStartPin.netId ?? selectedNetId,
          startPinId: pendingRouteStartPin.pinId,
        });
        onClearPendingRouteStart?.();
      }
    }, [pendingRouteStartPin, selectedNetId, onClearPendingRouteStart]);

    // Expose image snapshots for Gemini Vision API calls & CV trace extraction
    useImperativeHandle(ref, () => ({
      getActiveLayerSnapshotBase64: () => {
        const src =
          activeLayer === 'bottom' ? bottomAlignedCanvasRef.current : topBaseCanvasRef.current;
        return src ? src.toDataURL('image/png') : null;
      },
      getLayerCanvas: (side: BoardSide) => {
        return side === 'bottom' ? bottomAlignedCanvasRef.current : topBaseCanvasRef.current;
      },
      cropActiveLayerBbox: (bbox) => {
        const src =
          activeLayer === 'bottom' ? bottomAlignedCanvasRef.current : topBaseCanvasRef.current;
        return src ? cropRegionToBase64(src, bbox, 24) : null;
      },
    }));

    // Coordinate conversion: client event -> board (x, y)
    const clientToBoard = useCallback(
      (clientX: number, clientY: number): Point2D => {
        const rect = canvasRef.current?.getBoundingClientRect();
        if (!rect) return { x: 0, y: 0 };
        const sx = clientX - rect.left;
        const sy = clientY - rect.top;
        return {
          x: (sx - pan.x) / zoom,
          y: (sy - pan.y) / zoom,
        };
      },
      [pan, zoom]
    );

    const getResizeHandles = useCallback(
      (bbox: { x: number; y: number; width: number; height: number }): Array<{
        handle: ResizeHandle;
        x: number;
        y: number;
        cursor: string;
      }> => [
        { handle: 'nw', x: bbox.x, y: bbox.y, cursor: 'nwse-resize' },
        { handle: 'n', x: bbox.x + bbox.width / 2, y: bbox.y, cursor: 'ns-resize' },
        { handle: 'ne', x: bbox.x + bbox.width, y: bbox.y, cursor: 'nesw-resize' },
        { handle: 'e', x: bbox.x + bbox.width, y: bbox.y + bbox.height / 2, cursor: 'ew-resize' },
        { handle: 'se', x: bbox.x + bbox.width, y: bbox.y + bbox.height, cursor: 'nwse-resize' },
        { handle: 's', x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height, cursor: 'ns-resize' },
        { handle: 'sw', x: bbox.x, y: bbox.y + bbox.height, cursor: 'nesw-resize' },
        { handle: 'w', x: bbox.x, y: bbox.y + bbox.height / 2, cursor: 'ew-resize' },
      ],
      []
    );

    const findResizeHandleAt = useCallback(
      (pt: Point2D) => {
        if (!visibility.showParts || !selectedComponentId) return null;
        const comp = components.find((c) => c.id === selectedComponentId);
        if (!comp || comp.visible === false) return null;
        if (viewMode !== 'xray' && comp.side !== activeLayer) return null;
        const tol = 9 / zoom;
        for (const h of getResizeHandles(comp.bbox)) {
          if (Math.abs(pt.x - h.x) <= tol && Math.abs(pt.y - h.y) <= tol) {
            return { comp, ...h };
          }
        }
        return null;
      },
      [visibility.showParts, selectedComponentId, components, viewMode, activeLayer, zoom, getResizeHandles]
    );

    const getComponentLabelRect = useCallback(
      (
        comp: DetectedComponent,
        bbox: { x: number; y: number; width: number; height: number },
        labelOffset?: Point2D
      ) => {
        const labelText = showComponentNames
          ? `${comp.designator} · ${comp.partNumber}`
          : comp.designator;
        const fontSize = Math.max(8, 11 / zoom);
        const ctx = canvasRef.current?.getContext('2d');
        let textW = labelText.length * fontSize * 0.62;
        if (ctx) {
          ctx.save();
          ctx.font = `600 ${fontSize}px "JetBrains Mono", monospace`;
          textW = ctx.measureText(labelText).width;
          ctx.restore();
        }
        const padX = 5 / zoom;
        const tagW = textW + padX * 2;
        const tagH = fontSize + 5 / zoom;
        const offsetX = labelOffset ? labelOffset.x : 0;
        const offsetY = labelOffset ? labelOffset.y : -2 / zoom;
        const tagX = bbox.x + offsetX;
        const tagBottomY = bbox.y + offsetY;
        const tagY = tagBottomY - tagH;
        return {
          labelText,
          fontSize,
          padX,
          tagX,
          tagY,
          tagBottomY,
          tagW,
          tagH,
          offsetX,
          offsetY,
        };
      },
      [showComponentNames, zoom]
    );

    const findLabelAt = useCallback(
      (pt: Point2D) => {
        if (!visibility.showParts) return null;
        const pad = 3 / zoom;
        for (let i = components.length - 1; i >= 0; i--) {
          const c = components[i];
          if (c.visible === false) continue;
          if (viewMode !== 'xray' && c.side !== activeLayer) continue;
          const rect = getComponentLabelRect(c, c.bbox, c.labelOffset);
          if (
            pt.x >= rect.tagX - pad &&
            pt.x <= rect.tagX + rect.tagW + pad &&
            pt.y >= rect.tagY - pad &&
            pt.y <= rect.tagY + rect.tagH + pad
          ) {
            return { comp: c, rect };
          }
        }
        return null;
      },
      [visibility.showParts, components, activeLayer, viewMode, zoom, getComponentLabelRect]
    );

    // Hit testing helpers
    const findPinAt = useCallback(
      (pt: Point2D, tolerance = 11, allowOppositeLayer = false) => {
        if (!visibility.showParts) return null;
        const scaledTol =
          (tolerance * pinBoardScale) / Math.max(0.45, Math.min(1.5, zoom));
        for (const comp of components) {
          if (comp.visible === false) continue;
          const sameLayerOrXray = viewMode === 'xray' || comp.side === activeLayer;
          for (const pin of comp.pins) {
            if (!sameLayerOrXray && !allowOppositeLayer && !pin.isThroughHole) continue;
            if (Math.hypot(pin.x - pt.x, pin.y - pt.y) <= scaledTol) {
              return { comp, pin };
            }
          }
        }
        return null;
      },
      [visibility.showParts, components, activeLayer, viewMode, zoom, pinBoardScale]
    );

    const findViaAt = useCallback(
      (pt: Point2D, tolerance = 8) => {
        if (!visibility.showVias) return null;
        const visibleNetMap = new Map<string, boolean>();
        nets.forEach((n) => visibleNetMap.set(n.id, n.visible));
        for (let i = vias.length - 1; i >= 0; i--) {
          const v = vias[i];
          if (v.visible === false) continue;
          if (v.netId && visibleNetMap.get(v.netId) === false) continue;
          const hitR = Math.max(v.diameter / 2 + 4 / zoom, tolerance / zoom, 8);
          if (Math.hypot(v.x - pt.x, v.y - pt.y) <= hitR) return v;
        }
        return null;
      },
      [visibility.showVias, nets, vias, zoom]
    );

    const findComponentAt = useCallback(
      (pt: Point2D) => {
        if (!visibility.showParts) return null;
        for (let i = components.length - 1; i >= 0; i--) {
          const c = components[i];
          if (c.visible === false) continue;
          if (viewMode !== 'xray' && c.side !== activeLayer) continue;
          if (
            pt.x >= c.bbox.x &&
            pt.x <= c.bbox.x + c.bbox.width &&
            pt.y >= c.bbox.y &&
            pt.y <= c.bbox.y + c.bbox.height
          ) {
            return c;
          }
        }
        return null;
      },
      [visibility.showParts, components, activeLayer, viewMode]
    );

    const distToSegment = (p: Point2D, a: Point2D, b: Point2D) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
      return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
    };

    const segmentIntersectsRect = (
      a: Point2D,
      b: Point2D,
      rx: number,
      ry: number,
      rw: number,
      rh: number
    ): boolean => {
      const maxX = rx + rw;
      const maxY = ry + rh;
      if (
        (a.x < rx && b.x < rx) ||
        (a.x > maxX && b.x > maxX) ||
        (a.y < ry && b.y < ry) ||
        (a.y > maxY && b.y > maxY)
      ) {
        return false;
      }
      if (
        (a.x >= rx && a.x <= maxX && a.y >= ry && a.y <= maxY) ||
        (b.x >= rx && b.x <= maxX && b.y >= ry && b.y <= maxY)
      ) {
        return true;
      }
      let t0 = 0;
      let t1 = 1;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const checks: Array<[number, number]> = [
        [-dx, a.x - rx],
        [dx, maxX - a.x],
        [-dy, a.y - ry],
        [dy, maxY - a.y],
      ];
      for (const [p, q] of checks) {
        if (Math.abs(p) < 1e-8) {
          if (q < 0) return false;
        } else {
          const r = q / p;
          if (p < 0) {
            if (r > t1) return false;
            if (r > t0) t0 = r;
          } else {
            if (r < t0) return false;
            if (r < t1) t1 = r;
          }
        }
      }
      return t0 <= t1;
    };

    const findTraceAt = useCallback(
      (pt: Point2D, tolerance = 9) => {
        if (!visibility.showTraces) return null;
        const visibleNetMap = new Map<string, boolean>();
        nets.forEach((n) => visibleNetMap.set(n.id, n.visible));
        for (let ti = traces.length - 1; ti >= 0; ti--) {
          const tr = traces[ti];
          if (visibleNetMap.get(tr.netId) === false) continue;
          if (viewMode !== 'xray' && tr.side !== activeLayer) continue;
          const rawWeight = Math.max(0.3, Math.min(6.0, (tr.width || 3.5) / 3.5));
          const renderedHalfW = Math.max(effectiveBaseTraceWidth * rawWeight, 2.0 / zoom) * 0.6;
          const hitTol = Math.max(tolerance, renderedHalfW, 6 / zoom);
          for (let i = 0; i < tr.points.length - 1; i++) {
            if (distToSegment(pt, tr.points[i], tr.points[i + 1]) <= hitTol) {
              return tr;
            }
          }
        }
        return null;
      },
      [visibility.showTraces, traces, nets, activeLayer, viewMode, effectiveBaseTraceWidth, zoom]
    );

    const findZoneAt = useCallback(
      (pt: Point2D): CopperZone | null => {
        if (visibility.showZones === false) return null;
        const visibleNetMap = new Map<string, boolean>();
        nets.forEach((n) => visibleNetMap.set(n.id, n.visible));

        let best: CopperZone | null = null;
        let bestArea = Infinity;
        for (const z of zones) {
          if (z.visible === false) continue;
          if (z.netId && visibleNetMap.get(z.netId) === false) continue;
          if (viewMode !== 'xray' && z.side !== activeLayer) continue;
          if (!isPointInCopperZone(pt.x, pt.y, z, 6 / zoom)) continue;

          let area = 0;
          for (let i = 0, j = z.points.length - 1; i < z.points.length; j = i++) {
            area += z.points[j].x * z.points[i].y - z.points[i].x * z.points[j].y;
          }
          const absArea = Math.abs(area * 0.5);
          if (absArea < bestArea) {
            bestArea = absArea;
            best = z;
          }
        }
        return best;
      },
      [visibility.showZones, nets, zones, viewMode, activeLayer, zoom]
    );

    const commitCurrentTrace = useCallback(
      (endPinId?: string, mergeNetId?: string) => {
        if (!activeTrace || activeTrace.points.length < 2) {
          setActiveTrace(null);
          return;
        }
        onCommitTrace({
          points: activeTrace.points,
          side: activeLayer,
          netId: activeTrace.netId ?? selectedNetId,
          startPinId: activeTrace.startPinId,
          endPinId,
          mergeWithNetId: mergeNetId,
        });
        setActiveTrace(null);
      },
      [activeTrace, activeLayer, selectedNetId, onCommitTrace]
    );

    const commitCurrentZone = useCallback(
      (overridePts?: Point2D[]) => {
        const rawPts = overridePts ?? activeZone?.points;
        if (!rawPts || rawPts.length < 3) {
          setActiveZone(null);
          return;
        }
        // Remove accidental duplicate trailing vertex created by double-click
        const cleanedPts = [...rawPts];
        while (cleanedPts.length > 3) {
          const a = cleanedPts[cleanedPts.length - 1];
          const b = cleanedPts[cleanedPts.length - 2];
          if (Math.hypot(a.x - b.x, a.y - b.y) < 4 / zoom) {
            cleanedPts.pop();
          } else {
            break;
          }
        }
        onCommitZone({
          points: cleanedPts,
          side: activeLayer,
          netId: activeZone?.netId ?? null,
          detectMode: 'manual',
        });
        setActiveZone(null);
      },
      [activeZone, activeLayer, onCommitZone, zoom]
    );

    // Keyboard shortcuts: Space (pan), V/B/C/T/A/P/F tools, X (place via & flip layer!), Enter/Escape
    useEffect(() => {
      const isTyping = (target: EventTarget | null) => {
        const el = target as HTMLElement | null;
        return (
          el?.tagName === 'INPUT' ||
          el?.tagName === 'TEXTAREA' ||
          el?.tagName === 'SELECT' ||
          el?.isContentEditable
        );
      };

      const onKeyDown = (e: KeyboardEvent) => {
        if (isTyping(e.target)) return;
        if (e.code === 'Space') {
          e.preventDefault();
          setSpaceDown(true);
          return;
        }

        const key = e.key.toLowerCase();
        if (key === 'v') onToolModeChange('select');
        else if (key === 'b') onToolModeChange('block_select');
        else if (key === 'c') onToolModeChange('component_box');
        else if (key === 't') onToolModeChange('trace');
        else if (key === 'a') onToolModeChange('auto_trace');
        else if (key === 'g') onToolModeChange('draw_zone');
        else if (key === 'd') onToolModeChange('detect_zone');
        else if (key === 'p') onToolModeChange('via');
        else if (key === 'f') onToolModeChange('fiducial');
        else if (key === 'x') {
          e.preventDefault();
          const vx =
            activeTrace && activeTrace.points.length > 0
              ? activeTrace.points[activeTrace.points.length - 1].x
              : cursorBoardPos.x;
          const vy =
            activeTrace && activeTrace.points.length > 0
              ? activeTrace.points[activeTrace.points.length - 1].y
              : cursorBoardPos.y;

          // If currently drawing a trace with >=2 points, commit first segment on current layer
          let resolvedNetId = activeTrace?.netId ?? selectedNetId;
          if (activeTrace && activeTrace.points.length >= 2) {
            resolvedNetId = onCommitTrace({
              points: activeTrace.points,
              side: activeLayer,
              netId: resolvedNetId,
              startPinId: activeTrace.startPinId,
            });
          }

          const viaNetId = onPlaceViaAndFlip(vx, vy, resolvedNetId);
          // Continue routing seamlessly on the flipped opposite layer from the exact Via (x, y)!
          if (toolMode === 'trace' || activeTrace) {
            setActiveTrace({
              points: [{ x: vx, y: vy }],
              netId: viaNetId,
            });
          }
        } else if (e.key === 'Enter') {
          if (activeZone && activeZone.points.length >= 3) {
            commitCurrentZone();
          } else if (activeTrace && activeTrace.points.length >= 2) {
            commitCurrentTrace();
          } else if (autoTracePreview && autoTracePreview.length >= 2) {
            onCommitTrace({
              points: autoTracePreview,
              side: activeLayer,
              netId: selectedNetId,
            });
            setAutoTracePreview(null);
          }
        } else if (e.key === 'Escape') {
          setActiveTrace(null);
          setActiveZone(null);
          setBoxDrag(null);
          setBlockDrag(null);
          setDragState(null);
          setAutoTracePreview(null);
          onCancelPlacePinMode?.();
        }
      };

      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          setSpaceDown(false);
        }
      };

      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
      };
    }, [
      onToolModeChange,
      activeTrace,
      activeZone,
      cursorBoardPos,
      selectedNetId,
      activeLayer,
      onCommitTrace,
      onPlaceViaAndFlip,
      toolMode,
      commitCurrentTrace,
      commitCurrentZone,
      autoTracePreview,
      onCancelPlacePinMode,
    ]);

    // Canvas Render Loop
    useEffect(() => {
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      const dpr = window.devicePixelRatio || 1;
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (cw <= 0 || ch <= 0) return;
      if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
        canvas.width = Math.round(cw * dpr);
        canvas.height = Math.round(ch * dpr);
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Workspace backdrop + subtle CAD grid
      ctx.fillStyle = theme === 'light' ? '#EEF2F9' : '#070A10';
      ctx.fillRect(0, 0, cw, ch);

      const gridStep = Math.max(16, 40 * zoom);
      ctx.strokeStyle =
        theme === 'light' ? 'rgba(148, 163, 184, 0.25)' : 'rgba(31, 41, 55, 0.35)';
      ctx.lineWidth = 1;
      const ox = ((pan.x % gridStep) + gridStep) % gridStep;
      const oy = ((pan.y % gridStep) + gridStep) % gridStep;
      for (let gx = ox; gx < cw; gx += gridStep) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, ch);
        ctx.stroke();
      }
      for (let gy = oy; gy < ch; gy += gridStep) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(cw, gy);
        ctx.stroke();
      }

      // World transform
      ctx.translate(pan.x, pan.y);
      ctx.scale(zoom, zoom);

      // 1. PCB Imagery
      const topSrc = topRenderCanvasRef.current || topBaseCanvasRef.current;
      const botSrc = bottomRenderCanvasRef.current || bottomAlignedCanvasRef.current;

      if (viewMode === 'top') {
        if (topSrc) {
          ctx.drawImage(topSrc, 0, 0, boardWidth, boardHeight);
        } else if (topImageUrl) {
          ctx.fillStyle = theme === 'light' ? '#64748B' : '#94A3B8';
          ctx.font = '600 14px "JetBrains Mono", monospace';
          ctx.fillText('Decoding top PCB image...', 24, 36);
        }
      } else if (viewMode === 'bottom') {
        if (botSrc) {
          ctx.drawImage(botSrc, 0, 0, boardWidth, boardHeight);
        } else if (bottomImageUrl) {
          ctx.fillStyle = theme === 'light' ? '#64748B' : '#94A3B8';
          ctx.font = '600 14px "JetBrains Mono", monospace';
          ctx.fillText('Aligning bottom PCB layer...', 24, 36);
        }
      } else if (viewMode === 'xray') {
        if (topSrc) ctx.drawImage(topSrc, 0, 0, boardWidth, boardHeight);
        if (botSrc) {
          ctx.save();
          ctx.globalAlpha = transform.xrayOpacity;
          ctx.drawImage(botSrc, 0, 0, boardWidth, boardHeight);
          ctx.restore();
        }
      }

      const netMap = new Map<string, NetOverlay>();
      nets.forEach((n) => netMap.set(n.id, n));

      // 1b. Copper Zones / Ground Planes (rendered beneath wires, vias, and pads)
      if (visibility.showZones !== false) {
        for (const zone of zones) {
          if (zone.visible === false || zone.points.length < 3) continue;
          const net = zone.netId ? netMap.get(zone.netId) : undefined;
          if (net && !net.visible) continue;
          const isCurrentSide = zone.side === activeLayer;
          if (viewMode !== 'xray' && !isCurrentSide) continue;

          const isZoneSelected = selectedZoneId === zone.id;
          const isHighlighted =
            isZoneSelected ||
            hoveredNetId === zone.netId ||
            selectedNetId === zone.netId;
          const color = net?.color || '#10B981';

          const buildZoneSubpaths = () => {
            ctx.beginPath();
            zone.points.forEach((pt, idx) => {
              if (idx === 0) ctx.moveTo(pt.x, pt.y);
              else ctx.lineTo(pt.x, pt.y);
            });
            ctx.closePath();
            if (zone.holes && zone.holes.length > 0) {
              for (const hole of zone.holes) {
                if (hole.length < 3) continue;
                hole.forEach((pt, idx) => {
                  if (idx === 0) ctx.moveTo(pt.x, pt.y);
                  else ctx.lineTo(pt.x, pt.y);
                });
                ctx.closePath();
              }
            }
          };

          ctx.save();
          buildZoneSubpaths();
          ctx.globalAlpha =
            viewMode === 'xray' && !isCurrentSide && !isZoneSelected
              ? 0.1
              : isZoneSelected
                ? 0.28
                : isHighlighted
                  ? 0.24
                  : 0.16;
          ctx.fillStyle = color;
          ctx.fill('evenodd');

          // Clipped CAD diagonal hatch lines inside zone
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const pt of zone.points) {
            if (pt.x < minX) minX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y > maxY) maxY = pt.y;
          }
          const spanSum = maxX - minX + (maxY - minY);
          const hatchStep = Math.max(14, spanSum / 140);
          ctx.save();
          buildZoneSubpaths();
          ctx.clip('evenodd');
          ctx.globalAlpha =
            viewMode === 'xray' && !isCurrentSide && !isZoneSelected ? 0.14 : isZoneSelected ? 0.34 : 0.2;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.1 / zoom;
          ctx.beginPath();
          const hStart = minX + minY;
          const hEnd = maxX + maxY;
          for (let d = hStart; d <= hEnd; d += hatchStep) {
            ctx.moveTo(d - maxY, maxY);
            ctx.lineTo(d - minY, minY);
          }
          ctx.stroke();
          ctx.restore();

          // Zone perimeter & hole cutout outlines
          buildZoneSubpaths();
          ctx.globalAlpha = viewMode === 'xray' && !isCurrentSide && !isZoneSelected ? 0.55 : 0.92;
          if (isZoneSelected) {
            ctx.shadowColor = '#22D3EE';
            ctx.shadowBlur = 12;
          }
          ctx.strokeStyle = isZoneSelected ? '#22D3EE' : color;
          ctx.lineWidth = (isZoneSelected ? 2.4 : 1.5) / zoom;
          if (zone.side === 'bottom' && viewMode === 'xray') {
            ctx.setLineDash([8 / zoom, 5 / zoom]);
          }
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.shadowBlur = 0;

          // Clearance isolation rings & thermal-spoke indicators for collided Vias / Pins
          const collisions = inspectCopperZoneCollisions(zone, components, vias);
          for (const item of collisions) {
            if (item.status === 'isolated' || item.status === 'conflict') {
              const clearR = (item.kind === 'via' ? 14 : 9 * pinBoardScale) + 3 / zoom;
              ctx.save();
              ctx.beginPath();
              ctx.arc(item.x, item.y, clearR, 0, Math.PI * 2);
              ctx.strokeStyle = isZoneSelected ? '#F59E0B' : 'rgba(15, 23, 42, 0.85)';
              ctx.lineWidth = (isZoneSelected ? 2.0 : 2.6) / zoom;
              ctx.setLineDash([3.5 / zoom, 2.5 / zoom]);
              ctx.stroke();
              ctx.restore();
            } else if (item.status === 'connected' && (isZoneSelected || isHighlighted)) {
              const rIn = (item.kind === 'via' ? 11 : 6 * pinBoardScale);
              const rOut = rIn + 8 / zoom;
              ctx.save();
              ctx.strokeStyle = color;
              ctx.lineWidth = Math.max(1.8, 2.2 / zoom);
              ctx.beginPath();
              ctx.moveTo(item.x - rOut, item.y);
              ctx.lineTo(item.x - rIn, item.y);
              ctx.moveTo(item.x + rIn, item.y);
              ctx.lineTo(item.x + rOut, item.y);
              ctx.moveTo(item.x, item.y - rOut);
              ctx.lineTo(item.x, item.y - rIn);
              ctx.moveTo(item.x, item.y + rIn);
              ctx.lineTo(item.x, item.y + rOut);
              ctx.stroke();
              ctx.restore();
            }
          }

          // Zone label badge inside polygon top-left safe anchor
          const badgeText = `${net?.name || 'GND'} · ${zone.side === 'bottom' ? 'BOT' : 'TOP'}`;
          const fontSize = Math.max(9, 11 / zoom);
          ctx.font = `700 ${fontSize}px "JetBrains Mono", monospace`;
          const textW = ctx.measureText(badgeText).width;
          const padX = 5 / zoom;
          const bx = minX + 10 / zoom;
          const by = minY + 10 / zoom;
          ctx.globalAlpha = 0.92;
          ctx.fillStyle = isZoneSelected ? '#0891B2' : 'rgba(11, 15, 23, 0.88)';
          ctx.fillRect(bx, by, textW + padX * 2, fontSize + 5 / zoom);
          ctx.strokeStyle = isZoneSelected ? '#22D3EE' : color;
          ctx.lineWidth = 1.1 / zoom;
          ctx.strokeRect(bx, by, textW + padX * 2, fontSize + 5 / zoom);
          ctx.fillStyle = isZoneSelected ? '#FFFFFF' : color;
          ctx.fillText(badgeText, bx + padX, by + fontSize + 1.5 / zoom);
          ctx.restore();
        }
      }

      // 2. Vector Traces
      if (visibility.showTraces) {
        for (const tr of traces) {
          const net = netMap.get(tr.netId);
          if (net && !net.visible) continue;
          const isCurrentSide = tr.side === activeLayer;
          if (viewMode !== 'xray' && !isCurrentSide) continue;

          const isTraceSelected =
            selectedTraceId === tr.id || selectedTraceIds.includes(tr.id);
          const isHighlighted =
            hoveredNetId === tr.netId ||
            selectedNetId === tr.netId ||
            isTraceSelected;
          const color = net?.color || '#06B6D4';

          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.globalAlpha = viewMode === 'xray' && !isCurrentSide && !isTraceSelected ? 0.52 : 0.94;
          if (isHighlighted) {
            ctx.shadowColor = isTraceSelected ? '#22D3EE' : color;
            ctx.shadowBlur = isTraceSelected ? 16 : 12;
          }
          ctx.strokeStyle = color;
          const rawWeight = Math.max(0.3, Math.min(6.0, (tr.width || 3.5) / 3.5));
          const baseWorldWidth = Math.max(effectiveBaseTraceWidth * rawWeight, 2.0 / zoom);
          ctx.lineWidth = isHighlighted
            ? baseWorldWidth + Math.max(2.5, baseWorldWidth * 0.28)
            : baseWorldWidth;
          if (tr.side === 'bottom' && viewMode === 'xray') {
            ctx.setLineDash([Math.max(8, baseWorldWidth * 1.4), Math.max(5, baseWorldWidth * 0.9)]);
          }
          ctx.beginPath();
          tr.points.forEach((pt, idx) => {
            if (idx === 0) ctx.moveTo(pt.x, pt.y);
            else ctx.lineTo(pt.x, pt.y);
          });
          ctx.stroke();

          if (isTraceSelected) {
            ctx.shadowBlur = 0;
            ctx.setLineDash([]);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
            ctx.lineWidth = Math.max(1.4 / zoom, baseWorldWidth * 0.26);
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      // 3. Through-Hole Vias (auto-synced THT pins + board vias)
      if (visibility.showVias) {
        for (const via of vias) {
          if (via.visible === false) continue;
          const net = via.netId ? netMap.get(via.netId) : undefined;
          if (net && !net.visible) continue;
          const isDraggingVia = dragState?.kind === 'move_via' && dragState.viaId === via.id;
          const vx = isDraggingVia ? dragState.currentPos.x : via.x;
          const vy = isDraggingVia ? dragState.currentPos.y : via.y;
          const isViaSelected =
            selectedViaId === via.id || selectedViaIds.includes(via.id);
          const color = net?.color || '#F59E0B';
          const isHighlighted =
            isViaSelected ||
            (via.netId && (hoveredNetId === via.netId || selectedNetId === via.netId));
          const viaOuterR = Math.max(via.diameter / 2, 4 / zoom);

          ctx.save();
          if (isHighlighted) {
            ctx.shadowColor = isViaSelected ? '#22D3EE' : color;
            ctx.shadowBlur = isViaSelected ? 14 : 10;
          }
          ctx.beginPath();
          ctx.arc(vx, vy, viaOuterR, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(11, 15, 23, 0.85)';
          ctx.fill();
          ctx.lineWidth = Math.max(2.2, 1.5 / zoom);
          ctx.strokeStyle = isViaSelected ? '#22D3EE' : color;
          ctx.stroke();

          if (isViaSelected) {
            ctx.beginPath();
            ctx.arc(vx, vy, viaOuterR + 4.5 / zoom, 0, Math.PI * 2);
            ctx.lineWidth = 1.6 / zoom;
            ctx.setLineDash([4 / zoom, 3 / zoom]);
            ctx.strokeStyle = '#22D3EE';
            ctx.stroke();
            ctx.setLineDash([]);
          }

          ctx.beginPath();
          ctx.arc(vx, vy, Math.max(viaOuterR * 0.34, 1.6 / zoom), 0, Math.PI * 2);
          ctx.fillStyle = '#F8FAFC';
          ctx.fill();

          if (zoom > 0.55 || isViaSelected) {
            ctx.font = `600 ${Math.max(8, 9.5 / zoom)}px "JetBrains Mono", monospace`;
            ctx.fillStyle = isViaSelected ? '#22D3EE' : color;
            ctx.fillText(via.label || 'VIA', vx + viaOuterR + 3.5 / zoom, vy - 3.5 / zoom);
          }
          ctx.restore();
        }
      }

      // 4. Component Bounding Boxes & Pin Pads
      if (visibility.showParts) {
        for (const comp of components) {
          if (comp.visible === false) continue;
          const isCurrentSide = comp.side === activeLayer;
          if (viewMode !== 'xray' && !isCurrentSide) continue;
          const isSingleSelected = comp.id === selectedComponentId;
          const isSelected =
            isSingleSelected || selectedComponentIds.includes(comp.id);
          const effectiveBbox =
            dragState &&
            (dragState.kind === 'resize_box' || dragState.kind === 'move_box') &&
            dragState.compId === comp.id
              ? dragState.currentBbox
              : comp.bbox;
          const effectiveLabelOffset =
            dragState?.kind === 'move_label' && dragState.compId === comp.id
              ? dragState.currentOffset
              : comp.labelOffset;

          ctx.save();
          ctx.globalAlpha = viewMode === 'xray' && !isCurrentSide ? 0.5 : 1;
          ctx.strokeStyle = isSelected ? '#22D3EE' : 'rgba(56, 189, 248, 0.55)';
          ctx.lineWidth = (isSelected ? 2.5 : 1.25) / zoom;
          ctx.fillStyle = isSelected
            ? 'rgba(6, 182, 212, 0.14)'
            : 'rgba(6, 182, 212, 0.03)';
          ctx.fillRect(effectiveBbox.x, effectiveBbox.y, effectiveBbox.width, effectiveBbox.height);
          ctx.strokeRect(effectiveBbox.x, effectiveBbox.y, effectiveBbox.width, effectiveBbox.height);

          // 8 Resize Handles when single-selected in Select mode
          if (isSingleSelected && toolMode === 'select') {
            const hs = 7 / zoom;
            for (const h of getResizeHandles(effectiveBbox)) {
              ctx.fillStyle = '#FFFFFF';
              ctx.strokeStyle = '#0891B2';
              ctx.lineWidth = 1.5 / zoom;
              ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
              ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
            }
          }

          // Designator / Component Name tag (draggable!)
          const labelRect = getComponentLabelRect(comp, effectiveBbox, effectiveLabelOffset);
          if (effectiveLabelOffset) {
            const labelCx = labelRect.tagX + labelRect.tagW / 2;
            const labelCy = labelRect.tagY + labelRect.tagH / 2;
            const nearestX = Math.max(
              effectiveBbox.x,
              Math.min(labelCx, effectiveBbox.x + effectiveBbox.width)
            );
            const nearestY = Math.max(
              effectiveBbox.y,
              Math.min(labelCy, effectiveBbox.y + effectiveBbox.height)
            );
            if (Math.hypot(labelCx - nearestX, labelCy - nearestY) > 6 / zoom) {
              ctx.save();
              ctx.beginPath();
              ctx.setLineDash([3 / zoom, 3 / zoom]);
              ctx.strokeStyle = isSelected ? 'rgba(34, 211, 238, 0.8)' : 'rgba(148, 163, 184, 0.6)';
              ctx.lineWidth = 1.1 / zoom;
              ctx.moveTo(labelCx, labelCy);
              ctx.lineTo(nearestX, nearestY);
              ctx.stroke();
              ctx.restore();
            }
          }

          ctx.fillStyle = isSelected ? '#0891B2' : 'rgba(11, 15, 23, 0.88)';
          ctx.fillRect(labelRect.tagX, labelRect.tagY, labelRect.tagW, labelRect.tagH);
          if (isSelected || effectiveLabelOffset) {
            ctx.strokeStyle = isSelected ? '#22D3EE' : 'rgba(56, 189, 248, 0.45)';
            ctx.lineWidth = 1 / zoom;
            ctx.strokeRect(labelRect.tagX, labelRect.tagY, labelRect.tagW, labelRect.tagH);
          }
          ctx.font = `600 ${labelRect.fontSize}px "JetBrains Mono", monospace`;
          ctx.fillStyle = isSelected ? '#FFFFFF' : '#E2E8F0';
          ctx.fillText(
            labelRect.labelText,
            labelRect.tagX + labelRect.padX,
            labelRect.tagBottomY - 2.5 / zoom
          );

          // Component Pins (draggable!) — keep pins visible dimly even when their net traces are hidden
          for (const pin of comp.pins) {
            const net = pin.netId ? netMap.get(pin.netId) : undefined;
            const isNetHidden = Boolean(net && !net.visible);
            const isDraggingPin =
              dragState?.kind === 'move_pin' &&
              dragState.compId === comp.id &&
              dragState.pinId === pin.id;
            const px = isDraggingPin ? dragState.currentPos.x : pin.x;
            const py = isDraggingPin ? dragState.currentPos.y : pin.y;
            const isPinSelected = isSingleSelected && selectedPinId === pin.id;
            const pinColor = isNetHidden
              ? '#64748B'
              : net
                ? net.color
                : '#94A3B8';
            const isNetHighlighted =
              !isNetHidden &&
              pin.netId &&
              (hoveredNetId === pin.netId || selectedNetId === pin.netId);
            const pinRad = (isNetHighlighted || isPinSelected || isDraggingPin ? 6 : 4.5) * pinBoardScale;

            if (isPinSelected || isDraggingPin) {
              ctx.save();
              ctx.beginPath();
              ctx.arc(px, py, pinRad + 4.5 / zoom, 0, Math.PI * 2);
              ctx.lineWidth = 1.6 / zoom;
              ctx.setLineDash([3.5 / zoom, 2.5 / zoom]);
              ctx.strokeStyle = '#22D3EE';
              ctx.stroke();
              ctx.restore();
            }

            ctx.beginPath();
            ctx.arc(px, py, pinRad, 0, Math.PI * 2);
            ctx.fillStyle = net && !isNetHidden ? pinColor : '#0F172A';
            ctx.fill();
            ctx.lineWidth = Math.max(1.5 * pinBoardScale, 1.2 / zoom);
            ctx.strokeStyle =
              isDraggingPin || isPinSelected
                ? '#22D3EE'
                : isNetHighlighted
                  ? '#FFFFFF'
                  : pinColor;
            ctx.stroke();

            if (zoom >= 0.9 || isSelected || isDraggingPin) {
              ctx.font = `600 ${Math.max(8, 10 / zoom)}px "JetBrains Mono", monospace`;
              ctx.fillStyle = isDraggingPin || isPinSelected ? '#22D3EE' : '#F8FAFC';
              ctx.fillText(pin.pinNumber, px + pinRad + 2.5 / zoom, py + 3 / zoom);
            }
          }
          ctx.restore();
        }
      }

      // 5. Fiducial Calibration Markers
      if (toolMode === 'fiducial' || fiducials.some((f) => f.top || f.bottom)) {
        const sw = bottomImgRef.current?.naturalWidth || boardWidth;
        const sh = bottomImgRef.current?.naturalHeight || boardHeight;
        const drawMarker = (
          pt: Point2D,
          label: string,
          strokeColor: string,
          textColor: string,
          radiusScale = 1
        ) => {
          ctx.save();
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 1.6 / zoom;
          const r = (16 * radiusScale) / zoom;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
          ctx.moveTo(pt.x - r * 1.4, pt.y);
          ctx.lineTo(pt.x + r * 1.4, pt.y);
          ctx.moveTo(pt.x, pt.y - r * 1.4);
          ctx.lineTo(pt.x, pt.y + r * 1.4);
          ctx.stroke();
          ctx.font = `700 ${11 / zoom}px "JetBrains Mono", monospace`;
          ctx.fillStyle = textColor;
          ctx.fillText(label, pt.x + r + 3 / zoom, pt.y - 4 / zoom);
          ctx.restore();
        };

        fiducials.forEach((f, idx) => {
          if (toolMode !== 'fiducial' && idx > 3) return;
          const activeOpacity = toolMode === 'fiducial' ? 1 : 0.65;

          if (viewMode === 'top' || viewMode === 'xray') {
            if (f.top) {
              drawMarker(
                f.top,
                `F${idx + 1}`,
                `rgba(245, 158, 11, ${activeOpacity})`,
                '#FBBF24'
              );
            }
          }

          if ((viewMode === 'bottom' || viewMode === 'xray') && f.bottom) {
            const dispBottom = mapRawBottomToDisplayed(
              f.bottom,
              sw,
              sh,
              boardWidth,
              boardHeight,
              transform
            );
            if (viewMode === 'xray') {
              drawMarker(
                dispBottom,
                '',
                `rgba(16, 185, 129, ${activeOpacity})`,
                '#34D399',
                0.72
              );
            } else {
              drawMarker(
                dispBottom,
                `F${idx + 1}`,
                `rgba(245, 158, 11, ${activeOpacity})`,
                '#FBBF24'
              );
            }
          }
        });
      }

      // 6. Active Component Box Rubberband
      if (boxDrag) {
        const bx = Math.min(boxDrag.start.x, boxDrag.current.x);
        const by = Math.min(boxDrag.start.y, boxDrag.current.y);
        const bw = Math.abs(boxDrag.current.x - boxDrag.start.x);
        const bh = Math.abs(boxDrag.current.y - boxDrag.start.y);
        ctx.save();
        ctx.strokeStyle = '#22D3EE';
        ctx.fillStyle = 'rgba(6, 182, 212, 0.16)';
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }

      // 6b. Block Marquee Selection Box
      if (blockDrag) {
        const bx = Math.min(blockDrag.start.x, blockDrag.current.x);
        const by = Math.min(blockDrag.start.y, blockDrag.current.y);
        const bw = Math.abs(blockDrag.current.x - blockDrag.start.x);
        const bh = Math.abs(blockDrag.current.y - blockDrag.start.y);
        ctx.save();
        ctx.strokeStyle = '#818CF8';
        ctx.fillStyle = 'rgba(99, 102, 241, 0.15)';
        ctx.lineWidth = 1.8 / zoom;
        ctx.setLineDash([5 / zoom, 3 / zoom]);
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.restore();
      }

      // 7. Active Trace Drawing Rubberband
      if (activeTrace && activeTrace.points.length > 0) {
        const netColor =
          (activeTrace.netId && netMap.get(activeTrace.netId)?.color) || '#22D3EE';
        ctx.save();
        ctx.strokeStyle = netColor;
        ctx.lineWidth = Math.max(effectiveBaseTraceWidth, 2.2 / zoom);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowColor = netColor;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        activeTrace.points.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.lineTo(cursorBoardPos.x, cursorBoardPos.y);
        ctx.stroke();
        ctx.restore();
      }

      // 7b. Active Polygon Ground Zone Rubberband
      if (activeZone && activeZone.points.length > 0) {
        const zColor =
          (activeZone.netId && netMap.get(activeZone.netId)?.color) || '#10B981';
        ctx.save();
        ctx.beginPath();
        activeZone.points.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.lineTo(cursorBoardPos.x, cursorBoardPos.y);
        ctx.closePath();
        ctx.fillStyle = zColor;
        ctx.globalAlpha = 0.18;
        ctx.fill();

        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = zColor;
        ctx.lineWidth = 2 / zoom;
        ctx.setLineDash([6 / zoom, 4 / zoom]);
        ctx.stroke();
        ctx.setLineDash([]);

        activeZone.points.forEach((p, idx) => {
          ctx.beginPath();
          const r = idx === 0 && activeZone.points.length >= 3 ? 6 / zoom : 3.5 / zoom;
          ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
          ctx.fillStyle = idx === 0 ? '#FFFFFF' : zColor;
          ctx.fill();
          ctx.strokeStyle = zColor;
          ctx.lineWidth = 1.5 / zoom;
          ctx.stroke();
        });
        ctx.restore();
      }

      // 8. Auto-Trace Assist Suggested Path Preview
      if (autoTracePreview && autoTracePreview.length >= 2) {
        ctx.save();
        ctx.strokeStyle = '#34D399';
        ctx.lineWidth = Math.max(effectiveBaseTraceWidth * 1.15, 2.5 / zoom);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowColor = '#10B981';
        ctx.shadowBlur = 14;
        ctx.setLineDash([10 / zoom, 4 / zoom]);
        ctx.beginPath();
        autoTracePreview.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
        ctx.restore();
      }

      // 9. Ghost Via Preview when Place Via tool is active
      if (toolMode === 'via' && !dragState) {
        const ghostColor =
          (selectedNetId && netMap.get(selectedNetId)?.color) || '#F59E0B';
        const viaOuterR = Math.max(DEFAULT_VIA_DIAMETER / 2, 4 / zoom);
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.arc(cursorBoardPos.x, cursorBoardPos.y, viaOuterR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(11, 15, 23, 0.65)';
        ctx.fill();
        ctx.lineWidth = Math.max(2.2, 1.5 / zoom);
        ctx.strokeStyle = ghostColor;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cursorBoardPos.x, cursorBoardPos.y, Math.max(viaOuterR * 0.34, 1.6 / zoom), 0, Math.PI * 2);
        ctx.fillStyle = '#F8FAFC';
        ctx.fill();
        ctx.restore();
      }

      // 10. Ghost Pin Preview when placing a missing pin on a selected component
      if (placingPinForComponentId && !dragState) {
        const pinR = Math.max(6 * pinBoardScale, 4.5 / zoom);
        ctx.save();
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.arc(cursorBoardPos.x, cursorBoardPos.y, pinR, 0, Math.PI * 2);
        ctx.fillStyle = '#F59E0B';
        ctx.fill();
        ctx.lineWidth = Math.max(2, 1.6 / zoom);
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cursorBoardPos.x, cursorBoardPos.y, pinR * 1.45, 0, Math.PI * 2);
        ctx.setLineDash([4 / zoom, 3 / zoom]);
        ctx.strokeStyle = '#F59E0B';
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore();
    }, [
      boardWidth,
      boardHeight,
      topImageUrl,
      bottomImageUrl,
      viewMode,
      activeLayer,
      transform,
      enhancement,
      effectiveBaseTraceWidth,
      pinBoardScale,
      visibility,
      imagesVersion,
      pan,
      zoom,
      components,
      nets,
      traces,
      vias,
      zones,
      fiducials,
      toolMode,
      placingPinForComponentId,
      selectedComponentId,
      selectedPinId,
      selectedViaId,
      selectedNetId,
      hoveredNetId,
      selectedTraceId,
      selectedZoneId,
      selectedComponentIds,
      selectedViaIds,
      selectedTraceIds,
      boxDrag,
      blockDrag,
      dragState,
      activeTrace,
      activeZone,
      cursorBoardPos,
      autoTracePreview,
      showComponentNames,
      theme,
      getResizeHandles,
      getComponentLabelRect,
    ]);

    // ResizeObserver for crisp canvas redraws
    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const obs = new ResizeObserver(() => setImagesVersion((v) => v + 1));
      obs.observe(el);
      return () => obs.disconnect();
    }, []);

    // Mouse Wheel Zoom to Cursor
    const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
      e.preventDefault();
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.max(0.15, Math.min(8, zoom * factor));
      const worldX = (mouseX - pan.x) / zoom;
      const worldY = (mouseY - pan.y) / zoom;
      setZoom(nextZoom);
      setPan({
        x: mouseX - worldX * nextZoom,
        y: mouseY - worldY * nextZoom,
      });
    };

    const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
      // Middle mouse, right mouse, or Space+Left click -> Pan
      if (e.button === 1 || e.button === 2 || (e.button === 0 && spaceDown)) {
        e.preventDefault();
        setIsPanning(true);
        panStartRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          panX: pan.x,
          panY: pan.y,
        };
        return;
      }

      if (e.button !== 0) return;
      const pt = clientToBoard(e.clientX, e.clientY);

      if (toolMode === 'fiducial') {
        // Convert clicked canonical display point into raw unmirrored Bottom photo coordinates if calibrating Bottom
        if (fiducialStage.side === 'bottom') {
          const sw = bottomImgRef.current?.naturalWidth || boardWidth;
          const sh = bottomImgRef.current?.naturalHeight || boardHeight;
          const rawPt = mapDisplayedToRawBottom(
            pt,
            sw,
            sh,
            boardWidth,
            boardHeight,
            transform
          );
          onFiducialClick(rawPt);
        } else {
          onFiducialClick(pt);
        }
        return;
      }

      if (placingPinForComponentId && onAddComponentPin) {
        const hitVia = findViaAt(pt);
        const snapPt = hitVia ? { x: hitVia.x, y: hitVia.y } : pt;
        onAddComponentPin(placingPinForComponentId, snapPt);
        return;
      }

      if (toolMode === 'component_box') {
        setBoxDrag({ start: pt, current: pt });
        return;
      }

      if (toolMode === 'block_select') {
        setBlockDrag({ start: pt, current: pt, additive: e.shiftKey });
        return;
      }

      if (toolMode === 'auto_trace') {
        const srcCanvas =
          activeLayer === 'bottom'
            ? bottomRenderCanvasRef.current || bottomAlignedCanvasRef.current
            : topRenderCanvasRef.current || topBaseCanvasRef.current;
        if (!srcCanvas) return;
        const path = autoTraceCopperPath(srcCanvas, pt.x, pt.y);
        if (path.length >= 2) {
          setAutoTracePreview(path);
        }
        return;
      }

      if (toolMode === 'trace') {
        const hitPin = findPinAt(pt, 11, true);
        const hitVia = findViaAt(pt);
        const snapPt = hitPin
          ? { x: hitPin.pin.x, y: hitPin.pin.y }
          : hitVia
            ? { x: hitVia.x, y: hitVia.y }
            : pt;
        const targetNet = hitPin?.pin.netId ?? hitVia?.netId ?? null;

        if (!activeTrace) {
          setActiveTrace({
            points: [snapPt],
            netId: targetNet ?? selectedNetId,
            startPinId: hitPin?.pin.id,
          });
        } else {
          const nextPts = [...activeTrace.points, snapPt];
          // If user clicks an existing pin or via, finish & commit trace segment!
          if (hitPin || hitVia) {
            onCommitTrace({
              points: nextPts,
              side: activeLayer,
              netId: activeTrace.netId ?? targetNet ?? selectedNetId,
              startPinId: activeTrace.startPinId,
              endPinId: hitPin?.pin.id,
              mergeWithNetId:
                activeTrace.netId && targetNet && activeTrace.netId !== targetNet
                  ? targetNet
                  : undefined,
            });
            setActiveTrace(null);
          } else {
            setActiveTrace({ ...activeTrace, points: nextPts });
          }
        }
        return;
      }

      if (toolMode === 'draw_zone') {
        if (activeZone && activeZone.points.length >= 3) {
          const first = activeZone.points[0];
          if (Math.hypot(pt.x - first.x, pt.y - first.y) <= 12 / zoom) {
            commitCurrentZone();
            return;
          }
          setActiveZone({
            ...activeZone,
            points: [...activeZone.points, pt],
          });
        } else {
          setActiveZone({
            points: activeZone ? [...activeZone.points, pt] : [pt],
            netId: activeZone?.netId ?? null,
          });
        }
        return;
      }

      if (toolMode === 'detect_zone') {
        const srcCanvas =
          activeLayer === 'bottom'
            ? bottomAlignedCanvasRef.current
            : topBaseCanvasRef.current;
        if (!srcCanvas) {
          onNotify?.(`${activeLayer.toUpperCase()} PCB image is not loaded yet.`);
          return;
        }
        const detected = detectCopperZoneAtPoint({
          sourceCanvas: srcCanvas,
          boardWidth,
          boardHeight,
          seedBoardX: pt.x,
          seedBoardY: pt.y,
          side: activeLayer,
          existingComponents: components,
          existingVias: vias,
        });
        if (!detected) {
          onNotify?.(
            'No uniform copper pour detected at click point. Click on a copper ground plate or use Draw Zone (G).'
          );
          return;
        }
        onCommitZone({
          points: detected.points,
          holes: detected.holes,
          side: activeLayer,
          netId: null,
          detectMode: 'cv_flood',
          excludedPinIds: detected.excludedPinIds,
          excludedViaIds: detected.excludedViaIds,
        });
        return;
      }

      if (toolMode === 'via') {
        const hitVia = findViaAt(pt);
        if (hitVia) {
          onSelectVia(hitVia.id);
          onSelectNet(hitVia.netId);
          setDragState({
            kind: 'move_via',
            viaId: hitVia.id,
            startPt: pt,
            origPos: { x: hitVia.x, y: hitVia.y },
            currentPos: { x: hitVia.x, y: hitVia.y },
          });
          return;
        }
        const hitPin = findPinAt(pt, 11, true);
        const hitTrace = hitPin ? null : findTraceAt(pt);
        const snapPt = hitPin ? { x: hitPin.pin.x, y: hitPin.pin.y } : pt;
        const resolvedNet = hitPin?.pin.netId ?? hitTrace?.netId ?? selectedNetId;
        onAddVia(snapPt.x, snapPt.y, resolvedNet);
        return;
      }

      // Select / Inspect Mode (V)
      if (e.shiftKey) {
        const hitVia = findViaAt(pt);
        if (hitVia) {
          const exists = selectedViaIds.includes(hitVia.id);
          const nextVias = exists
            ? selectedViaIds.filter((id) => id !== hitVia.id)
            : [...selectedViaIds, hitVia.id];
          onBlockSelect({
            componentIds: selectedComponentIds,
            traceIds: selectedTraceIds,
            viaIds: nextVias,
          });
          return;
        }
        const hitTrace = findTraceAt(pt);
        if (hitTrace) {
          const exists = selectedTraceIds.includes(hitTrace.id);
          const nextTraces = exists
            ? selectedTraceIds.filter((id) => id !== hitTrace.id)
            : [...selectedTraceIds, hitTrace.id];
          onBlockSelect({
            componentIds: selectedComponentIds,
            traceIds: nextTraces,
            viaIds: selectedViaIds,
          });
          return;
        }
        const hitComp = findComponentAt(pt);
        if (hitComp) {
          const exists = selectedComponentIds.includes(hitComp.id);
          const nextComps = exists
            ? selectedComponentIds.filter((id) => id !== hitComp.id)
            : [...selectedComponentIds, hitComp.id];
          onBlockSelect({
            componentIds: nextComps,
            traceIds: selectedTraceIds,
            viaIds: selectedViaIds,
          });
          return;
        }
        setBlockDrag({ start: pt, current: pt, additive: true });
        return;
      }

      // 1. Selected component resize handles
      const hitHandle = findResizeHandleAt(pt);
      if (hitHandle) {
        setDragState({
          kind: 'resize_box',
          compId: hitHandle.comp.id,
          handle: hitHandle.handle,
          startPt: pt,
          origBbox: { ...hitHandle.comp.bbox },
          currentBbox: { ...hitHandle.comp.bbox },
        });
        return;
      }

      // 2. Designator label tag (select & move label)
      const hitLabel = findLabelAt(pt);
      if (hitLabel) {
        onSelectComponent(hitLabel.comp.id);
        onSelectTrace(null);
        const origOffset = hitLabel.comp.labelOffset ?? {
          x: hitLabel.rect.offsetX,
          y: hitLabel.rect.offsetY,
        };
        setDragState({
          kind: 'move_label',
          compId: hitLabel.comp.id,
          startPt: pt,
          origOffset: { ...origOffset },
          currentOffset: { ...origOffset },
        });
        return;
      }

      // 3. Existing Via (select & relocate)
      const hitVia = findViaAt(pt);
      if (hitVia) {
        onSelectVia(hitVia.id);
        if (hitVia.netId) onSelectNet(hitVia.netId);
        setDragState({
          kind: 'move_via',
          viaId: hitVia.id,
          startPt: pt,
          origPos: { x: hitVia.x, y: hitVia.y },
          currentPos: { x: hitVia.x, y: hitVia.y },
        });
        return;
      }

      // 4. Component Pin (select & drag to adjust pin position)
      const hitPin = findPinAt(pt);
      if (hitPin) {
        onSelectComponent(hitPin.comp.id);
        onSelectPin(hitPin.pin.id);
        if (hitPin.pin.netId) onSelectNet(hitPin.pin.netId);
        onSelectTrace(null);
        setDragState({
          kind: 'move_pin',
          compId: hitPin.comp.id,
          pinId: hitPin.pin.id,
          startPt: pt,
          origPos: { x: hitPin.pin.x, y: hitPin.pin.y },
          currentPos: { x: hitPin.pin.x, y: hitPin.pin.y },
        });
        return;
      }

      // 5. Trace Segment
      const hitTrace = findTraceAt(pt);
      if (hitTrace) {
        onSelectTrace(hitTrace.id);
        onSelectVia(null);
        onSelectPin(null);
        onSelectNet(hitTrace.netId);
        return;
      }

      // 6. Component Bounding Box (select & adjust/move box)
      const hitComp = findComponentAt(pt);
      if (hitComp) {
        onSelectComponent(hitComp.id);
        onSelectTrace(null);
        setDragState({
          kind: 'move_box',
          compId: hitComp.id,
          startPt: pt,
          origBbox: { ...hitComp.bbox },
          currentBbox: { ...hitComp.bbox },
        });
        return;
      }

      // 7. Copper Zone / Ground Plane (select without blocking pins/vias/traces above)
      const hitZone = findZoneAt(pt);
      if (hitZone) {
        onSelectZone(hitZone.id);
        if (hitZone.netId) onSelectNet(hitZone.netId);
        return;
      }

      // Dragging empty board space in Select mode draws a Block Marquee Selection rectangle
      setBlockDrag({ start: pt, current: pt, additive: false });
    };

    const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (isPanning && panStartRef.current) {
        const dx = e.clientX - panStartRef.current.clientX;
        const dy = e.clientY - panStartRef.current.clientY;
        setPan({
          x: panStartRef.current.panX + dx,
          y: panStartRef.current.panY + dy,
        });
        return;
      }

      const pt = clientToBoard(e.clientX, e.clientY);
      setCursorBoardPos(pt);

      if (dragState) {
        const dx = pt.x - dragState.startPt.x;
        const dy = pt.y - dragState.startPt.y;

        if (dragState.kind === 'move_box') {
          const w = dragState.origBbox.width;
          const h = dragState.origBbox.height;
          const nextX = Math.max(0, Math.min(boardWidth - w, dragState.origBbox.x + dx));
          const nextY = Math.max(0, Math.min(boardHeight - h, dragState.origBbox.y + dy));
          setDragState({
            ...dragState,
            currentBbox: { x: nextX, y: nextY, width: w, height: h },
          });
          return;
        }

        if (dragState.kind === 'resize_box') {
          const minSize = 12;
          let left = dragState.origBbox.x;
          let top = dragState.origBbox.y;
          let right = dragState.origBbox.x + dragState.origBbox.width;
          let bottom = dragState.origBbox.y + dragState.origBbox.height;

          if (dragState.handle.includes('w')) {
            left = Math.max(0, Math.min(right - minSize, dragState.origBbox.x + dx));
          }
          if (dragState.handle.includes('e')) {
            right = Math.min(boardWidth, Math.max(left + minSize, right + dx));
          }
          if (dragState.handle.includes('n')) {
            top = Math.max(0, Math.min(bottom - minSize, dragState.origBbox.y + dy));
          }
          if (dragState.handle.includes('s')) {
            bottom = Math.min(boardHeight, Math.max(top + minSize, bottom + dy));
          }

          setDragState({
            ...dragState,
            currentBbox: {
              x: left,
              y: top,
              width: right - left,
              height: bottom - top,
            },
          });
          return;
        }

        if (dragState.kind === 'move_label') {
          setDragState({
            ...dragState,
            currentOffset: {
              x: dragState.origOffset.x + dx,
              y: dragState.origOffset.y + dy,
            },
          });
          return;
        }

        if (dragState.kind === 'move_via') {
          setDragState({
            ...dragState,
            currentPos: {
              x: Math.max(0, Math.min(boardWidth, dragState.origPos.x + dx)),
              y: Math.max(0, Math.min(boardHeight, dragState.origPos.y + dy)),
            },
          });
          return;
        }

        if (dragState.kind === 'move_pin') {
          setDragState({
            ...dragState,
            currentPos: {
              x: Math.max(0, Math.min(boardWidth, dragState.origPos.x + dx)),
              y: Math.max(0, Math.min(boardHeight, dragState.origPos.y + dy)),
            },
          });
          return;
        }
      }

      if (boxDrag) {
        setBoxDrag({ ...boxDrag, current: pt });
        return;
      }

      if (blockDrag) {
        setBlockDrag({ ...blockDrag, current: pt });
        return;
      }

      if (toolMode === 'select') {
        const hitHandle = findResizeHandleAt(pt);
        if (hitHandle) {
          setHoverCursor(hitHandle.cursor);
          return;
        }
        if (findLabelAt(pt) || findViaAt(pt) || findPinAt(pt)) {
          setHoverCursor('grab');
          return;
        }
        if (findTraceAt(pt)) {
          setHoverCursor('pointer');
          return;
        }
        if (findComponentAt(pt)) {
          setHoverCursor('move');
          return;
        }
        setHoverCursor(null);
      } else if (toolMode === 'via') {
        setHoverCursor(findViaAt(pt) ? 'grab' : 'crosshair');
      } else {
        setHoverCursor(null);
      }
    };

    const handleMouseUp = () => {
      if (isPanning) {
        setIsPanning(false);
        panStartRef.current = null;
        return;
      }

      if (dragState) {
        const finished = dragState;
        setDragState(null);

        if (finished.kind === 'move_box' || finished.kind === 'resize_box') {
          const moved =
            Math.abs(finished.currentBbox.x - finished.origBbox.x) >= 0.5 ||
            Math.abs(finished.currentBbox.y - finished.origBbox.y) >= 0.5 ||
            Math.abs(finished.currentBbox.width - finished.origBbox.width) >= 0.5 ||
            Math.abs(finished.currentBbox.height - finished.origBbox.height) >= 0.5;
          if (moved) {
            onUpdateComponentBbox(finished.compId, {
              x: Math.round(finished.currentBbox.x * 10) / 10,
              y: Math.round(finished.currentBbox.y * 10) / 10,
              width: Math.round(finished.currentBbox.width * 10) / 10,
              height: Math.round(finished.currentBbox.height * 10) / 10,
            });
          }
        } else if (finished.kind === 'move_label') {
          const moved =
            Math.hypot(
              finished.currentOffset.x - finished.origOffset.x,
              finished.currentOffset.y - finished.origOffset.y
            ) >= 0.5;
          if (moved) {
            onUpdateComponentLabelOffset(finished.compId, {
              x: Math.round(finished.currentOffset.x * 10) / 10,
              y: Math.round(finished.currentOffset.y * 10) / 10,
            });
          }
        } else if (finished.kind === 'move_via') {
          const moved =
            Math.hypot(
              finished.currentPos.x - finished.origPos.x,
              finished.currentPos.y - finished.origPos.y
            ) >= 0.5;
          if (moved) {
            onRelocateVia(
              finished.viaId,
              Math.round(finished.currentPos.x * 10) / 10,
              Math.round(finished.currentPos.y * 10) / 10
            );
          }
        } else if (finished.kind === 'move_pin') {
          const moved =
            Math.hypot(
              finished.currentPos.x - finished.origPos.x,
              finished.currentPos.y - finished.origPos.y
            ) >= 0.5;
          if (moved) {
            onMoveComponentPin(
              finished.compId,
              finished.pinId,
              Math.round(finished.currentPos.x * 10) / 10,
              Math.round(finished.currentPos.y * 10) / 10
            );
          }
        }
        return;
      }

      if (blockDrag) {
        const bx = Math.min(blockDrag.start.x, blockDrag.current.x);
        const by = Math.min(blockDrag.start.y, blockDrag.current.y);
        const bw = Math.abs(blockDrag.current.x - blockDrag.start.x);
        const bh = Math.abs(blockDrag.current.y - blockDrag.start.y);
        const additive = blockDrag.additive;
        setBlockDrag(null);

        if (bw < 5 && bh < 5) {
          if (!additive) {
            onClearBlockSelection();
          }
          return;
        }

        const visibleNetMap = new Map<string, boolean>();
        nets.forEach((n) => visibleNetMap.set(n.id, n.visible));

        const matchedComps: string[] = [];
        if (visibility.showParts) {
          for (const c of components) {
            if (c.visible === false) continue;
            if (viewMode !== 'xray' && c.side !== activeLayer) continue;
            const intersects =
              c.bbox.x <= bx + bw &&
              c.bbox.x + c.bbox.width >= bx &&
              c.bbox.y <= by + bh &&
              c.bbox.y + c.bbox.height >= by;
            if (intersects) matchedComps.push(c.id);
          }
        }

        const matchedVias: string[] = [];
        if (visibility.showVias) {
          for (const v of vias) {
            if (v.visible === false) continue;
            if (v.netId && visibleNetMap.get(v.netId) === false) continue;
            const r = Math.max(4, v.diameter / 2);
            if (
              v.x + r >= bx &&
              v.x - r <= bx + bw &&
              v.y + r >= by &&
              v.y - r <= by + bh
            ) {
              matchedVias.push(v.id);
            }
          }
        }

        const matchedTraces: string[] = [];
        if (visibility.showTraces) {
          for (const tr of traces) {
            if (visibleNetMap.get(tr.netId) === false) continue;
            if (viewMode !== 'xray' && tr.side !== activeLayer) continue;
            let hits = false;
            for (let i = 0; i < tr.points.length - 1; i++) {
              if (segmentIntersectsRect(tr.points[i], tr.points[i + 1], bx, by, bw, bh)) {
                hits = true;
                break;
              }
            }
            if (hits) matchedTraces.push(tr.id);
          }
        }

        onBlockSelect(
          {
            componentIds: matchedComps,
            traceIds: matchedTraces,
            viaIds: matchedVias,
          },
          additive
        );
        return;
      }

      if (boxDrag) {
        const x = Math.min(boxDrag.start.x, boxDrag.current.x);
        const y = Math.min(boxDrag.start.y, boxDrag.current.y);
        const width = Math.abs(boxDrag.current.x - boxDrag.start.x);
        const height = Math.abs(boxDrag.current.y - boxDrag.start.y);
        setBoxDrag(null);

        if (width >= 14 && height >= 14) {
          const src =
            activeLayer === 'bottom' ? bottomAlignedCanvasRef.current : topBaseCanvasRef.current;
          const bbox = { x, y, width, height };
          const cropped = src ? cropRegionToBase64(src, bbox, 18) : '';
          if (cropped) {
            onCreateComponentFromBox(bbox, cropped);
          }
        }
      }
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
      if (toolMode === 'draw_zone' && activeZone && activeZone.points.length >= 3) {
        commitCurrentZone();
        return;
      }
      if (toolMode === 'trace' && activeTrace && activeTrace.points.length >= 2) {
        commitCurrentTrace();
        return;
      }
      if (toolMode === 'select') {
        const pt = clientToBoard(e.clientX, e.clientY);
        const hitLabel = findLabelAt(pt);
        if (hitLabel && hitLabel.comp.labelOffset) {
          onUpdateComponentLabelOffset(hitLabel.comp.id, undefined);
        }
      }
    };

    const tools: Array<{
      id: ToolMode;
      label: string;
      shortcut: string;
      icon: React.ReactNode;
    }> = [
      {
        id: 'select',
        label: 'Select / Adjust Box, Pins, Label & Via',
        shortcut: 'V',
        icon: <MousePointer2 className="w-4 h-4" />,
      },
      {
        id: 'block_select',
        label: 'Block Select Elements (Drag Marquee / Shift-Click)',
        shortcut: 'B',
        icon: <Group className="w-4 h-4" />,
      },
      {
        id: 'component_box',
        label: 'Component Box (AI Identify)',
        shortcut: 'C',
        icon: <SquareDashedMousePointer className="w-4 h-4" />,
      },
      {
        id: 'trace',
        label: 'Trace & Net Router',
        shortcut: 'T',
        icon: <Spline className="w-4 h-4" />,
      },
      {
        id: 'auto_trace',
        label: 'Auto-Trace Assist',
        shortcut: 'A',
        icon: <Wand2 className="w-4 h-4" />,
      },
      {
        id: 'draw_zone',
        label: 'Draw Ground / Copper Pour Zone Polygon',
        shortcut: 'G',
        icon: <Layers className="w-4 h-4" />,
      },
      {
        id: 'detect_zone',
        label: '1-Click Detect Ground Pour Plate',
        shortcut: 'D',
        icon: <PaintBucket className="w-4 h-4" />,
      },
      {
        id: 'via',
        label: 'Place / Relocate Via',
        shortcut: 'P',
        icon: <CircleDot className="w-4 h-4" />,
      },
      {
        id: 'fiducial',
        label: '4-Point Fiducial Picker',
        shortcut: 'F',
        icon: <Crosshair className="w-4 h-4" />,
      },
    ];

    return (
      <div
        ref={containerRef}
        className="relative flex-1 bg-[#EEF2F9] dark:bg-[#070A10] overflow-hidden select-none transition-colors duration-150"
      >
        <canvas
          ref={canvasRef}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onDoubleClick={handleDoubleClick}
          onContextMenu={(e) => e.preventDefault()}
          style={{
            cursor:
              isPanning || spaceDown
                ? undefined
                : dragState?.kind === 'move_via' ||
                    dragState?.kind === 'move_label' ||
                    dragState?.kind === 'move_pin'
                  ? 'grabbing'
                  : dragState?.kind === 'move_box'
                    ? 'move'
                    : dragState?.kind === 'resize_box'
                      ? getResizeHandles(dragState.origBbox).find(
                          (h) => h.handle === dragState.handle
                        )?.cursor
                      : hoverCursor || undefined,
          }}
          className={`w-full h-full block ${
            isPanning || spaceDown
              ? 'cursor-grab active:cursor-grabbing'
              : placingPinForComponentId
                ? 'cursor-crosshair'
                : toolMode === 'select'
                  ? 'cursor-default'
                  : 'cursor-crosshair'
          }`}
        />

        {/* Floating Left Tool Rail */}
        <div className="absolute left-3 top-3 flex flex-col gap-1 p-1 bg-white/95 dark:bg-[#111827]/95 border border-[#DCE3F0] dark:border-[#1F2937] rounded-lg shadow-lg shadow-slate-300/35 dark:shadow-xl backdrop-blur-sm">
          {tools.map((t) => {
            const active = toolMode === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onToolModeChange(t.id)}
                title={`${t.label} (${t.shortcut})`}
                className={`relative w-9 h-9 rounded-md flex items-center justify-center transition-colors ${
                  active
                    ? 'bg-[#E6F0FF] dark:bg-cyan-500/20 text-[#234EA3] dark:text-cyan-300 border border-[#A9C9FF] dark:border-cyan-500/50'
                    : 'text-[#64748B] dark:text-slate-400 hover:text-[#1E293B] dark:hover:text-slate-100 hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] border border-transparent'
                }`}
              >
                {t.icon}
                <span className="absolute bottom-0.5 right-1 text-[8px] font-mono text-[#94A3B8] dark:text-slate-500">
                  {t.shortcut}
                </span>
              </button>
            );
          })}

          <div className="h-px bg-[#E2E7F2] dark:bg-[#1F2937] my-0.5" />

          <button
            type="button"
            onClick={() => {
              const vx =
                activeTrace && activeTrace.points.length > 0
                  ? activeTrace.points[activeTrace.points.length - 1].x
                  : boardWidth / 2;
              const vy =
                activeTrace && activeTrace.points.length > 0
                  ? activeTrace.points[activeTrace.points.length - 1].y
                  : boardHeight / 2;
              let resolvedNetId = activeTrace?.netId ?? selectedNetId;
              if (activeTrace && activeTrace.points.length >= 2) {
                resolvedNetId = onCommitTrace({
                  points: activeTrace.points,
                  side: activeLayer,
                  netId: resolvedNetId,
                  startPinId: activeTrace.startPinId,
                });
              }
              const viaNet = onPlaceViaAndFlip(vx, vy, resolvedNetId);
              if (activeTrace) {
                setActiveTrace({ points: [{ x: vx, y: vy }], netId: viaNet });
              }
            }}
            title="Place Through-Hole Via & Flip Layer (X)"
            className="relative w-9 h-9 rounded-md flex items-center justify-center text-[#B45309] dark:text-amber-400 hover:bg-[#FEF3D6] dark:hover:bg-amber-500/15 border border-transparent hover:border-[#F6D58E] dark:hover:border-amber-500/40 transition-colors"
          >
            <ArrowLeftRight className="w-4 h-4" />
            <span className="absolute bottom-0.5 right-1 text-[8px] font-mono text-[#D97706] dark:text-amber-500">
              X
            </span>
          </button>
        </div>

        {/* Floating Top-Right Zoom Controls */}
        <div className="absolute right-3 top-3 flex items-center gap-1 p-1 bg-white/95 dark:bg-[#111827]/95 border border-[#DCE3F0] dark:border-[#1F2937] rounded-lg shadow-lg shadow-slate-300/35 dark:shadow-xl">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.15, z * 0.85))}
            title="Zoom Out"
            className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] rounded"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="px-2 text-xs font-mono text-[#334155] dark:text-slate-300 min-w-[54px] text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(8, z * 1.15))}
            title="Zoom In"
            className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] rounded"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <div className="w-px h-4 bg-[#DCE3F0] dark:bg-[#1F2937]" />
          <button
            type="button"
            onClick={fitBoardToViewport}
            title="Fit Board to Viewport"
            className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] rounded"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Contextual Action Bars for Active Trace / Auto-Trace / Fiducial */}
        {activeTrace && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#A9C9FF] dark:border-cyan-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs">
            <span className="font-mono text-[#234EA3] dark:text-cyan-300">
              Routing {activeLayer.toUpperCase()} ({activeTrace.points.length} pts)
            </span>
            <span className="text-[#64748B] dark:text-slate-400">
              Press <kbd className="px-1 py-0.5 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">X</kbd> for Via Flip · Double-click or <kbd className="px-1 py-0.5 bg-[#EFF3FA] dark:bg-[#0B0F17] border border-[#CBD5E7] dark:border-[#374151] rounded font-mono text-[10px]">Enter</kbd> to finish
            </span>
            <button
              type="button"
              onClick={() => commitCurrentTrace()}
              className="px-2 py-0.5 rounded bg-[#C8E1FF] hover:bg-[#B4D4FC] text-[#153363] dark:bg-cyan-600 dark:hover:bg-cyan-500 dark:text-slate-950 font-semibold flex items-center gap-1"
            >
              <Check className="w-3 h-3" />
              <span>Commit</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTrace(null)}
              className="p-0.5 text-[#64748B] dark:text-slate-400 hover:text-[#0F172A] dark:hover:text-white"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {autoTracePreview && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#9EE2C9] dark:border-emerald-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs">
            <span className="font-mono text-[#145D47] dark:text-emerald-300">
              Auto-Trace Found ({autoTracePreview.length} nodes)
            </span>
            <button
              type="button"
              onClick={() => {
                onCommitTrace({
                  points: autoTracePreview,
                  side: activeLayer,
                  netId: selectedNetId,
                });
                setAutoTracePreview(null);
              }}
              className="px-2.5 py-0.5 rounded bg-[#D7F5EA] hover:bg-[#C3EEDF] text-[#145D47] border border-[#9EE2C9] dark:border-transparent dark:bg-emerald-500 dark:hover:bg-emerald-400 dark:text-slate-950 font-semibold flex items-center gap-1"
            >
              <Check className="w-3 h-3" />
              <span>Commit Trace</span>
            </button>
            <button
              type="button"
              onClick={() => setAutoTracePreview(null)}
              className="px-2 py-0.5 rounded bg-[#EFF3FA] dark:bg-[#1F2937] text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white"
            >
              Discard
            </button>
          </div>
        )}

        {toolMode === 'fiducial' && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#F6D58E] dark:border-amber-500/50 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-2 text-xs whitespace-nowrap">
            <Crosshair className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400 shrink-0" />
            <span className="font-mono text-[#7A4A0B] dark:text-amber-200">
              Click matching hole F{fiducialStage.index + 1}/4 on{' '}
              {fiducialStage.side.toUpperCase()} (keep same corner order)
            </span>
          </div>
        )}

        {placingPinForComponentId && !activeTrace && !autoTracePreview && toolMode !== 'fiducial' && (() => {
          const targetComp = components.find((c) => c.id === placingPinForComponentId);
          if (!targetComp) return null;
          return (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#F6D58E] dark:border-amber-500/50 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs whitespace-nowrap">
              <Crosshair className="w-3.5 h-3.5 text-[#D97706] dark:text-amber-400 shrink-0" />
              <span className="font-mono text-[#7A4A0B] dark:text-amber-200">
                Click pad on PCB to place Pin for <strong>{targetComp.designator}</strong> (snaps to Via)
              </span>
              <button
                type="button"
                onClick={() => onCancelPlacePinMode?.()}
                className="px-2 py-0.5 rounded bg-[#EFF3FA] dark:bg-[#1F2937] text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white"
              >
                Cancel
              </button>
            </div>
          );
        })()}

        {toolMode === 'via' && !selectedViaId && !activeTrace && !autoTracePreview && !placingPinForComponentId && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#A9C9FF] dark:border-cyan-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-2.5 text-xs whitespace-nowrap">
            <CircleDot className="w-3.5 h-3.5 text-[#2E5AAC] dark:text-cyan-400 shrink-0" />
            <span className="font-mono text-[#234EA3] dark:text-cyan-300">
              Click board to add Via · Drag existing Via to relocate
            </span>
          </div>
        )}

        {(() => {
          const blockTotal =
            selectedComponentIds.length + selectedTraceIds.length + selectedViaIds.length;
          const showBlockHud =
            !activeTrace &&
            !autoTracePreview &&
            toolMode !== 'fiducial' &&
            (blockTotal > 1 || (toolMode === 'block_select' && blockTotal >= 0));
          if (!showBlockHud) return null;
          return (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-indigo-300 dark:border-indigo-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs whitespace-nowrap">
              <Group className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              {blockTotal === 0 ? (
                <span className="font-mono text-indigo-700 dark:text-indigo-300">
                  Drag a marquee rectangle to select multiple Parts, Wires &amp; Vias (Hold Shift to add)
                </span>
              ) : (
                <>
                  <span className="font-mono text-indigo-700 dark:text-indigo-300 font-semibold">
                    Block: {selectedComponentIds.length} parts · {selectedTraceIds.length} wires ·{' '}
                    {selectedViaIds.length} vias
                  </span>
                  <button
                    type="button"
                    onClick={onClearBlockSelection}
                    className="px-2 py-0.5 rounded bg-[#EFF3FA] dark:bg-[#1F2937] text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={onDeleteBlockSelection}
                    className="px-2 py-0.5 rounded bg-[#FFE8EE] hover:bg-[#FFD6E0] text-[#9F1239] border border-[#F8BBD0] dark:bg-rose-500/20 dark:border-rose-500/40 dark:hover:bg-rose-500/30 dark:text-rose-300 font-medium flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Delete</span>
                  </button>
                </>
              )}
            </div>
          );
        })()}

        {selectedViaId && !activeTrace && !autoTracePreview && toolMode !== 'fiducial' && selectedComponentIds.length + selectedTraceIds.length + selectedViaIds.length <= 1 && (() => {
          const selVia = vias.find((v) => v.id === selectedViaId);
          if (!selVia) return null;
          return (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#A9C9FF] dark:border-cyan-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs whitespace-nowrap">
              <CircleDot className="w-3.5 h-3.5 text-[#2E5AAC] dark:text-cyan-400 shrink-0" />
              <span className="font-mono text-[#234EA3] dark:text-cyan-300 font-semibold">
                {selVia.label || 'VIA'} ({Math.round(selVia.x)}, {Math.round(selVia.y)})
              </span>
              <span className="text-[#64748B] dark:text-slate-400">Drag to relocate</span>
              <button
                type="button"
                onClick={() => onDeleteVia(selVia.id)}
                className="px-2 py-0.5 rounded bg-[#FFE8EE] hover:bg-[#FFD6E0] text-[#9F1239] border border-[#F8BBD0] dark:bg-rose-500/20 dark:border-rose-500/40 dark:hover:bg-rose-500/30 dark:text-rose-300 font-medium flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" />
                <span>Remove Via</span>
              </button>
            </div>
          );
        })()}

        {activeZone && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-emerald-400/70 dark:border-emerald-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs whitespace-nowrap">
            <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-mono text-emerald-800 dark:text-emerald-300">
              Drawing {activeLayer.toUpperCase()} Zone ({activeZone.points.length} pts)
            </span>
            <span className="text-[#64748B] dark:text-slate-400">
              {activeZone.points.length >= 3
                ? 'Click start point, Double-click, or Enter to close'
                : 'Click at least 3 corners'}
            </span>
            {activeZone.points.length >= 3 && (
              <button
                type="button"
                onClick={() => commitCurrentZone()}
                className="px-2 py-0.5 rounded bg-[#D7F5EA] hover:bg-[#C3EEDF] text-[#145D47] border border-[#9EE2C9] dark:border-transparent dark:bg-emerald-500 dark:hover:bg-emerald-400 dark:text-slate-950 font-semibold flex items-center gap-1"
              >
                <Check className="w-3 h-3" />
                <span>Finish Zone</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActiveZone(null)}
              className="p-0.5 text-[#64748B] dark:text-slate-400 hover:text-[#0F172A] dark:hover:text-white"
            >
              <XIcon className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {toolMode === 'draw_zone' && !activeZone && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-emerald-400/70 dark:border-emerald-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-2.5 text-xs whitespace-nowrap">
            <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-mono text-emerald-800 dark:text-emerald-300">
              Draw Ground Zone ({activeLayer.toUpperCase()}) · Click polygon corners around copper pour
            </span>
          </div>
        )}

        {toolMode === 'detect_zone' && !activeZone && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-emerald-400/70 dark:border-emerald-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-2.5 text-xs whitespace-nowrap">
            <PaintBucket className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <span className="font-mono text-emerald-800 dark:text-emerald-300">
              1-Click Ground Detector ({activeLayer.toUpperCase()}) · Click bright copper pour plate to extract &amp; collide vias
            </span>
          </div>
        )}

        {selectedTraceId && !selectedViaId && !activeTrace && !autoTracePreview && toolMode !== 'fiducial' && selectedComponentIds.length + selectedTraceIds.length + selectedViaIds.length <= 1 && (() => {
          const selTrace = traces.find((t) => t.id === selectedTraceId);
          if (!selTrace) return null;
          const net = nets.find((n) => n.id === selTrace.netId);
          return (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-[#A9C9FF] dark:border-cyan-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs whitespace-nowrap">
              <Spline className="w-3.5 h-3.5 text-[#2E5AAC] dark:text-cyan-400 shrink-0" />
              <span className="font-mono text-[#234EA3] dark:text-cyan-300 font-semibold flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                  style={{ backgroundColor: net?.color || '#06B6D4' }}
                />
                {net?.name || 'UNASSIGNED'} · {selTrace.side.toUpperCase()}
              </span>
              <span className="text-[#64748B] dark:text-slate-400 font-mono">
                W: {(selTrace.width || 3.5).toFixed(1)}
              </span>
              {onDeleteTrace && (
                <button
                  type="button"
                  onClick={() => onDeleteTrace(selTrace.id)}
                  className="px-2 py-0.5 rounded bg-[#FFE8EE] hover:bg-[#FFD6E0] text-[#9F1239] border border-[#F8BBD0] dark:bg-rose-500/20 dark:border-rose-500/40 dark:hover:bg-rose-500/30 dark:text-rose-300 font-medium flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove Wire</span>
                </button>
              )}
            </div>
          );
        })()}

        {selectedZoneId && !selectedTraceId && !selectedViaId && !selectedComponentId && !activeTrace && !activeZone && !autoTracePreview && toolMode !== 'fiducial' && selectedComponentIds.length + selectedTraceIds.length + selectedViaIds.length === 0 && (() => {
          const selZone = zones.find((z) => z.id === selectedZoneId);
          if (!selZone) return null;
          const net = nets.find((n) => n.id === selZone.netId);
          const collisions = inspectCopperZoneCollisions(selZone, components, vias);
          const connectedCnt = collisions.filter((c) => c.status === 'connected').length;
          return (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 px-3 py-1.5 bg-white/95 dark:bg-[#111827]/95 border border-emerald-400/70 dark:border-emerald-500/40 rounded-lg shadow-lg dark:shadow-xl flex items-center gap-3 text-xs whitespace-nowrap">
              <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span className="font-mono text-emerald-800 dark:text-emerald-300 font-semibold flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                  style={{ backgroundColor: net?.color || '#10B981' }}
                />
                {selZone.label || 'Copper Zone'} ({net?.name || 'GND'}) · {selZone.side.toUpperCase()}
              </span>
              <span className="text-[#64748B] dark:text-slate-400 font-mono">
                {connectedCnt}/{collisions.length} collided
              </span>
              {onDeleteZone && (
                <button
                  type="button"
                  onClick={() => onDeleteZone(selZone.id)}
                  className="px-2 py-0.5 rounded bg-[#FFE8EE] hover:bg-[#FFD6E0] text-[#9F1239] border border-[#F8BBD0] dark:bg-rose-500/20 dark:border-rose-500/40 dark:hover:bg-rose-500/30 dark:text-rose-300 font-medium flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Remove Zone</span>
                </button>
              )}
            </div>
          );
        })()}

        {/* Bottom-Left Coordinate HUD */}
        <div className="absolute left-3 bottom-3 px-3 py-1 bg-white/90 dark:bg-[#111827]/90 border border-[#DCE3F0] dark:border-[#1F2937] rounded-md text-[11px] font-mono text-[#475569] dark:text-slate-300 flex items-center gap-2.5 pointer-events-none shadow-sm dark:shadow-none">
          <span>X: {cursorBoardPos.x.toFixed(1)} px</span>
          <span className="text-[#CBD5E7] dark:text-slate-600">·</span>
          <span>Y: {cursorBoardPos.y.toFixed(1)} px</span>
          <span className="text-[#CBD5E7] dark:text-slate-600">·</span>
          <span className="text-[#2E5AAC] dark:text-cyan-400">{activeLayer.toUpperCase()} LAYER</span>
          <span className="text-[#CBD5E7] dark:text-slate-600">·</span>
          <span className="text-[#64748B] dark:text-slate-400">Space+Drag Pan</span>
        </div>
      </div>
    );
  }
);
PcbCanvasViewport.displayName = 'PcbCanvasViewport';
