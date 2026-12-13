import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode, ElkPort } from 'elkjs';
import { symbols as tscircuitSymbols } from 'schematic-symbols';
import type {
  DetectedComponent,
  NetOverlay,
  PinDefinition,
  ProjectBoardData,
} from '../types/pcb';
import { reconcilePinNetsFromTracesAndVias } from './componentGeometry';

/** Standard KiCad schematic grid: 2.54 mm (100 mil) = 24 px in SVG viewport */
export const GRID_MM = 2.54;
export const GRID_PX = 24;
export const MM_TO_PX = GRID_PX / GRID_MM;

export function gridToMm(g: number): number {
  return Math.round(g * GRID_MM * 100) / 100;
}

export function gridToPx(g: number): number {
  return g * GRID_PX;
}

export type SchematicWiringMode = 'auto' | 'direct_all' | 'labels';

export type SchematicSymbolKind =
  | 'resistor'
  | 'capacitor'
  | 'capacitor_pol'
  | 'inductor'
  | 'diode'
  | 'led'
  | 'crystal'
  | 'switch'
  | 'fuse'
  | 'transistor_npn'
  | 'transistor_pnp'
  | 'mosfet_n'
  | 'connector'
  | 'ic';

export interface SchematicPlacedPin {
  pin: PinDefinition;
  /** Pin tip in integer grid units (absolute schematic coordinates) */
  tipXG: number;
  tipYG: number;
  /** Pin connection side on symbol */
  side: 'WEST' | 'EAST' | 'NORTH' | 'SOUTH';
  /** Local tip offset in grid units relative to symbol center */
  localTipXG: number;
  localTipYG: number;
  /** Pin body attachment offset in grid units relative to symbol center */
  localBodyXG: number;
  localBodyYG: number;
  /** KiCad Y-up local coordinate (in mm) relative to symbol origin inside lib_symbol */
  kicadLocalTipXMm: number;
  kicadLocalTipYMm: number;
  /** Pin orientation angle inside KiCad lib_symbol (0=right, 180=left, 90=up, 270=down) */
  kicadAngle: 0 | 90 | 180 | 270;
  kicadLengthMm: number;
  net: NetOverlay | null;
}

export interface SchematicPlacedSymbol {
  comp: DetectedComponent;
  /** Unique KiCad reference (handles duplicate designators safely) */
  kicadRef: string;
  /** Unique KiCad lib_id */
  kicadLibId: string;
  /** Standard footprint suggestion for KiCad */
  kicadFootprint: string;
  kind: SchematicSymbolKind;
  /** Symbol key in `schematic-symbols` if applicable */
  tscircuitSymbolKey: string | null;
  /** Origin center in integer grid units */
  cxG: number;
  cyG: number;
  /** Bounding box in integer grid units (including pin stubs) */
  bboxXG: number;
  bboxYG: number;
  bboxWG: number;
  bboxHG: number;
  /** Inner body box in grid units (for IC / connector rectangles) */
  bodyHalfWG: number;
  bodyTopG: number;
  bodyBotG: number;
  /** Origin offset from ELK node top-left (bboxXG, bboxYG) to symbol center (cxG, cyG) */
  originInBoxXG: number;
  originInBoxYG: number;
  pins: SchematicPlacedPin[];
}

export interface SchematicWireSegment {
  id: string;
  netId: string;
  netName: string;
  color: string;
  x1G: number;
  y1G: number;
  x2G: number;
  y2G: number;
}

export interface SchematicJunctionPoint {
  id: string;
  netId: string;
  color: string;
  xG: number;
  yG: number;
}

export interface SchematicPowerNode {
  id: string;
  netId: string;
  name: string;
  color: string;
  isGround: boolean;
  /** Pin tip where stub begins (grid units) */
  pinXG: number;
  pinYG: number;
  /** Power symbol origin (grid units) */
  symXG: number;
  symYG: number;
}

export interface SchematicNetFlag {
  id: string;
  netId: string;
  name: string;
  color: string;
  kind: 'label' | 'global';
  /** Tip coordinate where wire ends & flag attaches (grid units) */
  xG: number;
  yG: number;
  /** Pin side direction the wire came from */
  direction: 'LEFT' | 'RIGHT' | 'UP' | 'DOWN';
}

export interface SchematicNoConnect {
  id: string;
  xG: number;
  yG: number;
}

export interface ComputedSchematic {
  projectName: string;
  wiringMode: SchematicWiringMode;
  paperName: 'A4' | 'A3' | 'A2' | 'A1';
  sheetWG: number;
  sheetHG: number;
  symbols: SchematicPlacedSymbol[];
  powerNodes: SchematicPowerNode[];
  wires: SchematicWireSegment[];
  junctions: SchematicJunctionPoint[];
  netFlags: SchematicNetFlag[];
  noConnects: SchematicNoConnect[];
  metrics: {
    symbolCount: number;
    routedNetCount: number;
    powerPinCount: number;
    wireSegmentCount: number;
    junctionCount: number;
    flagCount: number;
  };
}

const elk = new ELK();

const GROUND_NAME_RE = /^(GND|AGND|DGND|PGND|CGND|VSS|AVSS|DVSS|EARTH|COM|GROUND)$/i;
const POWER_NAME_RE =
  /^(VCC|VDD|AVCC|AVDD|DVDD|VREF|VIN|VOUT|VBAT|VBUS|VSYS|PWR|\+?\d+(\.\d+)?V\d*|\d+V\d+)$/i;

function classifyNetRole(
  net: NetOverlay,
  connectedPins: PinDefinition[]
): 'ground' | 'power' | 'signal' {
  const n = net.name.trim();
  if (GROUND_NAME_RE.test(n)) return 'ground';
  if (POWER_NAME_RE.test(n)) return 'power';
  if (connectedPins.length >= 2) {
    const gndMatches = connectedPins.filter((p) => GROUND_NAME_RE.test(p.pinName.trim())).length;
    if (gndMatches >= Math.ceil(connectedPins.length * 0.6)) return 'ground';
  }
  return 'signal';
}

function resolveSymbolKind(comp: DetectedComponent): {
  kind: SchematicSymbolKind;
  tscircuitSymbolKey: string | null;
} {
  const part = `${comp.partNumber} ${comp.topMarking} ${comp.package}`.toLowerCase();
  const des = comp.designator.trim().toUpperCase();
  const pinCount = comp.pins.length;

  // Explicit category checks take strict priority over designator letter guesses
  if (comp.category === 'transistor' && pinCount === 3) {
    if (/mosfet|fet/i.test(part)) {
      return { kind: 'mosfet_n', tscircuitSymbolKey: 'n_channel_e_mosfet_transistor_horz' };
    }
    if (/pnp/i.test(part)) {
      return { kind: 'transistor_pnp', tscircuitSymbolKey: 'pnp_bipolar_transistor_down' };
    }
    return { kind: 'transistor_npn', tscircuitSymbolKey: 'npn_bipolar_transistor_down' };
  }

  if (comp.category === 'connector') {
    return { kind: 'connector', tscircuitSymbolKey: null };
  }

  if (/\bfuse\b/i.test(part) || (comp.category === 'other' && /^F\d+$/i.test(des))) {
    return { kind: 'fuse', tscircuitSymbolKey: 'fuse_horz' };
  }

  if (pinCount <= 2) {
    if (comp.category === 'led') {
      return { kind: 'led', tscircuitSymbolKey: 'led_right' };
    }
    if (comp.category === 'diode') {
      const isLed = /\bled\b/i.test(part);
      return {
        kind: isLed ? 'led' : 'diode',
        tscircuitSymbolKey: isLed ? 'led_right' : 'diode_right',
      };
    }
    if (comp.category === 'resistor') {
      return { kind: 'resistor', tscircuitSymbolKey: 'resistor_right' };
    }
    if (comp.category === 'capacitor') {
      const polarized = /electrolytic|tantalum|polar|\+/i.test(part);
      return {
        kind: polarized ? 'capacitor_pol' : 'capacitor',
        tscircuitSymbolKey: polarized ? 'capacitor_polarized_right' : 'capacitor_right',
      };
    }
    if (comp.category === 'inductor') {
      return { kind: 'inductor', tscircuitSymbolKey: 'inductor_right' };
    }
    if (comp.category === 'crystal') {
      return { kind: 'crystal', tscircuitSymbolKey: 'crystal_right' };
    }
    if (comp.category === 'switch') {
      return { kind: 'switch', tscircuitSymbolKey: 'spst_switch_right' };
    }

    // Only infer from strict numeric designators when category is unspecified ('other')
    if (comp.category === 'other') {
      if (/^R\d+$/i.test(des)) {
        return { kind: 'resistor', tscircuitSymbolKey: 'resistor_right' };
      }
      if (/^C\d+$/i.test(des)) {
        const polarized = /electrolytic|tantalum|polar|\+/i.test(part);
        return {
          kind: polarized ? 'capacitor_pol' : 'capacitor',
          tscircuitSymbolKey: polarized ? 'capacitor_polarized_right' : 'capacitor_right',
        };
      }
      if (/^L\d+$/i.test(des)) {
        return { kind: 'inductor', tscircuitSymbolKey: 'inductor_right' };
      }
      if (/^D\d+$/i.test(des)) {
        const isLed = /\bled\b/i.test(part);
        return {
          kind: isLed ? 'led' : 'diode',
          tscircuitSymbolKey: isLed ? 'led_right' : 'diode_right',
        };
      }
      if (/^Y\d+$/i.test(des)) {
        return { kind: 'crystal', tscircuitSymbolKey: 'crystal_right' };
      }
      if (/^SW\d*$/i.test(des)) {
        return { kind: 'switch', tscircuitSymbolKey: 'spst_switch_right' };
      }
    }
  }

  if (comp.category === 'crystal') {
    return { kind: 'crystal', tscircuitSymbolKey: 'crystal_right' };
  }
  if (comp.category === 'switch' && pinCount <= 2) {
    return { kind: 'switch', tscircuitSymbolKey: 'spst_switch_right' };
  }

  if (
    /hdr|header|conn|jst|pinhead|terminal/i.test(part) ||
    (comp.category === 'other' && /^(p|j|h|cn)\d+$/i.test(des) && pinCount <= 16)
  ) {
    return { kind: 'connector', tscircuitSymbolKey: null };
  }

  return { kind: 'ic', tscircuitSymbolKey: null };
}

