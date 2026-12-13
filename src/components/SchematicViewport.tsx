import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  GitBranch,
  Layers,
  Maximize2,
  Palette,
  Tag,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { DetectedComponent, NetOverlay, TraceSegment, ViaPoint } from '../types/pcb';
import {
  ComputedSchematic,
  GRID_PX,
  SchematicNetFlag,
  SchematicPlacedSymbol,
  SchematicPowerNode,
  SchematicWiringMode,
  computeSchematicLayoutAsync,
  getTscircuitSymbolSvgData,
} from '../utils/schematicLayoutEngine';

interface SchematicViewportProps {
  projectName: string;
  components: DetectedComponent[];
  nets: NetOverlay[];
  traces?: TraceSegment[];
  vias?: ViaPoint[];
  selectedComponentId: string | null;
  selectedNetId: string | null;
  hoveredNetId: string | null;
  onSelectComponent: (id: string | null) => void;
  onSelectNet: (id: string | null) => void;
  onHoverNet: (id: string | null) => void;
  onExportKiCad?: (mode?: SchematicWiringMode) => void;
  theme: 'light' | 'dark';
}

interface SheetPalette {
  canvasBg: string;
  gridDot: string;
  sheetFill: string;
  sheetBorder: string;
  sheetInnerBorder: string;
  sheetZoneInk: string;
  titleBg: string;
  titleBorder: string;
  titleInk: string;
  titleMuted: string;
  titleAccent: string;
  symStroke: string;
  symBodyFill: string;
  symSelStroke: string;
  symSelFill: string;
  refInk: string;
  valInk: string;
  pinNameInk: string;
  pinNumInk: string;
  wireDefault: string;
  junctionDefault: string;
  powerStroke: string;
  flagFill: string;
  flagStroke: string;
  flagInk: string;
  ncStroke: string;
}

function getPalette(isLight: boolean): SheetPalette {
  if (isLight) {
    // Classic KiCad Eeschema Ivory / Crimson / Forest Green aesthetic
    return {
      canvasBg: '#E6EAF2',
      gridDot: '#CBD5E1',
      sheetFill: '#FCFCF7',
      sheetBorder: '#840000',
      sheetInnerBorder: '#9A2B2B',
      sheetZoneInk: '#840000',
      titleBg: '#FCFCF7',
      titleBorder: '#840000',
      titleInk: '#1E293B',
      titleMuted: '#64748B',
      titleAccent: '#840000',
      symStroke: '#840000',
      symBodyFill: '#FFFFC2',
      symSelStroke: '#2563EB',
      symSelFill: 'rgba(37, 99, 235, 0.10)',
      refInk: '#006464',
      valInk: '#0F5132',
      pinNameInk: '#006464',
      pinNumInk: '#840000',
      wireDefault: '#008400',
      junctionDefault: '#008400',
      powerStroke: '#006464',
      flagFill: '#FCFCF7',
      flagStroke: '#840000',
      flagInk: '#1E293B',
      ncStroke: '#006464',
    };
  }
  return {
    canvasBg: '#070A10',
    gridDot: '#1E293B',
    sheetFill: '#0C121D',
    sheetBorder: '#334155',
    sheetInnerBorder: '#1E293B',
    sheetZoneInk: '#64748B',
    titleBg: '#0F172A',
    titleBorder: '#334155',
    titleInk: '#F1F5F9',
    titleMuted: '#94A3B8',
    titleAccent: '#38BDF8',
    symStroke: '#F87171',
    symBodyFill: '#172033',
    symSelStroke: '#22D3EE',
    symSelFill: 'rgba(34, 211, 238, 0.10)',
    refInk: '#38BDF8',
    valInk: '#34D399',
    pinNameInk: '#93C5FD',
    pinNumInk: '#FCA5A5',
    wireDefault: '#4ADE80',
    junctionDefault: '#4ADE80',
    powerStroke: '#38BDF8',
    flagFill: '#111827',
    flagStroke: '#F59E0B',
    flagInk: '#FDE68A',
    ncStroke: '#64748B',
  };
}

/**
 * Converts `schematic-symbols` vector primitives (Y-up unit coordinates) into
 * crisp SVG elements aligned directly with the symbol's exact grid-snapped pin tips.
 */