export function mapPackageToKiCadFootprint(comp: DetectedComponent): string {
  const pkg = (comp.package || '').trim();
  const lower = pkg.toLowerCase();
  const pinCount = Math.max(1, comp.pins.length);

  if (comp.category === 'resistor') {
    if (lower.includes('0402')) return 'Resistor_SMD:R_0402_1005Metric';
    if (lower.includes('0603')) return 'Resistor_SMD:R_0603_1608Metric';
    if (lower.includes('0805')) return 'Resistor_SMD:R_0805_2012Metric';
    if (lower.includes('1206')) return 'Resistor_SMD:R_1206_3216Metric';
    return 'Resistor_THT:R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal';
  }
  if (comp.category === 'capacitor') {
    if (lower.includes('0402')) return 'Capacitor_SMD:C_0402_1005Metric';
    if (lower.includes('0603')) return 'Capacitor_SMD:C_0603_1608Metric';
    if (lower.includes('0805')) return 'Capacitor_SMD:C_0805_2012Metric';
    if (lower.includes('1206')) return 'Capacitor_SMD:C_1206_3216Metric';
    if (lower.includes('radial')) return 'Capacitor_THT:CP_Radial_D5.0mm_P2.50mm';
    return 'Capacitor_THT:C_Disc_D5.0mm_W2.5mm_P5.00mm';
  }
  if (comp.category === 'diode') {
    if (lower.includes('do-41') || lower.includes('axial')) {
      return 'Diode_THT:D_DO-41_SOD81_P10.16mm_Horizontal';
    }
    return 'Diode_SMD:D_SOD-123';
  }
  if (comp.category === 'led') {
    return lower.includes('smd') || lower.includes('0805') || lower.includes('0603')
      ? 'LED_SMD:LED_0805_2012Metric'
      : 'LED_THT:LED_D5.0mm';
  }
  if (comp.category === 'connector') {
    const nn = String(pinCount).padStart(2, '0');
    return `Connector_PinHeader_2.54mm:PinHeader_1x${nn}_P2.54mm_Vertical`;
  }
  if (lower.includes('dip-8') || (comp.category === 'ic' && pinCount === 8 && lower.includes('dip'))) {
    return 'Package_DIP:DIP-8_W7.62mm';
  }
  if (lower.includes('dip-6') || (comp.category === 'ic' && pinCount === 6 && lower.includes('dip'))) {
    return 'Package_DIP:DIP-6_W7.62mm';
  }
  if (lower.includes('dip-14')) return 'Package_DIP:DIP-14_W7.62mm';
  if (lower.includes('dip-16')) return 'Package_DIP:DIP-16_W7.62mm';
  if (lower.includes('to-92')) return 'Package_TO_SOT_THT:TO-92_Inline';
  if (lower.includes('sot-23')) return 'Package_TO_SOT_SMD:SOT-23';
  if (lower.includes('soic-8')) return 'Package_SO:SOIC-8_3.9x4.9mm_P1.27mm';
  return pkg || '';
}

function buildSymbolTemplate(
  comp: DetectedComponent,
  kicadRef: string,
  netMap: Map<string, NetOverlay>
): Omit<SchematicPlacedSymbol, 'cxG' | 'cyG' | 'bboxXG' | 'bboxYG'> & {
  relPins: Array<{
    pin: PinDefinition;
    localTipXG: number;
    localTipYG: number;
    localBodyXG: number;
    localBodyYG: number;
    side: 'WEST' | 'EAST' | 'NORTH' | 'SOUTH';
    kicadAngle: 0 | 90 | 180 | 270;
    kicadLengthMm: number;
  }>;
} {
  const { kind, tscircuitSymbolKey } = resolveSymbolKind(comp);
  const kicadFootprint = mapPackageToKiCadFootprint(comp);
  const pins: PinDefinition[] =
    comp.pins.length > 0
      ? comp.pins
      : [
          {
            id: `${comp.id}_p1`,
            pinNumber: '1',
            pinName: '1',
            pinType: 'passive',
            netId: null,
            x: 0,
            y: 0,
          },
        ];

  // Standard 2-pin horizontal schematic symbols
  if (
    kind === 'resistor' ||
    kind === 'capacitor' ||
    kind === 'capacitor_pol' ||
    kind === 'inductor' ||
    kind === 'diode' ||
    kind === 'led' ||
    kind === 'crystal' ||
    kind === 'switch' ||
    kind === 'fuse'
  ) {
    const standardLibMap: Record<string, string> = {
      resistor: 'Device:R',
      capacitor: 'Device:C',
      capacitor_pol: 'Device:C_Polarized',
      inductor: 'Device:L',
      diode: 'Device:D',
      led: 'Device:LED',
      crystal: 'Device:Crystal',
      switch: 'Switch:SW_Push',
      fuse: 'Device:Fuse',
    };
    const p1 = pins[0];
    const p2 = pins[1] || { ...p1, id: `${comp.id}_p2`, pinNumber: '2', pinName: '2', netId: null };
    const relPins = [
      {
        pin: p1,
        localTipXG: -3,
        localTipYG: 0,
        localBodyXG: -2,
        localBodyYG: 0,
        side: 'WEST' as const,
        kicadAngle: 0 as const,
        kicadLengthMm: 2.54,
      },
      {
        pin: p2,
        localTipXG: 3,
        localTipYG: 0,
        localBodyXG: 2,
        localBodyYG: 0,
        side: 'EAST' as const,
        kicadAngle: 180 as const,
        kicadLengthMm: 2.54,
      },
    ];

    return {
      comp,
      kicadRef,
      kicadLibId: standardLibMap[kind],
      kicadFootprint,
      kind,
      tscircuitSymbolKey,
      bboxWG: 6,
      bboxHG: 4,
      bodyHalfWG: 2,
      bodyTopG: -1,
      bodyBotG: 1,
      originInBoxXG: 3,
      originInBoxYG: 2,
      pins: [],
      relPins,
    };
  }

  // 3-pin Transistor symbol (Base/Gate left, Collector/Drain top-right, Emitter/Source bottom-right)
  if (kind === 'transistor_npn' || kind === 'transistor_pnp' || kind === 'mosfet_n') {
    const used = new Set<PinDefinition>();
    const pickPin = (re: RegExp) => {
      const match = pins.find((p) => !used.has(p) && re.test(p.pinName || ''));
      if (match) used.add(match);
      return match;
    };
    let pB = pickPin(/^(b|base|g|gate)$/i);
    let pC = pickPin(/^(c|col|collector|d|drain)$/i);
    let pE = pickPin(/^(e|emit|emitter|s|source)$/i);
    const remaining = () => {
      const next = pins.find((p) => !used.has(p)) || pins[0];
      used.add(next);
      return next;
    };
    if (!pB) pB = remaining();
    if (!pC) pC = remaining();
    if (!pE) pE = remaining();

    const relPins = [
      {
        pin: pB,
        localTipXG: -3,
        localTipYG: 0,
        localBodyXG: -1,
        localBodyYG: 0,
        side: 'WEST' as const,
        kicadAngle: 0 as const,
        kicadLengthMm: 2.54,
      },
      {
        pin: pC,
        localTipXG: 1,
        localTipYG: -3,
        localBodyXG: 1,
        localBodyYG: -1,
        side: 'NORTH' as const,
        kicadAngle: 270 as const,
        kicadLengthMm: 2.54,
      },
      {
        pin: pE,
        localTipXG: 1,
        localTipYG: 3,
        localBodyXG: 1,
        localBodyYG: 1,
        side: 'SOUTH' as const,
        kicadAngle: 90 as const,
        kicadLengthMm: 2.54,
      },
    ];
    const libId =
      kind === 'mosfet_n'
        ? 'Device:Q_NMOS_GSD'
        : kind === 'transistor_pnp'
          ? 'Device:Q_PNP_BCE'
          : 'Device:Q_NPN_BCE';
    return {
      comp,
      kicadRef,
      kicadLibId: libId,
      kicadFootprint,
      kind,
      tscircuitSymbolKey,
      bboxWG: 6,
      bboxHG: 6,
      bodyHalfWG: 2,
      bodyTopG: -2,
      bodyBotG: 2,
      originInBoxXG: 3,
      originInBoxYG: 3,
      pins: [],
      relPins,
    };
  }

  // Single-sided KiCad Connector Header (pins exit cleanly to the EAST/RIGHT)
  if (kind === 'connector') {
    const rows = Math.max(pins.length, 1);
    const maxNameLen = Math.max(4, ...pins.map((p) => (p.pinName || '').length));
    const bodyHalfWG = Math.max(3, Math.min(5, Math.ceil((maxNameLen + 4) / 3)));
    const firstPinYG = -(rows - 1);
    const bodyTopG = firstPinYG - 1;
    const bodyBotG = firstPinYG + (rows - 1) * 2 + 1;
    const leadG = 2;

    const relPins = pins.map((pin, idx) => {
      const pyG = firstPinYG + idx * 2;
      return {
        pin,
        localTipXG: bodyHalfWG + leadG,
        localTipYG: pyG,
        localBodyXG: bodyHalfWG,
        localBodyYG: pyG,
        side: 'EAST' as const,
        kicadAngle: 180 as const,
        kicadLengthMm: gridToMm(leadG),
      };
    });

    const minRelXG = -bodyHalfWG;
    const maxRelXG = bodyHalfWG + leadG;
    const minRelYG = bodyTopG - 1;
    const maxRelYG = bodyBotG + 1;
    const safeRef = kicadRef.replace(/[^A-Za-z0-9_.-]/g, '_');
    return {
      comp,
      kicadRef,
      kicadLibId: `TraceLens:${safeRef}_CONN_${rows}P`,
      kicadFootprint,
      kind: 'connector',
      tscircuitSymbolKey: null,
      bboxWG: maxRelXG - minRelXG,
      bboxHG: maxRelYG - minRelYG,
      bodyHalfWG,
      bodyTopG,
      bodyBotG,
      originInBoxXG: -minRelXG,
      originInBoxYG: -minRelYG,
      pins: [],
      relPins,
    };
  }

  // Dual-column KiCad IC Symbol
  const leftCount = Math.ceil(pins.length / 2);
  const rightCount = pins.length - leftCount;
  const rows = Math.max(leftCount, rightCount, 1);
  const maxNameLen = Math.max(4, ...pins.map((p) => (p.pinName || '').length));
  const bodyHalfWG = Math.max(4, Math.min(8, Math.ceil((maxNameLen * 2 + 4) / 3)));
  const leadG = 2;
  const firstPinYG = -(rows - 1);
  const bodyTopG = firstPinYG - 1;
  const bodyBotG = firstPinYG + (rows - 1) * 2 + 1;

  const relPins = pins.map((pin, idx) => {
    const isLeft = idx < leftCount;
    const row = isLeft ? idx : idx - leftCount;
    const pyG = firstPinYG + row * 2;
    return {
      pin,
      localTipXG: isLeft ? -(bodyHalfWG + leadG) : bodyHalfWG + leadG,
      localTipYG: pyG,
      localBodyXG: isLeft ? -bodyHalfWG : bodyHalfWG,
      localBodyYG: pyG,
      side: isLeft ? ('WEST' as const) : ('EAST' as const),
      kicadAngle: isLeft ? (0 as const) : (180 as const),
      kicadLengthMm: gridToMm(leadG),
    };
  });

  const safeRef = kicadRef.replace(/[^A-Za-z0-9_.-]/g, '_');
  const safePart = (comp.partNumber || 'IC').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 24);
  void netMap;

  const minRelXG = -(bodyHalfWG + leadG);
  const maxRelXG = bodyHalfWG + leadG;
  const minRelYG = bodyTopG - 1;
  const maxRelYG = bodyBotG + 1;

  return {
    comp,
    kicadRef,
    kicadLibId: `TraceLens:${safeRef}_${safePart}_${pins.length}P`,
    kicadFootprint,
    kind: 'ic',
    tscircuitSymbolKey: null,
    bboxWG: maxRelXG - minRelXG,
    bboxHG: maxRelYG - minRelYG,
    bodyHalfWG,
    bodyTopG,
    bodyBotG,
    originInBoxXG: -minRelXG,
    originInBoxYG: -minRelYG,
    pins: [],
    relPins,
  };
}

/** Ensures every consecutive segment in a grid path is strictly horizontal or vertical */
function enforceOrthogonalGridPath(pts: Array<{ xG: number; yG: number }>): Array<{ xG: number; yG: number }> {
  if (pts.length < 2) return pts;
  const ortho: Array<{ xG: number; yG: number }> = [
    { xG: Math.round(pts[0].xG), yG: Math.round(pts[0].yG) },
  ];
  for (let i = 1; i < pts.length; i++) {
    const prev = ortho[ortho.length - 1];
    const curr = { xG: Math.round(pts[i].xG), yG: Math.round(pts[i].yG) };
    if (prev.xG === curr.xG && prev.yG === curr.yG) continue;
    if (prev.xG !== curr.xG && prev.yG !== curr.yG) {
      ortho.push({ xG: curr.xG, yG: prev.yG });
    }
    ortho.push(curr);
  }
  const simplified: Array<{ xG: number; yG: number }> = [];
  for (const pt of ortho) {
    if (simplified.length >= 2) {
      const a = simplified[simplified.length - 2];
      const b = simplified[simplified.length - 1];
      if ((a.xG === b.xG && b.xG === pt.xG) || (a.yG === b.yG && b.yG === pt.yG)) {
        simplified[simplified.length - 1] = pt;
        continue;
      }
    }
    simplified.push(pt);
  }
  return simplified;
}

function pointOnSegmentInterior(
  px: number,
  py: number,
  seg: { x1G: number; y1G: number; x2G: number; y2G: number }
): boolean {
  if (seg.x1G === seg.x2G && px === seg.x1G) {
    const minY = Math.min(seg.y1G, seg.y2G);
    const maxY = Math.max(seg.y1G, seg.y2G);
    return py > minY && py < maxY;
  }
  if (seg.y1G === seg.y2G && py === seg.y1G) {
    const minX = Math.min(seg.x1G, seg.x2G);
    const maxX = Math.max(seg.x1G, seg.x2G);
    return px > minX && px < maxX;
  }
  return false;
}

interface GridBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function boxesOverlap(a: GridBox, b: GridBox, pad = 0): boolean {
  return !(
    a.x2 + pad <= b.x1 ||
    b.x2 + pad <= a.x1 ||
    a.y2 + pad <= b.y1 ||
    b.y2 + pad <= a.y1
  );
}

function segmentIntersectsBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  box: GridBox,
  eps = 0
): boolean {
  const minX = Math.min(ax, bx);
  const maxX = Math.max(ax, bx);
  const minY = Math.min(ay, by);
  const maxY = Math.max(ay, by);
  if (ax === bx) {
    return ax >= box.x1 + eps && ax <= box.x2 - eps && maxY >= box.y1 + eps && minY <= box.y2 - eps;
  }
  if (ay === by) {
    return ay >= box.y1 + eps && ay <= box.y2 - eps && maxX >= box.x1 + eps && minX <= box.x2 - eps;
  }
  return false;
}

function choosePaperSize(
  contentBoxes: GridBox[],
  maxXG: number,
  maxYG: number
): {
  paperName: 'A4' | 'A3' | 'A2' | 'A1';
  sheetWG: number;
  sheetHG: number;
} {
  // Standard KiCad sheets in grid units (widthMm / 2.54, heightMm / 2.54)
  const papers: Array<{ paperName: 'A4' | 'A3' | 'A2' | 'A1'; sheetWG: number; sheetHG: number }> = [
    { paperName: 'A4', sheetWG: 117, sheetHG: 82 },
    { paperName: 'A3', sheetWG: 165, sheetHG: 117 },
    { paperName: 'A2', sheetWG: 234, sheetHG: 165 },
    { paperName: 'A1', sheetWG: 331, sheetHG: 234 },
  ];

  const hitsTitleBlock = (sheetWG: number, sheetHG: number): boolean => {
    // Title block occupies bottom-right: (sheetWPx - 456, sheetHPx - 116) -> 19G x 4.83G + 1G safety margin
    const titleBox: GridBox = {
      x1: sheetWG - 21,
      y1: sheetHG - 7,
      x2: sheetWG,
      y2: sheetHG,
    };
    return contentBoxes.some((b) => boxesOverlap(b, titleBox, 0.5));
  };

  for (const p of papers) {
    if (maxXG <= p.sheetWG - 4 && maxYG <= p.sheetHG - 4 && !hitsTitleBlock(p.sheetWG, p.sheetHG)) {
      return p;
    }
  }

  let sheetWG = Math.max(331, Math.ceil(maxXG + 6));
  let sheetHG = Math.max(234, Math.ceil(maxYG + 6));
  if (hitsTitleBlock(sheetWG, sheetHG)) {
    sheetHG = Math.max(sheetHG, Math.ceil(maxYG + 10));
  }
  return {
    paperName: 'A1',
    sheetWG,
    sheetHG,
  };
}

function outwardStep(
  pin: { tipXG: number; tipYG: number; side: 'WEST' | 'EAST' | 'NORTH' | 'SOUTH' },
  dist = 1
): { xG: number; yG: number } {
  if (pin.side === 'EAST') return { xG: pin.tipXG + dist, yG: pin.tipYG };
  if (pin.side === 'WEST') return { xG: pin.tipXG - dist, yG: pin.tipYG };
  if (pin.side === 'NORTH') return { xG: pin.tipXG, yG: pin.tipYG - dist };
  return { xG: pin.tipXG, yG: pin.tipYG + dist };
}

function computeFlagWidthG(name: string): number {
  const boxWPx = Math.max(46, name.length * 7.2 + 18);
  return (7 + boxWPx) / GRID_PX;
}

function getFlagBoundingBox(
  xG: number,
  yG: number,
  direction: SchematicNetFlag['direction'],
  name: string,
  padG = 0.2
): GridBox {
  const boxWG = Math.max(46, name.length * 7.2 + 18) / GRID_PX;
  const tipG = 7 / GRID_PX;
  const hHalfG = 9.5 / GRID_PX;
  if (direction === 'RIGHT') {
    return {
      x1: xG - 0.1,
      x2: xG + tipG + boxWG + padG,
      y1: yG - hHalfG - padG,
      y2: yG + hHalfG + padG,
    };
  }
  if (direction === 'LEFT') {
    return {
      x1: xG - tipG - boxWG - padG,
      x2: xG + 0.1,
      y1: yG - hHalfG - padG,
      y2: yG + hHalfG + padG,
    };
  }
  if (direction === 'UP') {
    return {
      x1: xG - boxWG / 2 - padG,
      x2: xG + boxWG / 2 + padG,
      y1: yG - tipG - 18 / GRID_PX - padG,
      y2: yG + 0.1,
    };
  }
  return {
    x1: xG - boxWG / 2 - padG,
    x2: xG + boxWG / 2 + padG,
    y1: yG - 0.1,
    y2: yG + tipG + 18 / GRID_PX + padG,
  };
}

function getPowerBoundingBox(symXG: number, symYG: number, isGround: boolean, name: string, padG = 0.25): GridBox {
  const textHalfG = Math.max(0.6, (name.length * 6.5) / 2 / GRID_PX);
  if (isGround) {
    return {
      x1: symXG - textHalfG - padG,
      x2: symXG + textHalfG + padG,
      y1: symYG - 0.15,
      y2: symYG + 1.75 + padG,
    };
  }
  return {
    x1: symXG - textHalfG - padG,
    x2: symXG + textHalfG + padG,
    y1: symYG - 1.55 - padG,
    y2: symYG + 0.15,
  };
}

type SymbolTemplate = ReturnType<typeof buildSymbolTemplate>;

/**
 * Exact visual sub-boxes for a symbol relative to (cxG, cyG):
 * - coreBox: physical graphics + pin stubs (exact bbox)
 * - refBox: Reference designator label text
 * - valBox: Part number / value label text
 * Keeping Ref & Val separate from pin axes lets wires exit horizontally from pins without triggering false overlaps.
 */
function getRelativeSymbolBoxes(tpl: SymbolTemplate): {
  coreBox: GridBox;
  refBox: GridBox;
  valBox: GridBox;
  visualBox: GridBox;
} {
  const coreBox: GridBox = {
    x1: -tpl.originInBoxXG,
    y1: -tpl.originInBoxYG,
    x2: -tpl.originInBoxXG + tpl.bboxWG,
    y2: -tpl.originInBoxYG + tpl.bboxHG,
  };

  const refText = tpl.kicadRef || 'U1';
  const valText = tpl.comp.partNumber || tpl.comp.package || tpl.kicadRef || '';
  const is3Pin =
    tpl.kind === 'transistor_npn' || tpl.kind === 'transistor_pnp' || tpl.kind === 'mosfet_n';

  let refBox: GridBox;
  let valBox: GridBox;

  if (tpl.tscircuitSymbolKey && is3Pin) {
    const refHalfW = Math.max(0.9, refText.length * 0.18 + 0.3);
    const valHalfW = Math.max(1.0, valText.length * 0.17 + 0.3);
    refBox = {
      x1: -1.8 - refHalfW,
      x2: -1.8 + refHalfW,
      y1: -2.25,
      y2: -0.95,
    };
    valBox = {
      x1: -1.8 - valHalfW,
      x2: -1.8 + valHalfW,
      y1: 1.15,
      y2: 2.65,
    };
  } else if (tpl.tscircuitSymbolKey) {
    const refHalfW = Math.max(0.9, refText.length * 0.18 + 0.3);
    const valHalfW = Math.max(1.0, valText.length * 0.17 + 0.3);
    refBox = {
      x1: -refHalfW,
      x2: refHalfW,
      y1: -2.25,
      y2: -0.95,
    };
    valBox = {
      x1: -valHalfW,
      x2: valHalfW,
      y1: 1.15,
      y2: 2.75,
    };
  } else {
    // IC or Connector: left-aligned at -bodyHalfWG above/below body
    const refW = Math.max(2, refText.length * 0.36 + 0.5);
    const valW = Math.max(2, valText.length * 0.32 + 0.5);
    const leftX = -tpl.bodyHalfWG;
    refBox = {
      x1: leftX - 0.2,
      x2: Math.max(tpl.bodyHalfWG, leftX + refW),
      y1: tpl.bodyTopG - 1.35,
      y2: tpl.bodyTopG - 0.05,
    };
    valBox = {
      x1: leftX - 0.2,
      x2: Math.max(tpl.bodyHalfWG, leftX + valW),
      y1: tpl.bodyBotG + 0.05,
      y2: tpl.bodyBotG + 1.45,
    };
  }

  const visualBox: GridBox = {
    x1: Math.min(coreBox.x1, refBox.x1, valBox.x1),
    y1: Math.min(coreBox.y1, refBox.y1, valBox.y1),
    x2: Math.max(coreBox.x2, refBox.x2, valBox.x2),
    y2: Math.max(coreBox.y2, refBox.y2, valBox.y2),
  };

  return { coreBox, refBox, valBox, visualBox };
}

function offsetBox(box: GridBox, dx: number, dy: number): GridBox {
  return { x1: box.x1 + dx, y1: box.y1 + dy, x2: box.x2 + dx, y2: box.y2 + dy };
}