function renderTscircuitPrimitives(
  sym: SchematicPlacedSymbol,
  strokeColor: string,
  fillBody: string
): React.ReactNode | null {
  const data = getTscircuitSymbolSvgData(sym.tscircuitSymbolKey);
  if (!data || !data.primitives || data.primitives.length === 0) return null;

  const isThreePinTransistor =
    sym.kind === 'transistor_npn' || sym.kind === 'transistor_pnp' || sym.kind === 'mosfet_n';

  let tx: (x: number) => number;
  let ty: (y: number) => number;
  const leadSegments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

  if (isThreePinTransistor) {
    // Base/Gate enters from left (-3G, 0); Collector/Drain exits top (+1G, -3G); Emitter/Source exits bottom (+1G, +3G)
    const ports = data.ports || [];
    const leftPort = ports.reduce(
      (best, p) => (p.x < best.x ? p : best),
      ports[0] || { x: -0.4, y: 0, labels: [] }
    );
    const topPort = ports.reduce(
      (best, p) => (p.y > best.y ? p : best),
      ports[0] || { x: 0.29, y: 0.55, labels: [] }
    );
    const botPort = ports.reduce(
      (best, p) => (p.y < best.y ? p : best),
      ports[0] || { x: 0.29, y: -0.55, labels: [] }
    );

    const refX = (topPort.x + botPort.x) / 2;
    const refY = leftPort.y;
    const scale = 82;

    tx = (x: number) => (x - refX) * scale + 1 * GRID_PX;
    ty = (y: number) => -(y - refY) * scale;

    const lpX = tx(leftPort.x);
    const tpX = tx(topPort.x);
    const tpY = ty(topPort.y);
    const bpX = tx(botPort.x);
    const bpY = ty(botPort.y);

    // Base/Gate straight lead to (-3G, 0)
    leadSegments.push({ x1: -3 * GRID_PX, y1: 0, x2: lpX, y2: 0 });
    // Collector/Drain orthogonal lead to (+1G, -3G)
    if (Math.abs(tpX - GRID_PX) > 0.5) {
      leadSegments.push({ x1: tpX, y1: tpY, x2: GRID_PX, y2: tpY });
    }
    leadSegments.push({ x1: GRID_PX, y1: tpY, x2: GRID_PX, y2: -3 * GRID_PX });
    // Emitter/Source orthogonal lead to (+1G, +3G)
    if (Math.abs(bpX - GRID_PX) > 0.5) {
      leadSegments.push({ x1: bpX, y1: bpY, x2: GRID_PX, y2: bpY });
    }
    leadSegments.push({ x1: GRID_PX, y1: bpY, x2: GRID_PX, y2: 3 * GRID_PX });
  } else {
    // 2-pin horizontal passive/diode/crystal/switch/fuse: pins fixed at (-3G, 0) and (+3G, 0)
    const ports = data.ports || [];
    const sortedPorts = [...ports].sort((a, b) => a.x - b.x);
    const leftPort = sortedPorts[0] || { x: -0.45, y: 0, labels: [] };
    const rightPort = sortedPorts[sortedPorts.length - 1] || { x: 0.45, y: 0, labels: [] };

    const portSpanX = Math.max(0.2, Math.abs(rightPort.x - leftPort.x));
    const midX = (leftPort.x + rightPort.x) / 2;
    const midY = (leftPort.y + rightPort.y) / 2;
    const symHeight = Math.max(0.25, data.size?.height || 0.6);

    const scale = Math.min(
      (4.2 * GRID_PX) / portSpanX,
      (2.5 * GRID_PX) / symHeight
    );

    tx = (x: number) => (x - midX) * scale;
    ty = (y: number) => -(y - midY) * scale;

    const lpX = tx(leftPort.x);
    const rpX = tx(rightPort.x);
    leadSegments.push({ x1: -3 * GRID_PX, y1: 0, x2: lpX, y2: 0 });
    leadSegments.push({ x1: rpX, y1: 0, x2: 3 * GRID_PX, y2: 0 });
  }

  // Scale factor used ONLY for circle radii
  const radiusScale = Math.abs(tx(1) - tx(0));

  return (
    <g>
      {leadSegments.map((seg, i) => (
        <line
          key={`lead_${i}`}
          x1={seg.x1}
          y1={seg.y1}
          x2={seg.x2}
          y2={seg.y2}
          stroke={strokeColor}
          strokeWidth={2}
          strokeLinecap="round"
        />
      ))}

      {data.primitives.map((prim, idx) => {
        if (prim.type === 'text') return null;
        if (prim.type === 'path' && prim.points && prim.points.length >= 2) {
          const d = prim.points
            .map((pt, pIdx) => `${pIdx === 0 ? 'M' : 'L'} ${tx(pt.x).toFixed(2)} ${ty(pt.y).toFixed(2)}`)
            .join(' ');
          return (
            <path
              key={`p_${idx}`}
              d={prim.closed ? `${d} Z` : d}
              fill={prim.fill ? strokeColor : 'none'}
              stroke={strokeColor}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        }
        if (prim.type === 'circle') {
          return (
            <circle
              key={`c_${idx}`}
              cx={tx(prim.x)}
              cy={ty(prim.y)}
              r={Math.max(1.8, prim.radius * radiusScale)}
              fill={prim.fill ? strokeColor : 'none'}
              stroke={strokeColor}
              strokeWidth={1.8}
            />
          );
        }
        if (prim.type === 'box') {
          const x1 = tx(prim.x - prim.width / 2);
          const y1 = ty(prim.y + prim.height / 2);
          const w = Math.abs(prim.width * radiusScale);
          const h = Math.abs(prim.height * radiusScale);
          return (
            <rect
              key={`b_${idx}`}
              x={x1}
              y={y1}
              width={w}
              height={h}
              fill={fillBody}
              stroke={strokeColor}
              strokeWidth={1.8}
            />
          );
        }
        return null;
      })}
    </g>
  );
}

export const SchematicViewport: React.FC<SchematicViewportProps> = ({
  projectName,
  components,
  nets,
  traces = [],
  vias = [],
  selectedComponentId,
  selectedNetId,
  hoveredNetId,
  onSelectComponent,
  onSelectNet,
  onHoverNet,
  onExportKiCad,
  theme,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasAutoFittedRef = useRef(false);
  const didDragRef = useRef(false);

  const [wiringMode, setWiringMode] = useState<SchematicWiringMode>('auto');
  const [colorMode, setColorMode] = useState<'kicad' | 'net'>('kicad');
  const [layout, setLayout] = useState<ComputedSchematic | null>(null);
  const [isComputing, setIsComputing] = useState(false);

  const [zoom, setZoom] = useState(0.75);
  const [pan, setPan] = useState({ x: 32, y: 24 });
  const [dragging, setDragging] = useState<{
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null>(null);

  const isLight = theme === 'light';
  const palette = useMemo(() => getPalette(isLight), [isLight]);

  useEffect(() => {
    let cancelled = false;
    setIsComputing(true);

    computeSchematicLayoutAsync(
      {
        projectName: projectName || 'TraceLens PCB',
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
          xrayOpacity: 0.85,
          homographyMatrix: null,
          homographyRmsError: null,
        },
        fiducials: [],
        components,
        nets,
        traces,
        vias,
      },
      wiringMode
    )
      .then((res) => {
        if (cancelled) return;
        setLayout(res);
        setIsComputing(false);
      })
      .catch(() => {
        if (!cancelled) setIsComputing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectName, components, nets, traces, vias, wiringMode]);

  const handleFitToSheet = useCallback(() => {
    if (!layout || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    const sheetWPx = layout.sheetWG * GRID_PX;
    const sheetHPx = layout.sheetHG * GRID_PX;
    const pad = 28;
    const fitZoom = Math.max(
      0.2,
      Math.min(1.8, Math.min((rect.width - pad * 2) / sheetWPx, (rect.height - pad * 2) / sheetHPx))
    );
    setZoom(fitZoom);
    setPan({
      x: (rect.width - sheetWPx * fitZoom) / 2,
      y: (rect.height - sheetHPx * fitZoom) / 2,
    });
  }, [layout]);

  useEffect(() => {
    hasAutoFittedRef.current = false;
  }, [projectName, wiringMode]);

  useEffect(() => {
    if (layout && layout.symbols.length > 0 && !hasAutoFittedRef.current) {
      hasAutoFittedRef.current = true;
      requestAnimationFrame(() => handleFitToSheet());
    }
  }, [layout, handleFitToSheet]);

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const svgRect = e.currentTarget.getBoundingClientRect();
    const mouseX = e.clientX - svgRect.left;
    const mouseY = e.clientY - svgRect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    const nextZoom = Math.max(0.18, Math.min(4.0, zoom * factor));
    const ratio = nextZoom / zoom;
    setZoom(nextZoom);
    setPan({
      x: mouseX - (mouseX - pan.x) * ratio,
      y: mouseY - (mouseY - pan.y) * ratio,
    });
  };

  const getWireStroke = (netId: string, netColor: string) =>
    colorMode === 'net' ? netColor : palette.wireDefault;

  const isNetHighlighted = (netId: string | null | undefined) =>
    Boolean(netId && (selectedNetId === netId || hoveredNetId === netId));

  const renderSymbol = (sym: SchematicPlacedSymbol) => {
    const isSel = selectedComponentId === sym.comp.id;
    const stroke = isSel ? palette.symSelStroke : palette.symStroke;
    const cxPx = sym.cxG * GRID_PX;
    const cyPx = sym.cyG * GRID_PX;

    // 1. Standard 2-pin passive / diode / switch / crystal / fuse or 3-pin transistor
    if (sym.tscircuitSymbolKey) {
      const is3Pin =
        sym.kind === 'transistor_npn' ||
        sym.kind === 'transistor_pnp' ||
        sym.kind === 'mosfet_n';

      const selW = (is3Pin ? 6 : 6.4) * GRID_PX;
      const selH = (is3Pin ? 6.4 : 4.0) * GRID_PX;
      const selX = is3Pin ? -3.4 * GRID_PX : -3.2 * GRID_PX;
      const selY = is3Pin ? -3.2 * GRID_PX : -2.0 * GRID_PX;

      return (
        <g
          key={sym.comp.id}
          transform={`translate(${cxPx}, ${cyPx})`}
          onClick={(e) => {
            e.stopPropagation();
            if (!didDragRef.current) onSelectComponent(sym.comp.id);
          }}
          className="cursor-pointer"
        >
          {isSel && (
            <rect
              x={selX}
              y={selY}
              width={selW}
              height={selH}
              rx={5}
              fill={palette.symSelFill}
              stroke={palette.symSelStroke}
              strokeWidth={1.5}
              strokeDasharray="5 3"
            />
          )}

          {/* Vector CAD symbol from schematic-symbols */}
          {renderTscircuitPrimitives(sym, stroke, palette.symBodyFill)}

          {/* Designator & Value labels positioned clear of horizontal/vertical wires */}
          {is3Pin ? (
            <>
              <text
                x={-1.8 * GRID_PX}
                y={-1.4 * GRID_PX}
                textAnchor="middle"
                fill={palette.refInk}
                fontSize={12}
                fontFamily="JetBrains Mono, monospace"
                fontWeight={700}
              >
                {sym.kicadRef}
              </text>
              <text
                x={-1.8 * GRID_PX}
                y={1.9 * GRID_PX}
                textAnchor="middle"
                fill={palette.valInk}
                fontSize={10.5}
                fontFamily="JetBrains Mono, monospace"
              >
                {sym.comp.partNumber || sym.kicadRef}
              </text>
            </>
          ) : (
            <>
              <text
                x={0}
                y={-1.45 * GRID_PX}
                textAnchor="middle"
                fill={palette.refInk}
                fontSize={12}
                fontFamily="JetBrains Mono, monospace"
                fontWeight={700}
              >
                {sym.kicadRef}
              </text>
              <text
                x={0}
                y={2.05 * GRID_PX}
                textAnchor="middle"
                fill={palette.valInk}
                fontSize={10.5}
                fontFamily="JetBrains Mono, monospace"
              >
                {sym.comp.partNumber || sym.kicadRef}
              </text>
            </>
          )}

          {/* Subtle pin-tip indicators for interactive hovering */}
          {sym.pins.map((p, pIdx) => {
            const hi = isNetHighlighted(p.net?.id);
            return (
              <g
                key={p.pin.id || pIdx}
                onMouseEnter={() => p.net && onHoverNet(p.net.id)}
                onMouseLeave={() => onHoverNet(null)}
                onClick={(e) => {
                  if (!p.net) return;
                  e.stopPropagation();
                  if (!didDragRef.current) onSelectNet(p.net.id);
                }}
              >
                <circle
                  cx={p.localTipXG * GRID_PX}
                  cy={p.localTipYG * GRID_PX}
                  r={hi ? 4.2 : 2.3}
                  fill={
                    p.net
                      ? colorMode === 'net'
                        ? p.net.color
                        : palette.wireDefault
                      : 'none'
                  }
                  stroke={p.net ? 'none' : stroke}
                  strokeWidth={1.1}
                />
              </g>
            );
          })}
        </g>
      );
    }

    // 2. Connector Header or Dual-Column IC Box (matching KiCad lib_symbols geometry 1:1)
    const bodyX = -sym.bodyHalfWG * GRID_PX;
    const bodyY = sym.bodyTopG * GRID_PX;
    const bodyW = sym.bodyHalfWG * 2 * GRID_PX;
    const bodyH = (sym.bodyBotG - sym.bodyTopG) * GRID_PX;
    const isConnector = sym.kind === 'connector';

    return (
      <g
        key={sym.comp.id}
        transform={`translate(${cxPx}, ${cyPx})`}
        onClick={(e) => {
          e.stopPropagation();
          if (!didDragRef.current) onSelectComponent(sym.comp.id);
        }}
        className="cursor-pointer"
      >
        {isSel && (
          <rect
            x={bodyX - 8}
            y={bodyY - 8}
            width={bodyW + 16}
            height={bodyH + 16}
            rx={4}
            fill={palette.symSelFill}
            stroke={palette.symSelStroke}
            strokeWidth={1.5}
            strokeDasharray="5 3"
          />
        )}

        {/* KiCad Symbol Body */}
        <rect
          x={bodyX}
          y={bodyY}
          width={bodyW}
          height={bodyH}
          fill={palette.symBodyFill}
          stroke={stroke}
          strokeWidth={2}
        />

        {/* Reference above box & Part Number/Value below box */}
        <text
          x={bodyX}
          y={bodyY - 9}
          fill={palette.refInk}
          fontSize={13}
          fontFamily="JetBrains Mono, monospace"
          fontWeight={700}
        >
          {sym.kicadRef}
        </text>
        <text
          x={bodyX}
          y={bodyY + bodyH + 17}
          fill={palette.valInk}
          fontSize={11}
          fontFamily="JetBrains Mono, monospace"
          fontWeight={500}
        >
          {sym.comp.partNumber || sym.comp.package || sym.kicadRef}
        </text>

        {/* Pins */}
        {sym.pins.map((p, idx) => {
          const bx = p.localBodyXG * GRID_PX;
          const by = p.localBodyYG * GRID_PX;
          const tx = p.localTipXG * GRID_PX;
          const ty = p.localTipYG * GRID_PX;
          const isLeft = p.side === 'WEST';
          const hi = isNetHighlighted(p.net?.id);
          const pinStroke = p.net
            ? hi
              ? palette.symSelStroke
              : stroke
            : stroke;

          return (
            <g
              key={p.pin.id || idx}
              onMouseEnter={() => p.net && onHoverNet(p.net.id)}
              onMouseLeave={() => onHoverNet(null)}
              onClick={(e) => {
                if (!p.net) return;
                e.stopPropagation();
                if (!didDragRef.current) onSelectNet(p.net.id);
              }}
            >
              {/* Pin Stub */}
              <line
                x1={bx}
                y1={by}
                x2={tx}
                y2={ty}
                stroke={pinStroke}
                strokeWidth={hi ? 2.8 : 2}
              />

              {/* Connector rectangular pin socket inside right edge */}
              {isConnector && (
                <rect
                  x={bx - 14}
                  y={by - 5}
                  width={14}
                  height={10}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={1.3}
                />
              )}

              {/* Pin number above external stub */}
              <text
                x={isLeft ? (bx + tx) / 2 : (bx + tx) / 2}
                y={by - 5}
                textAnchor="middle"
                fill={palette.pinNumInk}
                fontSize={9.5}
                fontFamily="JetBrains Mono, monospace"
                fontWeight={600}
              >
                {p.pin.pinNumber}
              </text>

              {/* Pin name inside box */}
              <text
                x={isLeft ? bx + 8 : isConnector ? bx - 19 : bx - 8}
                y={by + 3.5}
                textAnchor={isLeft ? 'start' : 'end'}
                fill={palette.pinNameInk}
                fontSize={10.5}
                fontFamily="JetBrains Mono, monospace"
                fontWeight={500}
              >
                {(p.pin.pinName || p.pin.pinNumber).slice(0, 14)}
              </text>
            </g>
          );
        })}
      </g>
    );
  };

  const renderPowerNode = (pn: SchematicPowerNode) => {
    const sx = pn.symXG * GRID_PX;
    const sy = pn.symYG * GRID_PX;
    const hi = isNetHighlighted(pn.netId);
    const stroke = hi ? palette.symSelStroke : colorMode === 'net' ? pn.color : palette.powerStroke;

    return (
      <g
        key={pn.id}
        transform={`translate(${sx}, ${sy})`}
        onMouseEnter={() => onHoverNet(pn.netId)}
        onMouseLeave={() => onHoverNet(null)}
        onClick={(e) => {
          e.stopPropagation();
          if (!didDragRef.current) onSelectNet(pn.netId);
        }}
        className="cursor-pointer"
      >
        {/* Hit area */}
        <circle cx={0} cy={pn.isGround ? 14 : -14} r={18} fill="transparent" />

        {pn.isGround ? (
          <>
            <line x1={0} y1={0} x2={0} y2={11} stroke={stroke} strokeWidth={hi ? 2.6 : 1.9} />
            <line x1={-12} y1={11} x2={12} y2={11} stroke={stroke} strokeWidth={hi ? 2.6 : 1.9} />
            <line x1={-7.5} y1={16.5} x2={7.5} y2={16.5} stroke={stroke} strokeWidth={hi ? 2.4 : 1.8} />
            <line x1={-3} y1={22} x2={3} y2={22} stroke={stroke} strokeWidth={hi ? 2.2 : 1.7} />
            <text
              x={0}
              y={35}
              textAnchor="middle"
              fill={stroke}
              fontSize={10.5}
              fontFamily="JetBrains Mono, monospace"
              fontWeight={700}
            >
              {pn.name}
            </text>
          </>
        ) : (
          <>
            <line x1={0} y1={0} x2={0} y2={-11} stroke={stroke} strokeWidth={hi ? 2.6 : 1.9} />
            <polyline
              points="-7,-11 0,-21 7,-11"
              fill="none"
              stroke={stroke}
              strokeWidth={hi ? 2.6 : 1.9}
              strokeLinejoin="round"
            />
            <text
              x={0}
              y={-26}
              textAnchor="middle"
              fill={stroke}
              fontSize={10.5}
              fontFamily="JetBrains Mono, monospace"
              fontWeight={700}
            >
              {pn.name}
            </text>
          </>
        )}
      </g>
    );
  };

  const renderNetFlag = (flag: SchematicNetFlag) => {
    const x = flag.xG * GRID_PX;
    const y = flag.yG * GRID_PX;
    const hi = isNetHighlighted(flag.netId);
    const labelText = flag.name;
    const boxW = Math.max(46, labelText.length * 7.2 + 18);
    const hHalf = 9.5;
    const tipOffset = 7;

    const borderColor = hi
      ? palette.symSelStroke
      : colorMode === 'net'
        ? flag.color
        : palette.flagStroke;
    const inkColor =
      colorMode === 'net' ? (isLight ? '#0F172A' : flag.color) : palette.flagInk;

    let points = '';
    let textX = 0;
    let textY = 3.5;

    if (flag.direction === 'RIGHT') {
      points = `0,0 ${tipOffset},${-hHalf} ${tipOffset + boxW},${-hHalf} ${tipOffset + boxW},${hHalf} ${tipOffset},${hHalf}`;
      textX = tipOffset + boxW / 2;
    } else if (flag.direction === 'LEFT') {
      points = `0,0 ${-tipOffset},${-hHalf} ${-(tipOffset + boxW)},${-hHalf} ${-(tipOffset + boxW)},${hHalf} ${-tipOffset},${hHalf}`;
      textX = -(tipOffset + boxW / 2);
    } else if (flag.direction === 'UP') {
      const halfW = boxW / 2;
      points = `0,0 ${-halfW},${-tipOffset} ${-halfW},${-(tipOffset + 18)} ${halfW},${-(tipOffset + 18)} ${halfW},${-tipOffset}`;
      textX = 0;
      textY = -(tipOffset + 5);
    } else {
      const halfW = boxW / 2;
      points = `0,0 ${-halfW},${tipOffset} ${-halfW},${tipOffset + 18} ${halfW},${tipOffset + 18} ${halfW},${tipOffset}`;
      textX = 0;
      textY = tipOffset + 12.5;
    }

    return (
      <g
        key={flag.id}
        transform={`translate(${x}, ${y})`}
        onMouseEnter={() => onHoverNet(flag.netId)}
        onMouseLeave={() => onHoverNet(null)}
        onClick={(e) => {
          e.stopPropagation();
          if (!didDragRef.current) onSelectNet(flag.netId);
        }}
        className="cursor-pointer"
      >
        <polygon
          points={points}
          fill={palette.flagFill}
          stroke={borderColor}
          strokeWidth={hi ? 2.2 : 1.35}
          strokeLinejoin="round"
        />
        <text
          x={textX}
          y={textY}
          textAnchor="middle"
          fill={inkColor}
          fontSize={10}
          fontFamily="JetBrains Mono, monospace"
          fontWeight={600}
        >
          {labelText}
        </text>
      </g>
    );
  };

  const sheetWPx = (layout?.sheetWG ?? 117) * GRID_PX;
  const sheetHPx = (layout?.sheetHG ?? 82) * GRID_PX;

  return (
    <div
      ref={containerRef}
      style={{ backgroundColor: palette.canvasBg }}
      className="relative flex-1 overflow-hidden select-none transition-colors duration-150"
    >
      <svg
        className="w-full h-full cursor-grab active:cursor-grabbing"
        onWheel={handleWheel}
        onMouseDown={(e) => {
          if (e.button === 0 || e.button === 1) {
            didDragRef.current = false;
            setDragging({
              startX: e.clientX,
              startY: e.clientY,
              panX: pan.x,
              panY: pan.y,
            });
          }
        }}
        onMouseMove={(e) => {
          if (!dragging) return;
          const dx = e.clientX - dragging.startX;
          const dy = e.clientY - dragging.startY;
          if (Math.hypot(dx, dy) > 4) didDragRef.current = true;
          setPan({
            x: dragging.panX + dx,
            y: dragging.panY + dy,
          });
        }}
        onMouseUp={() => setDragging(null)}
        onMouseLeave={() => setDragging(null)}
        onClick={() => {
          if (!didDragRef.current) {
            onSelectComponent(null);
            onSelectNet(null);
          }
        }}
      >
        <defs>
          <pattern
            id="sch-cad-grid"
            width={GRID_PX * zoom}
            height={GRID_PX * zoom}
            patternUnits="userSpaceOnUse"
            x={pan.x % (GRID_PX * zoom)}
            y={pan.y % (GRID_PX * zoom)}
          >
            <circle cx={1} cy={1} r={0.9} fill={palette.gridDot} />
          </pattern>
        </defs>

        <rect width="100%" height="100%" fill="url(#sch-cad-grid)" />

        {layout && (
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* Standard KiCad Drawing Sheet Background + Double Engineering Border */}
            <rect
              x={0}
              y={0}
              width={sheetWPx}
              height={sheetHPx}
              fill={palette.sheetFill}
              stroke={palette.sheetBorder}
              strokeWidth={2}
            />
            <rect
              x={16}
              y={16}
              width={sheetWPx - 32}
              height={sheetHPx - 32}
              fill="none"
              stroke={palette.sheetInnerBorder}
              strokeWidth={1.2}
            />

            {/* Sheet Margin Zone Indexes (1..6 horizontal, A..D vertical) */}
            {[1, 2, 3, 4, 5, 6].map((col, idx) => {
              const xMid = ((idx + 0.5) * sheetWPx) / 6;
              return (
                <g key={`zcol_${col}`}>
                  <text
                    x={xMid}
                    y={12}
                    textAnchor="middle"
                    fill={palette.sheetZoneInk}
                    fontSize={9}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {col}
                  </text>
                  <text
                    x={xMid}
                    y={sheetHPx - 5}
                    textAnchor="middle"
                    fill={palette.sheetZoneInk}
                    fontSize={9}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {col}
                  </text>
                </g>
              );
            })}
            {['A', 'B', 'C', 'D'].map((row, idx) => {
              const yMid = ((idx + 0.5) * sheetHPx) / 4;
              return (
                <g key={`zrow_${row}`}>
                  <text
                    x={8}
                    y={yMid}
                    textAnchor="middle"
                    fill={palette.sheetZoneInk}
                    fontSize={9}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {row}
                  </text>
                  <text
                    x={sheetWPx - 8}
                    y={yMid}
                    textAnchor="middle"
                    fill={palette.sheetZoneInk}
                    fontSize={9}
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {row}
                  </text>
                </g>
              );
            })}

            {/* KiCad Title Block (bottom-right) */}
            <g transform={`translate(${sheetWPx - 456}, ${sheetHPx - 116})`}>
              <rect
                width={440}
                height={100}
                fill={palette.titleBg}
                stroke={palette.titleBorder}
                strokeWidth={1.5}
              />
              <line x1={0} y1={34} x2={440} y2={34} stroke={palette.titleBorder} strokeWidth={1} />
              <line x1={0} y1={66} x2={440} y2={66} stroke={palette.titleBorder} strokeWidth={1} />
              <line x1={290} y1={34} x2={290} y2={100} stroke={palette.titleBorder} strokeWidth={1} />
              <text
                x={12}
                y={22}
                fill={palette.titleInk}
                fontSize={13}
                fontFamily="JetBrains Mono, monospace"
                fontWeight={700}
              >
                Title: {(projectName || 'TraceLens PCB').slice(0, 38)}
              </text>
              <text
                x={12}
                y={54}
                fill={palette.titleMuted}
                fontSize={10.5}
                fontFamily="JetBrains Mono, monospace"
              >
                File: {layout.projectName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.kicad_sch
              </text>
              <text
                x={12}
                y={86}
                fill={palette.titleAccent}
                fontSize={10}
                fontFamily="JetBrains Mono, monospace"
                fontWeight={600}
              >
                {layout.metrics.symbolCount} SYM · {layout.metrics.wireSegmentCount} WIRES ·{' '}
                {layout.metrics.junctionCount} JUNC · {layout.metrics.powerPinCount} PWR
              </text>
              <text
                x={302}
                y={54}
                fill={palette.titleInk}
                fontSize={10.5}
                fontFamily="JetBrains Mono, monospace"
              >
                Size: {layout.paperName} · Rev 1.0
              </text>
              <text
                x={302}
                y={86}
                fill={palette.titleMuted}
                fontSize={9.5}
                fontFamily="JetBrains Mono, monospace"
              >
                Sheet: 1 / 1 (ELK + kicadts)
              </text>
            </g>

            {/* Orthogonal Routed Wires */}
            {layout.wires.map((w) => {
              const x1 = w.x1G * GRID_PX;
              const y1 = w.y1G * GRID_PX;
              const x2 = w.x2G * GRID_PX;
              const y2 = w.y2G * GRID_PX;
              const hi = isNetHighlighted(w.netId);
              const stroke = hi ? palette.symSelStroke : getWireStroke(w.netId, w.color);

              return (
                <g
                  key={w.id}
                  onMouseEnter={() => onHoverNet(w.netId)}
                  onMouseLeave={() => onHoverNet(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!didDragRef.current) onSelectNet(w.netId);
                  }}
                  className="cursor-pointer"
                >
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="transparent"
                    strokeWidth={11}
                    strokeLinecap="round"
                  />
                  {hi && (
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke={palette.symSelStroke}
                      strokeOpacity={0.28}
                      strokeWidth={7}
                      strokeLinecap="round"
                    />
                  )}
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={stroke}
                    strokeWidth={hi ? 3.0 : 2.0}
                    strokeLinecap="round"
                  />
                </g>
              );
            })}

            {/* T-Junction & Branch Dots */}
            {layout.junctions.map((j) => {
              const hi = isNetHighlighted(j.netId);
              const fill = hi
                ? palette.symSelStroke
                : colorMode === 'net'
                  ? j.color
                  : palette.junctionDefault;
              return (
                <circle
                  key={j.id}
                  cx={j.xG * GRID_PX}
                  cy={j.yG * GRID_PX}
                  r={hi ? 5.2 : 4.2}
                  fill={fill}
                />
              );
            })}

            {/* No-Connect (X) Markers */}
            {layout.noConnects.map((nc) => {
              const x = nc.xG * GRID_PX;
              const y = nc.yG * GRID_PX;
              return (
                <g key={nc.id} stroke={palette.ncStroke} strokeWidth={1.5}>
                  <line x1={x - 4} y1={y - 4} x2={x + 4} y2={y + 4} />
                  <line x1={x + 4} y1={y - 4} x2={x - 4} y2={y + 4} />
                </g>
              );
            })}

            {/* Component CAD Symbols */}
            {layout.symbols.map((sym) => renderSymbol(sym))}

            {/* Power / Ground Symbols */}
            {layout.powerNodes.map((pn) => renderPowerNode(pn))}

            {/* Global / Local Net Labels */}
            {layout.netFlags.map((flag) => renderNetFlag(flag))}
          </g>
        )}
      </svg>

      {/* Empty State Overlay */}
      {components.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="bg-white/95 dark:bg-[#111827]/95 border border-[#DCE3F0] dark:border-[#1F2937] rounded-xl px-5 py-4 shadow-lg text-center max-w-sm">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              No Schematic Symbols Yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Scan PCB components or import a saved Netlist JSON to generate the orthogonal schematic and KiCad export.
            </p>
          </div>
        </div>
      )}

      {/* Top-Left Schematic CAD Controls */}
      <div className="absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
        <div className="flex items-center gap-0.5 p-1 bg-white/95 dark:bg-[#111827]/95 border border-[#DCE3F0] dark:border-[#1F2937] rounded-lg shadow-lg shadow-slate-300/35 dark:shadow-xl">
          <button
            type="button"
            onClick={() => setWiringMode('auto')}
            title="Route signal nets orthogonally with ELK & separate GND/Power rails"
            className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors ${
              wiringMode === 'auto'
                ? 'bg-[#2E5AAC] dark:bg-cyan-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1F2937]'
            }`}
          >
            <GitBranch className="w-3 h-3" />
            Auto Schematic
          </button>
          <button
            type="button"
            onClick={() => setWiringMode('direct_all')}
            title="Route all multi-pin nets directly with wires"
            className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors ${
              wiringMode === 'direct_all'
                ? 'bg-[#2E5AAC] dark:bg-cyan-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1F2937]'
            }`}
          >
            <Layers className="w-3 h-3" />
            Direct Wires
          </button>
          <button
            type="button"
            onClick={() => setWiringMode('labels')}
            title="Clean modular view using KiCad global net labels & power symbols"
            className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded transition-colors ${
              wiringMode === 'labels'
                ? 'bg-[#2E5AAC] dark:bg-cyan-600 text-white'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-[#1F2937]'
            }`}
          >
            <Tag className="w-3 h-3" />
            Net Labels
          </button>
        </div>

        <button
          type="button"
          onClick={() => setColorMode((m) => (m === 'kicad' ? 'net' : 'kicad'))}
          title="Toggle between KiCad Classic colors and PCB Net colors"
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium bg-white/95 dark:bg-[#111827]/95 border border-[#DCE3F0] dark:border-[#1F2937] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1F2937] rounded-lg shadow-lg shadow-slate-300/35 dark:shadow-xl"
        >
          <Palette className="w-3.5 h-3.5 text-[#840000] dark:text-cyan-400" />
          {colorMode === 'kicad' ? 'KiCad Style' : 'Net Colors'}
        </button>

        {onExportKiCad && (
          <button
            type="button"
            onClick={() => onExportKiCad(wiringMode)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold bg-[#2E5AAC] hover:bg-[#244A90] dark:bg-cyan-600 dark:hover:bg-cyan-500 text-white rounded-lg shadow-lg shadow-slate-300/35 dark:shadow-xl transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            Export .kicad_sch
          </button>
        )}

        {layout && (
          <div className="hidden xl:flex items-center gap-2 px-2.5 py-1.5 text-[10.5px] font-mono bg-white/90 dark:bg-[#111827]/90 border border-[#DCE3F0] dark:border-[#1F2937] text-slate-600 dark:text-slate-300 rounded-lg">
            <span>{layout.paperName}</span>
            <span>·</span>
            <span>{layout.metrics.symbolCount} Parts</span>
            <span>·</span>
            <span>{layout.metrics.wireSegmentCount} Wires</span>
            <span>·</span>
            <span>{layout.metrics.junctionCount} Junc</span>
            {isComputing && <span className="text-amber-500">· Routing…</span>}
          </div>
        )}
      </div>

      {/* Top-Right Zoom & Fit HUD */}
      <div className="absolute right-3 top-3 flex items-center gap-1 p-1 bg-white/95 dark:bg-[#111827]/95 border border-[#DCE3F0] dark:border-[#1F2937] rounded-lg shadow-lg shadow-slate-300/35 dark:shadow-xl">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.18, z * 0.85))}
          className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] rounded"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="px-2 text-xs font-mono text-[#334155] dark:text-slate-300 min-w-[54px] text-center">
          {Math.round(zoom * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(4.0, z * 1.15))}
          className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] rounded"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <div className="w-px h-4 bg-[#DCE3F0] dark:bg-[#1F2937]" />
        <button
          type="button"
          onClick={handleFitToSheet}
          title="Fit Sheet to Viewport"
          className="p-1.5 text-[#475569] dark:text-slate-300 hover:text-[#0F172A] dark:hover:text-white hover:bg-[#EFF3FA] dark:hover:bg-[#1F2937] rounded"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