function computeRelativeReservedBox(
  tpl: SymbolTemplate,
  netMap: Map<string, NetOverlay>,
  routedNets: Set<string>,
  powerNets: Map<string, 'ground' | 'power'>
): GridBox {
  const { visualBox } = getRelativeSymbolBoxes(tpl);
  let x1 = visualBox.x1;
  let y1 = visualBox.y1;
  let x2 = visualBox.x2;
  let y2 = visualBox.y2;

  for (const rp of tpl.relPins) {
    if (!rp.pin.netId || !netMap.has(rp.pin.netId)) continue;
    const netId = rp.pin.netId;
    if (routedNets.has(netId)) {
      // Reserve 1G pin exit clearance
      if (rp.side === 'WEST') x1 = Math.min(x1, rp.localTipXG - 1.5);
      else if (rp.side === 'EAST') x2 = Math.max(x2, rp.localTipXG + 1.5);
      else if (rp.side === 'NORTH') y1 = Math.min(y1, rp.localTipYG - 1.5);
      else y2 = Math.max(y2, rp.localTipYG + 1.5);
      continue;
    }

    const net = netMap.get(netId)!;
    const powerRole = powerNets.get(netId);
    if (powerRole) {
      const textHalf = Math.max(0.8, (net.name.length * 6.5) / 2 / GRID_PX + 0.4);
      if (rp.side === 'WEST') {
        x1 = Math.min(x1, rp.localTipXG - 2.5 - textHalf);
      } else if (rp.side === 'EAST') {
        x2 = Math.max(x2, rp.localTipXG + 2.5 + textHalf);
      } else {
        x1 = Math.min(x1, rp.localTipXG - textHalf - 0.5);
        x2 = Math.max(x2, rp.localTipXG + textHalf + 0.5);
      }
      if (powerRole === 'ground') {
        y2 = Math.max(y2, rp.localTipYG + 3.2);
      } else {
        y1 = Math.min(y1, rp.localTipYG - 3.0);
      }
    } else {
      // NetFlag stub + polygon footprint
      const flagW = computeFlagWidthG(net.name);
      if (rp.side === 'WEST') {
        x1 = Math.min(x1, rp.localTipXG - 2.2 - flagW);
      } else if (rp.side === 'EAST') {
        x2 = Math.max(x2, rp.localTipXG + 2.2 + flagW);
      } else if (rp.side === 'NORTH') {
        y1 = Math.min(y1, rp.localTipYG - 3.6);
        x1 = Math.min(x1, rp.localTipXG - flagW / 2 - 0.5);
        x2 = Math.max(x2, rp.localTipXG + flagW / 2 + 0.5);
      } else {
        y2 = Math.max(y2, rp.localTipYG + 3.6);
        x1 = Math.min(x1, rp.localTipXG - flagW / 2 - 0.5);
        x2 = Math.max(x2, rp.localTipXG + flagW / 2 + 0.5);
      }
    }
  }

  return {
    x1: Math.floor(x1),
    y1: Math.floor(y1),
    x2: Math.ceil(x2),
    y2: Math.ceil(y2),
  };
}

interface AStarSearchArgs {
  start: { xG: number; yG: number };
  goals: Array<{ xG: number; yG: number }>;
  goalSet: Set<string>;
  keepoutBoxes: GridBox[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  otherVSpans: Map<number, Array<[number, number]>>;
  otherHSpans: Map<number, Array<[number, number]>>;
  otherPinExits: Set<string>;
  allowOtherNetOverlap: boolean;
}

function findObstacleFreeOrthogonalPath({
  start,
  goals,
  goalSet,
  keepoutBoxes,
  bounds,
  otherVSpans,
  otherHSpans,
  otherPinExits,
  allowOtherNetOverlap,
}: AStarSearchArgs): Array<{ xG: number; yG: number }> | null {
  const startKey = `${start.xG},${start.yG}`;
  if (goalSet.has(startKey)) return [start];
  if (goals.length === 0) return null;

  const isBlocked = (x: number, y: number): boolean => {
    const key = `${x},${y}`;
    if (key === startKey || goalSet.has(key)) return false;
    if (otherPinExits.has(key)) return true;
    for (const b of keepoutBoxes) {
      if (x >= b.x1 && x <= b.x2 && y >= b.y1 && y <= b.y2) return true;
    }
    return false;
  };

  const overlapsOtherEdge = (x1: number, y1: number, x2: number, y2: number): boolean => {
    if (x1 === x2) {
      const spans = otherVSpans.get(x1);
      if (!spans) return false;
      const lo = Math.min(y1, y2);
      const hi = Math.max(y1, y2);
      return spans.some(([a, b]) => Math.max(lo, a) <= Math.min(hi, b));
    }
    const spans = otherHSpans.get(y1);
    if (!spans) return false;
    const lo = Math.min(x1, x2);
    const hi = Math.max(x1, x2);
    return spans.some(([a, b]) => Math.max(lo, a) <= Math.min(hi, b));
  };

  const crossesOtherWire = (x: number, y: number, axis: number): boolean => {
    if (axis === 0) {
      // Moving horizontally at y -> check vertical spans at x
      const spans = otherVSpans.get(x);
      return Boolean(spans && spans.some(([a, b]) => y >= a && y <= b));
    }
    const spans = otherHSpans.get(y);
    return Boolean(spans && spans.some(([a, b]) => x >= a && x <= b));
  };

  const W = bounds.maxX - bounds.minX + 1;
  const H = bounds.maxY - bounds.minY + 1;
  const totalStates = W * H * 2;
  if (W <= 0 || H <= 0 || totalStates > 900000) {
    return null;
  }

  const INF = 1e9;
  const dist = new Int32Array(totalStates).fill(INF);
  const parent = new Int32Array(totalStates).fill(-1);
  const visited = new Uint8Array(totalStates);

  const encode = (x: number, y: number, dir: number) =>
    ((y - bounds.minY) * W + (x - bounds.minX)) * 2 + dir;

  const heuristic = (x: number, y: number): number => {
    let best = INF;
    for (let i = 0; i < goals.length; i++) {
      const d = Math.abs(x - goals[i].xG) + Math.abs(y - goals[i].yG);
      if (d < best) best = d;
    }
    return best;
  };

  const queueX: number[] = [];
  const queueY: number[] = [];
  const queueDir: number[] = [];
  const queueF: number[] = [];

  const h0 = heuristic(start.xG, start.yG);
  for (const d of [0, 1]) {
    const idx = encode(start.xG, start.yG, d);
    dist[idx] = 0;
    queueX.push(start.xG);
    queueY.push(start.yG);
    queueDir.push(d);
    queueF.push(h0);
  }

  const heap: number[] = [0, 1];
  const pushHeap = (nodeIdx: number) => {
    heap.push(nodeIdx);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (queueF[heap[p]] <= queueF[heap[i]]) break;
      const tmp = heap[p];
      heap[p] = heap[i];
      heap[i] = tmp;
      i = p;
    }
  };
  const popHeap = (): number => {
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      while (true) {
        let best = i;
        const l = i * 2 + 1;
        const r = i * 2 + 2;
        if (l < heap.length && queueF[heap[l]] < queueF[heap[best]]) best = l;
        if (r < heap.length && queueF[heap[r]] < queueF[heap[best]]) best = r;
        if (best === i) break;
        const tmp = heap[i];
        heap[i] = heap[best];
        heap[best] = tmp;
        i = best;
      }
    }
    return top;
  };

  const dirs = [
    { dx: 1, dy: 0, axis: 0 },
    { dx: -1, dy: 0, axis: 0 },
    { dx: 0, dy: 1, axis: 1 },
    { dx: 0, dy: -1, axis: 1 },
  ];

  let foundState = -1;
  while (heap.length > 0) {
    const qIdx = popHeap();
    const cx = queueX[qIdx];
    const cy = queueY[qIdx];
    const cDir = queueDir[qIdx];
    const state = encode(cx, cy, cDir);
    if (visited[state]) continue;
    visited[state] = 1;

    if (goalSet.has(`${cx},${cy}`)) {
      foundState = state;
      break;
    }

    const baseCost = dist[state];
    for (const d of dirs) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < bounds.minX || nx > bounds.maxX || ny < bounds.minY || ny > bounds.maxY) continue;
      if (isBlocked(nx, ny)) continue;

      const hasCollinearOverlap = overlapsOtherEdge(cx, cy, nx, ny);
      if (hasCollinearOverlap && !allowOtherNetOverlap) continue;

      const nState = encode(nx, ny, d.axis);
      if (visited[nState]) continue;

      const isBend = d.axis !== cDir;
      const overlapPenalty = hasCollinearOverlap ? 20000 : 0;
      const crossingPenalty = crossesOtherWire(nx, ny, d.axis) ? 35 : 0;
      const bendPenalty = isBend ? 18 : 0;
      const stepCost = baseCost + 1 + bendPenalty + crossingPenalty + overlapPenalty;

      if (stepCost < dist[nState]) {
        dist[nState] = stepCost;
        parent[nState] = state;
        const nq = queueX.length;
        queueX.push(nx);
        queueY.push(ny);
        queueDir.push(d.axis);
        queueF.push(stepCost + heuristic(nx, ny));
        pushHeap(nq);
      }
    }
  }

  if (foundState === -1) return null;

  const rev: Array<{ xG: number; yG: number }> = [];
  let cur = foundState;
  while (cur !== -1) {
    const cell = cur >> 1;
    const xG = (cell % W) + bounds.minX;
    const yG = Math.floor(cell / W) + bounds.minY;
    rev.push({ xG, yG });
    cur = parent[cur];
  }
  rev.reverse();
  return enforceOrthogonalGridPath(rev);
}

/**
 * Computes a complete KiCad-aligned schematic layout using ELK layered placement,
 * reserved visual+label+flag footprints with deterministic de-overlap separation,
 * collision-free power/global-label placement, and MST+tap A* orthogonal routing.
 */
export async function computeSchematicLayoutAsync(
  project: ProjectBoardData,
  wiringMode: SchematicWiringMode = 'auto'
): Promise<ComputedSchematic> {
  const netMap = new Map<string, NetOverlay>();
  project.nets.forEach((n) => netMap.set(n.id, n));

  const reconciledBoard = reconcilePinNetsFromTracesAndVias(
    project.components,
    project.traces || [],
    project.vias || [],
    project.nets
  );

  const usedRefs = new Set<string>();
  const allocateRef = (rawDesignator: string, fallbackPrefix = 'U'): string => {
    let base = (rawDesignator || fallbackPrefix).trim() || fallbackPrefix;
    base = base.replace(/\s+/g, '_');
    if (!usedRefs.has(base)) {
      usedRefs.add(base);
      return base;
    }
    let suffix = 2;
    while (usedRefs.has(`${base}_${suffix}`)) suffix++;
    const unique = `${base}_${suffix}`;
    usedRefs.add(unique);
    return unique;
  };

  const sortedComps = [...reconciledBoard.components].sort((a, b) => {
    const rank = (c: DetectedComponent) =>
      c.category === 'connector' ? 0 : c.category === 'ic' ? 1 : 2;
    return rank(a) - rank(b) || a.designator.localeCompare(b.designator);
  });

  const templates = sortedComps.map((comp) => {
    const kicadRef = allocateRef(comp.designator);
    return buildSymbolTemplate(comp, kicadRef, netMap);
  });

  const netConnections = new Map<
    string,
    Array<{
      compId: string;
      tplIdx: number;
      pinIdx: number;
      pin: PinDefinition;
      side: 'WEST' | 'EAST' | 'NORTH' | 'SOUTH';
    }>
  >();

  templates.forEach((tpl, tplIdx) => {
    tpl.relPins.forEach((rp, pinIdx) => {
      if (!rp.pin.netId || !netMap.has(rp.pin.netId)) return;
      const list = netConnections.get(rp.pin.netId) || [];
      list.push({
        compId: tpl.comp.id,
        tplIdx,
        pinIdx,
        pin: rp.pin,
        side: rp.side,
      });
      netConnections.set(rp.pin.netId, list);
    });
  });

  const routedNets = new Set<string>();
  const powerNets = new Map<string, 'ground' | 'power'>();
  const labelOnlyNets = new Set<string>();

  for (const [netId, conns] of netConnections.entries()) {
    const net = netMap.get(netId)!;
    const role = classifyNetRole(
      net,
      conns.map((c) => c.pin)
    );

    if (wiringMode === 'labels') {
      if (role !== 'signal') powerNets.set(netId, role);
      else labelOnlyNets.add(netId);
      continue;
    }

    if (wiringMode === 'direct_all') {
      if (conns.length >= 2 && conns.length <= 24) {
        routedNets.add(netId);
      } else if (role !== 'signal') {
        powerNets.set(netId, role);
      } else {
        labelOnlyNets.add(netId);
      }
      continue;
    }

    if (role !== 'signal') {
      powerNets.set(netId, role);
    } else if (conns.length >= 2 && conns.length <= 6) {
      routedNets.add(netId);
    } else {
      labelOnlyNets.add(netId);
    }
  }

  const wiredIndices: number[] = [];
  const unconnectedIndices: number[] = [];
  templates.forEach((tpl, idx) => {
    const hasNet = tpl.relPins.some((rp) => rp.pin.netId && netMap.has(rp.pin.netId));
    if (hasNet) wiredIndices.push(idx);
    else unconnectedIndices.push(idx);
  });

  const relReservedBoxes = templates.map((tpl) =>
    computeRelativeReservedBox(tpl, netMap, routedNets, powerNets)
  );

  const nodeOriginGrid = new Map<number, { cxG: number; cyG: number }>();

  // Step 1: ELK topological placement using full padded reserved dimensions
  if (wiredIndices.length > 0) {
    const elkChildren: ElkNode[] = wiredIndices.map((tplIdx) => {
      const tpl = templates[tplIdx];
      const rbox = relReservedBoxes[tplIdx];
      const resW = Math.max(tpl.bboxWG, rbox.x2 - rbox.x1);
      const resH = Math.max(tpl.bboxHG, rbox.y2 - rbox.y1);
      const padLeftG = -rbox.x1;
      const padTopG = -rbox.y1;

      const ports: ElkPort[] = tpl.relPins.map((rp, pinIdx) => ({
        id: `n_${tplIdx}_p_${pinIdx}`,
        x: (padLeftG + rp.localTipXG) * GRID_PX,
        y: (padTopG + rp.localTipYG) * GRID_PX,
        width: 1,
        height: 1,
        layoutOptions: {
          'elk.port.side': rp.side,
        },
      }));

      return {
        id: `node_${tplIdx}`,
        width: resW * GRID_PX,
        height: resH * GRID_PX,
        ports,
        layoutOptions: {
          'elk.portConstraints': 'FIXED_SIDE',
        },
      };
    });

    const elkEdges: ElkExtendedEdge[] = [];
    // Build a clean Minimum Spanning Tree (by component topology) per routed net so ELK places connected parts tightly
    for (const netId of routedNets) {
      const conns = netConnections.get(netId) || [];
      if (conns.length < 2) continue;

      const ordered = [...conns].sort((a, b) => {
        const rank = (c: (typeof conns)[number]) =>
          (c.side === 'EAST' ? 0 : 2) +
          (templates[c.tplIdx].kind === 'connector'
            ? 0
            : templates[c.tplIdx].kind === 'ic'
              ? 1
              : 3);
        return rank(a) - rank(b) || a.tplIdx - b.tplIdx || a.pinIdx - b.pinIdx;
      });

      for (let i = 1; i < ordered.length; i++) {
        const src = ordered[i - 1];
        const dst = ordered[i];
        elkEdges.push({
          id: `edge_${netId}_${i}`,
          sources: [`n_${src.tplIdx}_p_${src.pinIdx}`],
          targets: [`n_${dst.tplIdx}_p_${dst.pinIdx}`],
        });
      }
    }

    const graph: ElkNode = {
      id: 'schematic_root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'RIGHT',
        'elk.aspectRatio': '1.45',
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.layered.mergeEdges': 'true',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.spacing.nodeNode': String(GRID_PX * 3),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(GRID_PX * 5),
        'elk.layered.spacing.edgeEdgeBetweenLayers': String(GRID_PX),
        'elk.spacing.edgeEdge': String(GRID_PX),
        'elk.spacing.edgeNode': String(GRID_PX * 2),
        'elk.spacing.componentComponent': String(GRID_PX * 4),
        'elk.padding': `[top=${GRID_PX * 4},left=${GRID_PX * 4},bottom=${GRID_PX * 4},right=${GRID_PX * 4}]`,
      },
      children: elkChildren,
      edges: elkEdges,
    };

    try {
      const laidOut = await elk.layout(graph);
      for (const child of laidOut.children || []) {
        const tplIdx = Number(child.id.replace('node_', ''));
        const rbox = relReservedBoxes[tplIdx];
        const nodeLeftG = Math.round((child.x ?? 0) / GRID_PX) + 6;
        const nodeTopG = Math.round((child.y ?? 0) / GRID_PX) + 6;
        nodeOriginGrid.set(tplIdx, {
          cxG: nodeLeftG - rbox.x1,
          cyG: nodeTopG - rbox.y1,
        });
      }
    } catch {
      let curXG = 8;
      let curYG = 8;
      let maxRowH = 0;
      for (const tplIdx of wiredIndices) {
        const rbox = relReservedBoxes[tplIdx];
        const w = rbox.x2 - rbox.x1;
        const h = rbox.y2 - rbox.y1;
        if (curXG + w > 140) {
          curXG = 8;
          curYG += maxRowH + 4;
          maxRowH = 0;
        }
        nodeOriginGrid.set(tplIdx, {
          cxG: curXG - rbox.x1,
          cyG: curYG - rbox.y1,
        });
        curXG += w + 4;
        maxRowH = Math.max(maxRowH, h);
      }
    }

    // In 'labels' mode (zero ELK edges), ELK packs disconnected components into tall narrow columns;
    // rebalance into a crisp landscape grid if overly tall.
    if (elkEdges.length === 0 && wiredIndices.length > 3) {
      const boxes = wiredIndices.map((idx) => {
        const pos = nodeOriginGrid.get(idx)!;
        const rb = relReservedBoxes[idx];
        return { idx, w: rb.x2 - rb.x1, h: rb.y2 - rb.y1, x1: pos.cxG + rb.x1, y1: pos.cyG + rb.y1 };
      });
      const totalArea = boxes.reduce((s, b) => s + (b.w + 3) * (b.h + 3), 0);
      const targetW = Math.max(90, Math.min(220, Math.round(Math.sqrt(totalArea * 1.55))));
      let curXG = 8;
      let curYG = 8;
      let rowMaxH = 0;
      for (const item of boxes) {
        if (curXG > 8 && curXG + item.w > targetW) {
          curXG = 8;
          curYG += rowMaxH + 3;
          rowMaxH = 0;
        }
        const rb = relReservedBoxes[item.idx];
        nodeOriginGrid.set(item.idx, {
          cxG: curXG - rb.x1,
          cyG: curYG - rb.y1,
        });
        curXG += item.w + 3;
        rowMaxH = Math.max(rowMaxH, item.h);
      }
    }

    // Step 2: Deterministic Post-ELK De-Overlap Sweep guaranteeing >= 2G wire channels between all reserved boxes
    const CHANNEL_GAP_G = 2;
    const getAbsRBox = (idx: number): GridBox => {
      const pos = nodeOriginGrid.get(idx)!;
      return offsetBox(relReservedBoxes[idx], pos.cxG, pos.cyG);
    };

    for (let pass = 0; pass < 30; pass++) {
      let moved = false;
      const ordered = [...wiredIndices].sort((a, b) => {
        const ba = getAbsRBox(a);
        const bb = getAbsRBox(b);
        return ba.y1 - bb.y1 || ba.x1 - bb.x1 || a - b;
      });

      for (let i = 0; i < ordered.length; i++) {
        const idxA = ordered[i];
        const boxA = getAbsRBox(idxA);
        for (let j = i + 1; j < ordered.length; j++) {
          const idxB = ordered[j];
          const boxB = getAbsRBox(idxB);
          if (!boxesOverlap(boxA, boxB, CHANNEL_GAP_G - 0.01)) continue;

          const pushRight = Math.ceil(boxA.x2 + CHANNEL_GAP_G - boxB.x1);
          const pushDown = Math.ceil(boxA.y2 + CHANNEL_GAP_G - boxB.y1);
          const posB = nodeOriginGrid.get(idxB)!;
          if (pass > 16) {
            nodeOriginGrid.set(idxB, { cxG: posB.cxG, cyG: posB.cyG + pushDown });
          } else if (pushRight <= pushDown * 1.25) {
            nodeOriginGrid.set(idxB, { cxG: posB.cxG + pushRight, cyG: posB.cyG });
          } else {
            nodeOriginGrid.set(idxB, { cxG: posB.cxG, cyG: posB.cyG + pushDown });
          }
          moved = true;
        }
      }
      if (!moved) break;
    }

    // Normalize wired layout left/top margin >= 6G
    let minWiredXG = Infinity;
    let minWiredYG = Infinity;
    for (const idx of wiredIndices) {
      const pos = nodeOriginGrid.get(idx)!;
      const rb = offsetBox(relReservedBoxes[idx], pos.cxG, pos.cyG);
      if (rb.x1 < minWiredXG) minWiredXG = rb.x1;
      if (rb.y1 < minWiredYG) minWiredYG = rb.y1;
    }
    const shiftX = minWiredXG < 6 ? Math.ceil(6 - minWiredXG) : 0;
    const shiftY = minWiredYG < 6 ? Math.ceil(6 - minWiredYG) : 0;
    if (shiftX !== 0 || shiftY !== 0) {
      for (const idx of wiredIndices) {
        const pos = nodeOriginGrid.get(idx)!;
        nodeOriginGrid.set(idx, { cxG: pos.cxG + shiftX, cyG: pos.cyG + shiftY });
      }
    }
  }

  // Compute wired reserved extent before placing unconnected parts
  let maxWiredBottomG = 6;
  let maxWiredRightG = 90;
  for (const idx of wiredIndices) {
    const pos = nodeOriginGrid.get(idx)!;
    const rb = offsetBox(relReservedBoxes[idx], pos.cxG, pos.cyG);
    if (rb.x2 > maxWiredRightG) maxWiredRightG = rb.x2;
    if (rb.y2 > maxWiredBottomG) maxWiredBottomG = rb.y2;
  }

  // Step 3: Place unconnected components cleanly below the wired schematic using full reserved boxes
  if (unconnectedIndices.length > 0) {
    let curXG = 8;
    let curYG = wiredIndices.length > 0 ? maxWiredBottomG + 5 : 8;
    let rowMaxHG = 0;
    const targetRowMaxXG = Math.max(120, maxWiredRightG);

    for (const tplIdx of unconnectedIndices) {
      const rb = relReservedBoxes[tplIdx];
      const w = rb.x2 - rb.x1;
      const h = rb.y2 - rb.y1;
      if (curXG > 8 && curXG + w > targetRowMaxXG) {
        curXG = 8;
        curYG += Math.max(rowMaxHG, 5) + 3;
        rowMaxHG = 0;
      }
      nodeOriginGrid.set(tplIdx, {
        cxG: curXG - rb.x1,
        cyG: curYG - rb.y1,
      });
      curXG += w + 3;
      rowMaxHG = Math.max(rowMaxHG, h);
    }
  }

  // Build final placed symbols
  const placedSymbols: SchematicPlacedSymbol[] = templates.map((tpl, tplIdx) => {
    const pos = nodeOriginGrid.get(tplIdx) || { cxG: 12, cyG: 10 };
    const pins: SchematicPlacedPin[] = tpl.relPins.map((rp) => {
      const tipXG = pos.cxG + rp.localTipXG;
      const tipYG = pos.cyG + rp.localTipYG;
      const net = rp.pin.netId ? netMap.get(rp.pin.netId) ?? null : null;
      return {
        pin: rp.pin,
        tipXG,
        tipYG,
        side: rp.side,
        localTipXG: rp.localTipXG,
        localTipYG: rp.localTipYG,
        localBodyXG: rp.localBodyXG,
        localBodyYG: rp.localBodyYG,
        kicadLocalTipXMm: gridToMm(rp.localTipXG),
        kicadLocalTipYMm: gridToMm(-rp.localTipYG),
        kicadAngle: rp.kicadAngle,
        kicadLengthMm: rp.kicadLengthMm,
        net,
      };
    });

    return {
      comp: tpl.comp,
      kicadRef: tpl.kicadRef,
      kicadLibId: tpl.kicadLibId,
      kicadFootprint: tpl.kicadFootprint,
      kind: tpl.kind,
      tscircuitSymbolKey: tpl.tscircuitSymbolKey,
      cxG: pos.cxG,
      cyG: pos.cyG,
      bboxXG: pos.cxG - tpl.originInBoxXG,
      bboxYG: pos.cyG - tpl.originInBoxYG,
      bboxWG: tpl.bboxWG,
      bboxHG: tpl.bboxHG,
      bodyHalfWG: tpl.bodyHalfWG,
      bodyTopG: tpl.bodyTopG,
      bodyBotG: tpl.bodyBotG,
      originInBoxXG: tpl.originInBoxXG,
      originInBoxYG: tpl.originInBoxYG,
      pins,
    };
  });

  // Step 4: Initialize wire collector & obstacle keepout boxes (symbol cores + Ref text + Value text)
  const wires: SchematicWireSegment[] = [];
  const wireKeySet = new Set<string>();
  const pushSegment = (
    netId: string,
    x1G: number,
    y1G: number,
    x2G: number,
    y2G: number
  ) => {
    if (x1G === x2G && y1G === y2G) return;
    const forward = x1G < x2G || (x1G === x2G && y1G <= y2G);
    const key = forward
      ? `${netId}:${x1G},${y1G}->${x2G},${y2G}`
      : `${netId}:${x2G},${y2G}->${x1G},${y1G}`;
    if (wireKeySet.has(key)) return;
    wireKeySet.add(key);
    const net = netMap.get(netId);
    wires.push({
      id: `w_${wires.length + 1}`,
      netId,
      netName: net?.name || netId,
      color: net?.color || '#008400',
      x1G,
      y1G,
      x2G,
      y2G,
    });
  };

  const getOtherNetSpans = (netId: string) => {
    const otherVSpans = new Map<number, Array<[number, number]>>();
    const otherHSpans = new Map<number, Array<[number, number]>>();
    for (const w of wires) {
      if (w.netId === netId) continue;
      if (w.x1G === w.x2G) {
        const list = otherVSpans.get(w.x1G) || [];
        list.push([Math.min(w.y1G, w.y2G), Math.max(w.y1G, w.y2G)]);
        otherVSpans.set(w.x1G, list);
      } else if (w.y1G === w.y2G) {
        const list = otherHSpans.get(w.y1G) || [];
        list.push([Math.min(w.x1G, w.x2G), Math.max(w.x1G, w.x2G)]);
        otherHSpans.set(w.y1G, list);
      }
    }
    return { otherVSpans, otherHSpans };
  };

  const segmentHitsOtherNet = (
    netId: string,
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): boolean => {
    const { otherVSpans, otherHSpans } = getOtherNetSpans(netId);
    if (ax === bx) {
      const spans = otherVSpans.get(ax);
      if (!spans) return false;
      const lo = Math.min(ay, by);
      const hi = Math.max(ay, by);
      return spans.some(([a, b]) => Math.max(lo, a) <= Math.min(hi, b));
    }
    if (ay === by) {
      const spans = otherHSpans.get(ay);
      if (!spans) return false;
      const lo = Math.min(ax, bx);
      const hi = Math.max(ax, bx);
      return spans.some(([a, b]) => Math.max(lo, a) <= Math.min(hi, b));
    }
    return false;
  };

  const keepoutBoxes: GridBox[] = [];
  // Track exact non-overlapping symbol sub-boxes (core, ref, val) for power/flag collision tests
  const symbolCollisionBoxes: GridBox[] = [];
  placedSymbols.forEach((sym, idx) => {
    const rel = getRelativeSymbolBoxes(templates[idx]);
    const cBox = offsetBox(rel.coreBox, sym.cxG, sym.cyG);
    const rBox = offsetBox(rel.refBox, sym.cxG, sym.cyG);
    const vBox = offsetBox(rel.valBox, sym.cxG, sym.cyG);
    keepoutBoxes.push(cBox, rBox, vBox);
    symbolCollisionBoxes.push(cBox, rBox, vBox);
  });

  // Reserve pin-exit corridors for ALL connected pins so power symbols & flags never block neighboring pins
  const allPinExitEntries: Array<{ key: string; box: GridBox }> = [];
  const routedPinExitMap = new Map<string, Set<string>>(); // netId -> Set<'x,y'>
  placedSymbols.forEach((sym, sIdx) => {
    sym.pins.forEach((p, pIdx) => {
      if (!p.net) return;
      const out = outwardStep(p, 1);
      const exitDist = powerNets.has(p.net.id) ? 1 : 2;
      const outReserve = outwardStep(p, exitDist);
      const pinKey = `${sIdx}:${pIdx}`;
      allPinExitEntries.push({
        key: pinKey,
        box: {
          x1: Math.min(p.tipXG, outReserve.xG) - 0.25,
          y1: Math.min(p.tipYG, outReserve.yG) - 0.25,
          x2: Math.max(p.tipXG, outReserve.xG) + 0.25,
          y2: Math.max(p.tipYG, outReserve.yG) + 0.25,
        },
      });
      if (routedNets.has(p.net.id)) {
        const set = routedPinExitMap.get(p.net.id) || new Set<string>();
        set.add(`${out.xG},${out.yG}`);
        routedPinExitMap.set(p.net.id, set);
      }
    });
  });

  // Step 5: Place Power/GND symbols & Net Flags + Stubs BEFORE routing wires so all routed wires avoid them!
  const powerNodes: SchematicPowerNode[] = [];
  const netFlags: SchematicNetFlag[] = [];
  const noConnects: SchematicNoConnect[] = [];
  const placedAttachmentBoxes: GridBox[] = [];

  const isAttachmentBoxFree = (
    box: GridBox,
    stubSegs: Array<[number, number, number, number]>,
    netId: string,
    ownPinKey: string
  ): boolean => {
    for (const sb of symbolCollisionBoxes) {
      if (boxesOverlap(box, sb, 0.08)) return false;
    }
    for (const exit of allPinExitEntries) {
      if (exit.key === ownPinKey) continue;
      if (boxesOverlap(box, exit.box, 0.08)) return false;
    }
    for (const ab of placedAttachmentBoxes) {
      if (boxesOverlap(box, ab, 0.08)) return false;
    }
    for (const [ax, ay, bx, by] of stubSegs) {
      if (segmentHitsOtherNet(netId, ax, ay, bx, by)) return false;
      for (const ab of placedAttachmentBoxes) {
        if (segmentIntersectsBox(ax, ay, bx, by, ab, 0.05)) return false;
      }
      for (const exit of allPinExitEntries) {
        if (exit.key === ownPinKey) continue;
        if (segmentIntersectsBox(ax, ay, bx, by, exit.box, 0.05)) return false;
      }
      for (const sb of symbolCollisionBoxes) {
        if (segmentIntersectsBox(ax, ay, bx, by, sb, 0.05)) return false;
      }
    }
    return true;
  };

  interface AttachmentTask {
    sym: SchematicPlacedSymbol;
    sIdx: number;
    p: SchematicPlacedPin;
    pIdx: number;
    multiPinOnSide: boolean;
    preferNeg: boolean;
    distFromEdge: number;
  }

  const attachmentTasks: AttachmentTask[] = [];
  placedSymbols.forEach((sym, sIdx) => {
    const sideSpans = new Map<string, { min: number; max: number }>();
    sym.pins.forEach((p) => {
      if (!p.net) return;
      const coord = p.side === 'WEST' || p.side === 'EAST' ? p.tipYG : p.tipXG;
      const cur = sideSpans.get(p.side);
      if (!cur) sideSpans.set(p.side, { min: coord, max: coord });
      else {
        cur.min = Math.min(cur.min, coord);
        cur.max = Math.max(cur.max, coord);
      }
    });

    sym.pins.forEach((p, pIdx) => {
      if (!p.net) {
        if (sym.pins.length >= 3 || p.pin.pinType === 'nc') {
          noConnects.push({
            id: `nc_${sym.comp.id}_${p.pin.id}`,
            xG: p.tipXG,
            yG: p.tipYG,
          });
        }
        return;
      }

      const netId = p.net.id;
      if (routedNets.has(netId)) return;

      const span = sideSpans.get(p.side) || { min: 0, max: 0 };
      const multiPinOnSide = span.max > span.min;
      const coord = p.side === 'WEST' || p.side === 'EAST' ? p.tipYG : p.tipXG;
      const mid = (span.min + span.max) / 2;
      const preferNeg = coord <= mid;
      const distFromEdge = preferNeg ? coord - span.min : span.max - coord;

      attachmentTasks.push({
        sym,
        sIdx,
        p,
        pIdx,
        multiPinOnSide,
        preferNeg,
        distFromEdge,
      });
    });
  });

  // Process outermost pins on each side first so inner pins cleanly step past them
  attachmentTasks.sort((a, b) => a.distFromEdge - b.distFromEdge || a.sIdx - b.sIdx || a.pIdx - b.pIdx);

  attachmentTasks.forEach(({ sym, sIdx, p, pIdx, multiPinOnSide, preferNeg }) => {
    const netId = p.net!.id;
    const netName = p.net!.name;
    const netColor = p.net!.color;
    const ownPinKey = `${sIdx}:${pIdx}`;

    const powerRole = powerNets.get(netId);
    if (powerRole) {
      const isGround = powerRole === 'ground';
      let chosenSym = { xG: p.tipXG, yG: p.tipYG + (isGround ? 1 : -1) };
      let chosenBox = getPowerBoundingBox(chosenSym.xG, chosenSym.yG, isGround, netName, 0.25);
      let chosenSegs: Array<[number, number, number, number]> = [];

      const candidates: Array<{
        sx: number;
        sy: number;
        segs: Array<[number, number, number, number]>;
      }> = [];

      if (p.side === 'WEST' || p.side === 'EAST') {
        const dir = p.side === 'WEST' ? -1 : 1;
        const upFan = [-3, -4, -5, -6, -7, -8, -9, -10, -11, -12, -13, -14, -2];
        const downFan = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 2];

        const pushWestEastCands = (dysPrimary: number[], dysFan: number[], maxDx = 16) => {
          for (let dx = 1; dx <= maxDx; dx++) {
            for (const dy of dysPrimary) {
              const cx = p.tipXG + dir * dx;
              const cy = p.tipYG;
              const sx = cx;
              const sy = cy + dy;
              const segs: Array<[number, number, number, number]> = [[p.tipXG, p.tipYG, cx, cy]];
              if (cy !== sy) segs.push([cx, cy, sx, sy]);
              candidates.push({ sx, sy, segs });
            }
            for (const dy of dysFan) {
              const cx = p.tipXG + dir * dx;
              const cy = p.tipYG;
              const sx = cx + dir;
              const sy = cy + dy;
              candidates.push({
                sx,
                sy,
                segs: [
                  [p.tipXG, p.tipYG, cx, cy],
                  [cx, cy, cx, sy],
                  [cx, sy, sx, sy],
                ],
              });
            }
          }
        };

        if (!multiPinOnSide) {
          const sameSideDys = isGround ? [1, 2, 0, 3, 4] : [-1, -2, 0, -3, -4];
          const fanDys = isGround
            ? [-3, -4, -5, -6, -7, -8, -9, -10, 2, 3, 4, 5, 6, 7, 8, 9, 10]
            : [3, 4, 5, 6, 7, 8, 9, 10, -2, -3, -4, -5, -6, -7, -8, -9, -10];
          pushWestEastCands(sameSideDys, fanDys, 16);
        } else if (preferNeg) {
          // Top-half pins: strictly exhaust outward UP options across dx=1..16 first
          pushWestEastCands(isGround ? [0] : [-1, -2, 0, -3], upFan, 16);
          pushWestEastCands(isGround ? [1, 2, 3] : [], downFan, 12);
        } else {
          // Bottom-half pins: strictly exhaust outward DOWN options across dx=1..16 first
          pushWestEastCands(isGround ? [1, 2, 0, 3] : [0], downFan, 16);
          pushWestEastCands(isGround ? [] : [-1, -2, -3], upFan, 12);
        }
      } else {
        const dirY = p.side === 'NORTH' ? -1 : 1;
        const negDx = [0, -1, -2, -3, -4, -5, -6, -7, -8, -9, -10];
        const posDx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
        const dxPasses = !multiPinOnSide
          ? [[0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 7, -7, 8, -8]]
          : preferNeg
            ? [negDx, posDx]
            : [posDx, negDx];
        for (const dxList of dxPasses) {
          for (let dist = 1; dist <= 10; dist++) {
            for (const dx of dxList) {
              const cx = p.tipXG;
              const cy = p.tipYG + dirY * dist;
              const sx = cx + dx;
              const sy = cy;
              const segs: Array<[number, number, number, number]> = [[p.tipXG, p.tipYG, cx, cy]];
              if (cx !== sx) segs.push([cx, cy, sx, sy]);
              candidates.push({ sx, sy, segs });
            }
          }
        }
      }

      let found = false;
      for (const cand of candidates) {
        const box = getPowerBoundingBox(cand.sx, cand.sy, isGround, netName, 0.25);
        if (isAttachmentBoxFree(box, cand.segs, netId, ownPinKey)) {
          chosenSym = { xG: cand.sx, yG: cand.sy };
          chosenBox = box;
          chosenSegs = cand.segs;
          found = true;
          break;
        }
      }

      if (!found && candidates.length > 0) {
        let bestScore = Infinity;
        let bestCand = candidates[0];
        let bestBox = getPowerBoundingBox(bestCand.sx, bestCand.sy, isGround, netName, 0.25);
        for (const cand of candidates) {
          const box = getPowerBoundingBox(cand.sx, cand.sy, isGround, netName, 0.25);
          let score = 0;
          for (const sb of symbolCollisionBoxes) {
            if (boxesOverlap(box, sb, 0.08)) score += 100;
          }
          for (const exit of allPinExitEntries) {
            if (exit.key !== ownPinKey && boxesOverlap(box, exit.box, 0.08)) score += 150;
          }
          for (const ab of placedAttachmentBoxes) {
            if (boxesOverlap(box, ab, 0.08)) score += 50;
          }
          for (const [ax, ay, bx, by] of cand.segs) {
            if (segmentHitsOtherNet(netId, ax, ay, bx, by)) score += 200;
            for (const exit of allPinExitEntries) {
              if (exit.key !== ownPinKey && segmentIntersectsBox(ax, ay, bx, by, exit.box, 0.05)) score += 150;
            }
            for (const ab of placedAttachmentBoxes) {
              if (segmentIntersectsBox(ax, ay, bx, by, ab, 0.05)) score += 40;
            }
            for (const sb of symbolCollisionBoxes) {
              if (segmentIntersectsBox(ax, ay, bx, by, sb, 0.05)) score += 100;
            }
          }
          if (score < bestScore) {
            bestScore = score;
            bestCand = cand;
            bestBox = box;
          }
        }
        chosenSym = { xG: bestCand.sx, yG: bestCand.sy };
        chosenBox = bestBox;
        chosenSegs = bestCand.segs;
      }

      for (const [ax, ay, bx, by] of chosenSegs) {
        pushSegment(netId, ax, ay, bx, by);
        placedAttachmentBoxes.push({
          x1: Math.min(ax, bx) - 0.25,
          y1: Math.min(ay, by) - 0.25,
          x2: Math.max(ax, bx) + 0.25,
          y2: Math.max(ay, by) + 0.25,
        });
      }

      keepoutBoxes.push(chosenBox);
      placedAttachmentBoxes.push(chosenBox);

      powerNodes.push({
        id: `pwr_${sym.comp.id}_${p.pin.id}`,
        netId,
        name: netName,
        color: netColor,
        isGround,
        pinXG: p.tipXG,
        pinYG: p.tipYG,
        symXG: chosenSym.xG,
        symYG: chosenSym.yG,
      });
      return;
    }

    // Signal net needing Label / GlobalLabel stub
    const connsCount = (netConnections.get(netId) || []).length;
    const kind: 'label' | 'global' = connsCount >= 2 || labelOnlyNets.has(netId) ? 'global' : 'label';
    const defaultDir: SchematicNetFlag['direction'] =
      p.side === 'WEST'
        ? 'LEFT'
        : p.side === 'EAST'
          ? 'RIGHT'
          : p.side === 'NORTH'
            ? 'UP'
            : 'DOWN';

    let chosenStub = outwardStep(p, 2);
    let chosenBox = getFlagBoundingBox(chosenStub.xG, chosenStub.yG, defaultDir, netName, 0.25);
    let chosenSegs: Array<[number, number, number, number]> = [[p.tipXG, p.tipYG, chosenStub.xG, chosenStub.yG]];

    const flagCandidates: Array<{
      fx: number;
      fy: number;
      segs: Array<[number, number, number, number]>;
    }> = [];

    if (p.side === 'WEST' || p.side === 'EAST') {
      const dir = p.side === 'WEST' ? -1 : 1;
      const dyPasses = !multiPinOnSide
        ? [[0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, -6, 6]]
        : preferNeg
          ? [[0, -1, -2, -3, -4, -5, -6, -7, -8, -9, -10], [1, 2, 3, 4, 5, 6]]
          : [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [-1, -2, -3, -4, -5, -6]];
      for (const dyList of dyPasses) {
        for (let dist = 2; dist <= 16; dist++) {
          for (const dy of dyList) {
            if (dy === 0) {
              const fx = p.tipXG + dir * dist;
              const fy = p.tipYG;
              flagCandidates.push({
                fx,
                fy,
                segs: [[p.tipXG, p.tipYG, fx, fy]],
              });
            } else {
              const cx = p.tipXG + dir * Math.max(1, dist - 1);
              const cy = p.tipYG;
              const fx = p.tipXG + dir * dist;
              const fy = p.tipYG + dy;
              flagCandidates.push({
                fx,
                fy,
                segs: [
                  [p.tipXG, p.tipYG, cx, cy],
                  [cx, cy, cx, fy],
                  [cx, fy, fx, fy],
                ],
              });
            }
          }
        }
      }
    } else {
      const dirY = p.side === 'NORTH' ? -1 : 1;
      const dxPasses = !multiPinOnSide
        ? [[0, -2, 2, -4, 4, -6, 6]]
        : preferNeg
          ? [[0, -2, -4, -6, -8], [2, 4, 6]]
          : [[0, 2, 4, 6, 8], [-2, -4, -6]];
      for (const dxList of dxPasses) {
        for (let dist = 2; dist <= 10; dist++) {
          for (const dx of dxList) {
            if (dx === 0) {
              const fx = p.tipXG;
              const fy = p.tipYG + dirY * dist;
              flagCandidates.push({
                fx,
                fy,
                segs: [[p.tipXG, p.tipYG, fx, fy]],
              });
            } else {
              const cx = p.tipXG;
              const cy = p.tipYG + dirY * Math.max(1, dist - 1);
              const fx = p.tipXG + dx;
              const fy = p.tipYG + dirY * dist;
              flagCandidates.push({
                fx,
                fy,
                segs: [
                  [p.tipXG, p.tipYG, cx, cy],
                  [cx, cy, fx, cy],
                  [fx, cy, fx, fy],
                ],
              });
            }
          }
        }
      }
    }

    for (const cand of flagCandidates) {
      const box = getFlagBoundingBox(cand.fx, cand.fy, defaultDir, netName, 0.25);
      if (isAttachmentBoxFree(box, cand.segs, netId, ownPinKey)) {
        chosenStub = { xG: cand.fx, yG: cand.fy };
        chosenBox = box;
        chosenSegs = cand.segs;
        break;
      }
    }

    for (const [ax, ay, bx, by] of chosenSegs) {
      pushSegment(netId, ax, ay, bx, by);
      placedAttachmentBoxes.push({
        x1: Math.min(ax, bx) - 0.25,
        y1: Math.min(ay, by) - 0.25,
        x2: Math.max(ax, bx) + 0.25,
        y2: Math.max(ay, by) + 0.25,
      });
    }

    keepoutBoxes.push(chosenBox);
    placedAttachmentBoxes.push(chosenBox);

    netFlags.push({
      id: `flag_${sym.comp.id}_${p.pin.id}`,
      netId,
      name: netName,
      color: netColor,
      kind,
      xG: chosenStub.xG,
      yG: chosenStub.yG,
      direction: defaultDir,
    });
  });

  // Step 6: Compute routing perimeter bounds covering all symbols, attachments, and +12G outer perimeter
  let gridMinX = 2;
  let gridMinY = 2;
  let gridMaxX = 90;
  let gridMaxY = 70;
  for (const b of keepoutBoxes) {
    gridMinX = Math.min(gridMinX, Math.floor(b.x1) - 10);
    gridMinY = Math.min(gridMinY, Math.floor(b.y1) - 10);
    gridMaxX = Math.max(gridMaxX, Math.ceil(b.x2) + 12);
    gridMaxY = Math.max(gridMaxY, Math.ceil(b.y2) + 12);
  }
  gridMinX = Math.max(1, gridMinX);
  gridMinY = Math.max(1, gridMinY);
  const routeBounds = { minX: gridMinX, maxX: gridMaxX, minY: gridMinY, maxY: gridMaxY };

  // Step 7: Route signal nets via Prim's MST + existing-wire tapping A* (strict obstacle & short avoidance)
  const routedNetList = Array.from(routedNets)
    .map((netId) => {
      const pins: SchematicPlacedPin[] = [];
      for (const c of netConnections.get(netId) || []) {
        const p = placedSymbols[c.tplIdx]?.pins[c.pinIdx];
        if (p) pins.push(p);
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pins) {
        if (p.tipXG < minX) minX = p.tipXG;
        if (p.tipXG > maxX) maxX = p.tipXG;
        if (p.tipYG < minY) minY = p.tipYG;
        if (p.tipYG > maxY) maxY = p.tipYG;
      }
      const span = pins.length >= 2 ? maxX - minX + (maxY - minY) : 0;
      return { netId, pins, span };
    })
    .filter((item) => item.pins.length >= 2)
    .sort((a, b) => a.span - b.span || a.netId.localeCompare(b.netId));

  for (const { netId, pins } of routedNetList) {
    // Exclude this net's own pin exits from otherPinExits
    const otherPinExits = new Set<string>();
    for (const [otherNetId, exitSet] of routedPinExitMap.entries()) {
      if (otherNetId === netId) continue;
      for (const k of exitSet) otherPinExits.add(k);
    }

    const pinExits = pins.map((p) => ({ pin: p, out: outwardStep(p, 1) }));

    // Prim's MST order over pinExits
    const connectedIdx = new Set<number>([0]);
    const treeEdges: Array<{ fromIdx: number; toIdx: number }> = [];
    while (connectedIdx.size < pinExits.length) {
      let bestFrom = 0;
      let bestTo = 0;
      let bestDist = Infinity;
      for (const u of connectedIdx) {
        for (let v = 0; v < pinExits.length; v++) {
          if (connectedIdx.has(v)) continue;
          const d =
            Math.abs(pinExits[u].out.xG - pinExits[v].out.xG) +
            Math.abs(pinExits[u].out.yG - pinExits[v].out.yG);
          if (d < bestDist) {
            bestDist = d;
            bestFrom = u;
            bestTo = v;
          }
        }
      }
      connectedIdx.add(bestTo);
      treeEdges.push({ fromIdx: bestFrom, toIdx: bestTo });
    }

    // Track all grid points belonging to THIS net's routed tree so subsequent pins tap cleanly at T-junctions
    const netTreePoints: Array<{ xG: number; yG: number }> = [pinExits[0].out];
    const netTreePointSet = new Set<string>([`${pinExits[0].out.xG},${pinExits[0].out.yG}`]);
    const addTreePoint = (xG: number, yG: number) => {
      const k = `${xG},${yG}`;
      if (!netTreePointSet.has(k)) {
        netTreePointSet.add(k);
        netTreePoints.push({ xG, yG });
      }
    };
    const addPathPointsToTree = (pts: Array<{ xG: number; yG: number }>) => {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (a.xG === b.xG) {
          const step = a.yG <= b.yG ? 1 : -1;
          for (let y = a.yG; step > 0 ? y <= b.yG : y >= b.yG; y += step) {
            addTreePoint(a.xG, y);
          }
        } else if (a.yG === b.yG) {
          const step = a.xG <= b.xG ? 1 : -1;
          for (let x = a.xG; step > 0 ? x <= b.xG : x >= b.xG; x += step) {
            addTreePoint(x, a.yG);
          }
        }
      }
    };

    // Commit root pin's 1G stub
    pushSegment(
      netId,
      pinExits[0].pin.tipXG,
      pinExits[0].pin.tipYG,
      pinExits[0].out.xG,
      pinExits[0].out.yG
    );

    const { otherVSpans, otherHSpans } = getOtherNetSpans(netId);

    for (const edge of treeEdges) {
      const targetPin = pinExits[edge.toIdx].pin;
      const targetOut = pinExits[edge.toIdx].out;

      // Commit target pin's 1G stub
      pushSegment(netId, targetPin.tipXG, targetPin.tipYG, targetOut.xG, targetOut.yG);

      // Route from targetOut -> nearest point on netTreePoints
      let innerPath = findObstacleFreeOrthogonalPath({
        start: targetOut,
        goals: netTreePoints,
        goalSet: netTreePointSet,
        keepoutBoxes,
        bounds: routeBounds,
        otherVSpans,
        otherHSpans,
        otherPinExits,
        allowOtherNetOverlap: false,
      });

      if (!innerPath) {
        innerPath = findObstacleFreeOrthogonalPath({
          start: targetOut,
          goals: netTreePoints,
          goalSet: netTreePointSet,
          keepoutBoxes,
          bounds: routeBounds,
          otherVSpans,
          otherHSpans,
          otherPinExits,
          allowOtherNetOverlap: true,
        });
      }

      if (!innerPath) {
        const fallbackGoal = pinExits[edge.fromIdx].out;
        const midX = Math.round((targetOut.xG + fallbackGoal.xG) / 2);
        innerPath = enforceOrthogonalGridPath([
          targetOut,
          { xG: midX, yG: targetOut.yG },
          { xG: midX, yG: fallbackGoal.yG },
          fallbackGoal,
        ]);
      }

      for (let i = 0; i < innerPath.length - 1; i++) {
        pushSegment(
          netId,
          innerPath[i].xG,
          innerPath[i].yG,
          innerPath[i + 1].xG,
          innerPath[i + 1].yG
        );
      }
      addPathPointsToTree(innerPath);
    }
  }

  // Merge contiguous / overlapping collinear segments of the SAME net cleanly
  const mergedWires: SchematicWireSegment[] = [];
  const wiresGrouped = new Map<string, SchematicWireSegment[]>();
  for (const w of wires) {
    const arr = wiresGrouped.get(w.netId) || [];
    arr.push(w);
    wiresGrouped.set(w.netId, arr);
  }
  for (const [netId, segs] of wiresGrouped.entries()) {
    const net = netMap.get(netId);
    const vMap = new Map<number, Array<[number, number]>>();
    const hMap = new Map<number, Array<[number, number]>>();
    for (const s of segs) {
      if (s.x1G === s.x2G) {
        const list = vMap.get(s.x1G) || [];
        list.push([Math.min(s.y1G, s.y2G), Math.max(s.y1G, s.y2G)]);
        vMap.set(s.x1G, list);
      } else if (s.y1G === s.y2G) {
        const list = hMap.get(s.y1G) || [];
        list.push([Math.min(s.x1G, s.x2G), Math.max(s.x1G, s.x2G)]);
        hMap.set(s.y1G, list);
      }
    }
    const mergeSpans = (spans: Array<[number, number]>): Array<[number, number]> => {
      if (spans.length === 0) return [];
      const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const out: Array<[number, number]> = [sorted[0]];
      for (let i = 1; i < sorted.length; i++) {
        const prev = out[out.length - 1];
        const curr = sorted[i];
        if (curr[0] <= prev[1]) {
          prev[1] = Math.max(prev[1], curr[1]);
        } else {
          out.push(curr);
        }
      }
      return out;
    };
    for (const [x, spans] of vMap.entries()) {
      for (const [y1, y2] of mergeSpans(spans)) {
        if (y1 === y2) continue;
        mergedWires.push({
          id: `w_${mergedWires.length + 1}`,
          netId,
          netName: net?.name || netId,
          color: net?.color || '#008400',
          x1G: x,
          y1G: y1,
          x2G: x,
          y2G: y2,
        });
      }
    }
    for (const [y, spans] of hMap.entries()) {
      for (const [x1, x2] of mergeSpans(spans)) {
        if (x1 === x2) continue;
        mergedWires.push({
          id: `w_${mergedWires.length + 1}`,
          netId,
          netName: net?.name || netId,
          color: net?.color || '#008400',
          x1G: x1,
          y1G: y,
          x2G: x2,
          y2G: y,
        });
      }
    }
  }

  // Compute authentic T-junctions & >=3-way branch junctions per net
  const junctions: SchematicJunctionPoint[] = [];
  const junctionKeys = new Set<string>();
  const mergedByNet = new Map<string, SchematicWireSegment[]>();
  mergedWires.forEach((w) => {
    const arr = mergedByNet.get(w.netId) || [];
    arr.push(w);
    mergedByNet.set(w.netId, arr);
  });

  for (const [netId, segs] of mergedByNet.entries()) {
    const degreeMap = new Map<string, { xG: number; yG: number; count: number }>();
    const bump = (xG: number, yG: number) => {
      const k = `${xG},${yG}`;
      const existing = degreeMap.get(k);
      if (existing) existing.count++;
      else degreeMap.set(k, { xG, yG, count: 1 });
    };
    segs.forEach((s) => {
      bump(s.x1G, s.y1G);
      bump(s.x2G, s.y2G);
    });

    const netColor = netMap.get(netId)?.color || '#840084';

    for (const [k, info] of degreeMap.entries()) {
      const isT = segs.some((s) => pointOnSegmentInterior(info.xG, info.yG, s));
      if (info.count >= 3 || isT) {
        const jk = `${netId}:${k}`;
        if (!junctionKeys.has(jk)) {
          junctionKeys.add(jk);
          junctions.push({
            id: `junc_${junctions.length + 1}`,
            netId,
            color: netColor,
            xG: info.xG,
            yG: info.yG,
          });
        }
      }
    }
  }

  // Step 8: Determine final sheet bounds cleanly, ensuring ZERO collisions with the KiCad Title Block
  const allContentBoxes: GridBox[] = [...keepoutBoxes];
  let maxXG = 70;
  let maxYG = 50;
  for (const b of keepoutBoxes) {
    maxXG = Math.max(maxXG, Math.ceil(b.x2) + 4);
    maxYG = Math.max(maxYG, Math.ceil(b.y2) + 4);
  }
  for (const w of mergedWires) {
    maxXG = Math.max(maxXG, w.x1G + 4, w.x2G + 4);
    maxYG = Math.max(maxYG, w.y1G + 4, w.y2G + 4);
    allContentBoxes.push({
      x1: Math.min(w.x1G, w.x2G),
      y1: Math.min(w.y1G, w.y2G),
      x2: Math.max(w.x1G, w.x2G),
      y2: Math.max(w.y1G, w.y2G),
    });
  }

  const { paperName, sheetWG, sheetHG } = choosePaperSize(allContentBoxes, maxXG, maxYG);

  return {
    projectName: project.projectName || 'TraceLens Project',
    wiringMode,
    paperName,
    sheetWG,
    sheetHG,
    symbols: placedSymbols,
    powerNodes,
    wires: mergedWires,
    junctions,
    netFlags,
    noConnects,
    metrics: {
      symbolCount: placedSymbols.length,
      routedNetCount: routedNets.size,
      powerPinCount: powerNodes.length,
      wireSegmentCount: mergedWires.length,
      junctionCount: junctions.length,
      flagCount: netFlags.length,
    },
  };
}

/** Convenience accessor for `schematic-symbols` converted to centered SVG coordinates */
export function getTscircuitSymbolSvgData(symbolKey: string | null) {
  if (!symbolKey) return null;
  const raw = (tscircuitSymbols as Record<string, any>)[symbolKey];
  if (!raw || !Array.isArray(raw.primitives)) return null;
  return raw as {
    primitives: Array<
      | { type: 'path'; points: Array<{ x: number; y: number }>; fill?: boolean; closed?: boolean }
      | { type: 'circle'; x: number; y: number; radius: number; fill?: boolean }
      | { type: 'box'; x: number; y: number; width: number; height: number }
      | { type: 'text'; text: string; x: number; y: number }
    >;
    center: { x: number; y: number };
    ports: Array<{ x: number; y: number; labels: string[] }>;
    size: { width: number; height: number };
  };
}
