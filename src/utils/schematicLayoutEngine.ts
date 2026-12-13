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
  const ortho: Array<{ xG: number; yG: number }> = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const prev = ortho[ortho.length - 1];
    const curr = { xG: Math.round(pts[i].xG), yG: Math.round(pts[i].yG) };
    if (prev.xG === curr.xG && prev.yG === curr.yG) continue;
    if (prev.xG !== curr.xG && prev.yG !== curr.yG) {
      ortho.push({ xG: curr.xG, yG: prev.yG });
    }
    ortho.push(curr);
  }
  // Remove collinear intermediate points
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

function choosePaperSize(maxXG: number, maxYG: number): {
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
  for (const p of papers) {
    if (maxXG <= p.sheetWG - 8 && maxYG <= p.sheetHG - 16) {
      return p;
    }
  }
  return {
    paperName: 'A1',
    sheetWG: Math.max(331, maxXG + 12),
    sheetHG: Math.max(234, maxYG + 24),
  };
}

function outwardStep(pin: SchematicPlacedPin, dist = 1): { xG: number; yG: number } {
  if (pin.side === 'EAST') return { xG: pin.tipXG + dist, yG: pin.tipYG };
  if (pin.side === 'WEST') return { xG: pin.tipXG - dist, yG: pin.tipYG };
  if (pin.side === 'NORTH') return { xG: pin.tipXG, yG: pin.tipYG - dist };
  return { xG: pin.tipXG, yG: pin.tipYG + dist };
}

interface GridBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function segmentHitsAnyBox(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  boxes: GridBox[]
): boolean {
  const minX = Math.min(ax, bx);
  const maxX = Math.max(ax, bx);
  const minY = Math.min(ay, by);
  const maxY = Math.max(ay, by);
  for (const box of boxes) {
    if (ax === bx) {
      // Vertical segment
      if (ax >= box.x1 && ax <= box.x2 && maxY >= box.y1 && minY <= box.y2) {
        return true;
      }
    } else if (ay === by) {
      // Horizontal segment
      if (ay >= box.y1 && ay <= box.y2 && maxX >= box.x1 && minX <= box.x2) {
        return true;
      }
    }
  }
  return false;
}

function findObstacleFreeOrthogonalPath(
  start: { xG: number; yG: number },
  goal: { xG: number; yG: number },
  boxes: GridBox[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
  otherVSpans: Map<number, Array<[number, number]>>,
  otherHSpans: Map<number, Array<[number, number]>>
): Array<{ xG: number; yG: number }> {
  if (start.xG === goal.xG && start.yG === goal.yG) return [start];

  const isBlocked = (x: number, y: number): boolean => {
    if (x === start.xG && y === start.yG) return false;
    if (x === goal.xG && y === goal.yG) return false;
    for (const b of boxes) {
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

  // Minimum-bend Dijkstra over integer schematic grid
  const W = bounds.maxX - bounds.minX + 1;
  const H = bounds.maxY - bounds.minY + 1;
  const totalStates = W * H * 2;
  if (W <= 0 || H <= 0 || totalStates > 120000) {
    const midX = Math.round((start.xG + goal.xG) / 2);
    return enforceOrthogonalGridPath([
      start,
      { xG: midX, yG: start.yG },
      { xG: midX, yG: goal.yG },
      goal,
    ]);
  }

  const INF = 1e9;
  const dist = new Int32Array(totalStates).fill(INF);
  const parent = new Int32Array(totalStates).fill(-1);
  const visited = new Uint8Array(totalStates);

  const encode = (x: number, y: number, dir: number) =>
    ((y - bounds.minY) * W + (x - bounds.minX)) * 2 + dir;

  const queueX: number[] = [];
  const queueY: number[] = [];
  const queueDir: number[] = [];
  const queueCost: number[] = [];

  for (const d of [0, 1]) {
    const idx = encode(start.xG, start.yG, d);
    dist[idx] = 0;
    queueX.push(start.xG);
    queueY.push(start.yG);
    queueDir.push(d);
    queueCost.push(0);
  }

  const heap: number[] = [0, 1];
  const pushHeap = (nodeIdx: number) => {
    heap.push(nodeIdx);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (queueCost[heap[p]] <= queueCost[heap[i]]) break;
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
        if (l < heap.length && queueCost[heap[l]] < queueCost[heap[best]]) best = l;
        if (r < heap.length && queueCost[heap[r]] < queueCost[heap[best]]) best = r;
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

    if (cx === goal.xG && cy === goal.yG) {
      foundState = state;
      break;
    }

    const baseCost = dist[state];
    for (const d of dirs) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < bounds.minX || nx > bounds.maxX || ny < bounds.minY || ny > bounds.maxY) continue;
      if (isBlocked(nx, ny)) continue;
      const nState = encode(nx, ny, d.axis);
      if (visited[nState]) continue;
      const overlapPenalty = overlapsOtherEdge(cx, cy, nx, ny) ? 5000 : 0;
      const stepCost = baseCost + 1 + (d.axis === cDir ? 0 : 15) + overlapPenalty;
      if (stepCost < dist[nState]) {
        dist[nState] = stepCost;
        parent[nState] = state;
        const nq = queueX.length;
        queueX.push(nx);
        queueY.push(ny);
        queueDir.push(d.axis);
        queueCost.push(stepCost);
        pushHeap(nq);
      }
    }
  }

  if (foundState === -1) {
    const midX = Math.round((start.xG + goal.xG) / 2);
    return enforceOrthogonalGridPath([
      start,
      { xG: midX, yG: start.yG },
      { xG: midX, yG: goal.yG },
      goal,
    ]);
  }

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
 * Computes a complete KiCad-aligned schematic layout using ELK layered orthogonal routing,
 * standard IEEE/IEC `schematic-symbols`, power/ground decomposition, and automatic T-junction detection.
 */
export async function computeSchematicLayoutAsync(
  project: ProjectBoardData,
  wiringMode: SchematicWiringMode = 'auto'
): Promise<ComputedSchematic> {
  const netMap = new Map<string, NetOverlay>();
  project.nets.forEach((n) => netMap.set(n.id, n));

  // Reconcile pin nets against physical copper trace endpoints and vias (top/bottom cross-layer)
  const reconciledBoard = reconcilePinNetsFromTracesAndVias(
    project.components,
    project.traces || [],
    project.vias || [],
    project.nets
  );

  // Deduplicate KiCad Reference designators deterministically while preserving display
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

  // Sort deterministically: connectors/inputs -> ICs -> passives
  const sortedComps = [...reconciledBoard.components].sort((a, b) => {
    const rank = (c: DetectedComponent) =>
      c.category === 'connector' ? 0 : c.category === 'ic' ? 1 : 2;
    return rank(a) - rank(b) || a.designator.localeCompare(b.designator);
  });

  const templates = sortedComps.map((comp) => {
    const kicadRef = allocateRef(comp.designator);
    return buildSymbolTemplate(comp, kicadRef, netMap);
  });

  // Map every netId to connected pin entries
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

  // Classify each net's routing strategy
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

    // 'auto' mode: Power/GND -> real power symbols, <=6 pin signal nets -> ELK orthogonal wires, >6 or 1 pin -> Global Labels
    if (role !== 'signal') {
      powerNets.set(netId, role);
    } else if (conns.length >= 2 && conns.length <= 6) {
      routedNets.add(netId);
    } else {
      labelOnlyNets.add(netId);
    }
  }

  // Partition components into wired (any connected pin) vs unconnected
  const wiredIndices: number[] = [];
  const unconnectedIndices: number[] = [];
  templates.forEach((tpl, idx) => {
    const hasNet = tpl.relPins.some((rp) => rp.pin.netId && netMap.has(rp.pin.netId));
    if (hasNet) wiredIndices.push(idx);
    else unconnectedIndices.push(idx);
  });

  // Build ELK graph for wired components
  const nodeOriginGrid = new Map<number, { cxG: number; cyG: number }>();
  const routedEdgePaths: Array<{
    netId: string;
    srcTplIdx: number;
    srcPinIdx: number;
    dstTplIdx: number;
    dstPinIdx: number;
    rawBendsPx: Array<{ x: number; y: number }>;
  }> = [];

  if (wiredIndices.length > 0) {
    const elkChildren: ElkNode[] = wiredIndices.map((tplIdx) => {
      const tpl = templates[tplIdx];
      const wPx = tpl.bboxWG * GRID_PX;
      const hPx = tpl.bboxHG * GRID_PX;

      const ports: ElkPort[] = tpl.relPins.map((rp, pinIdx) => ({
        id: `n_${tplIdx}_p_${pinIdx}`,
        x: (tpl.originInBoxXG + rp.localTipXG) * GRID_PX,
        y: (tpl.originInBoxYG + rp.localTipYG) * GRID_PX,
        width: 1,
        height: 1,
        layoutOptions: {
          'elk.port.side': rp.side,
        },
      }));

      return {
        id: `node_${tplIdx}`,
        width: wPx,
        height: hPx,
        ports,
        layoutOptions: {
          'elk.portConstraints': 'FIXED_POS',
        },
      };
    });

    const elkEdges: ElkExtendedEdge[] = [];
    const edgeMeta = new Map<
      string,
      { netId: string; srcTplIdx: number; srcPinIdx: number; dstTplIdx: number; dstPinIdx: number }
    >();

    // For routed nets, build a clean star/chain connecting pins so ELK routes orthogonal branches
    for (const netId of routedNets) {
      const conns = netConnections.get(netId) || [];
      if (conns.length < 2) continue;
      // Pick anchor: prefer connector EAST output or IC EAST output, else passive EAST
      const ordered = [...conns].sort((a, b) => {
        const score = (c: (typeof conns)[number]) =>
          (c.side === 'EAST' ? 0 : 2) +
          (templates[c.tplIdx].kind === 'connector'
            ? 0
            : templates[c.tplIdx].kind === 'ic'
              ? 1
              : 3);
        return score(a) - score(b);
      });
      const anchor = ordered[0];
      for (let i = 1; i < ordered.length; i++) {
        const target = ordered[i];
        const edgeId = `edge_${netId}_${i}`;
        elkEdges.push({
          id: edgeId,
          sources: [`n_${anchor.tplIdx}_p_${anchor.pinIdx}`],
          targets: [`n_${target.tplIdx}_p_${target.pinIdx}`],
        });
        edgeMeta.set(edgeId, {
          netId,
          srcTplIdx: anchor.tplIdx,
          srcPinIdx: anchor.pinIdx,
          dstTplIdx: target.tplIdx,
          dstPinIdx: target.pinIdx,
        });
      }
    }

    const graph: ElkNode = {
      id: 'schematic_root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'RIGHT',
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.layered.mergeEdges': 'true',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.spacing.nodeNode': String(GRID_PX * 4),
        'elk.layered.spacing.nodeNodeBetweenLayers': String(GRID_PX * 6),
        'elk.layered.spacing.edgeEdgeBetweenLayers': String(GRID_PX),
        'elk.spacing.edgeEdge': String(GRID_PX),
        'elk.spacing.edgeNode': String(GRID_PX * 2),
        'elk.spacing.componentComponent': String(GRID_PX * 4),
        'elk.padding': `[top=${GRID_PX * 3},left=${GRID_PX * 4},bottom=${GRID_PX * 3},right=${GRID_PX * 4}]`,
      },
      children: elkChildren,
      edges: elkEdges,
    };

    try {
      const laidOut = await elk.layout(graph);
      for (const child of laidOut.children || []) {
        const tplIdx = Number(child.id.replace('node_', ''));
        const tpl = templates[tplIdx];
        const nodeLeftG = Math.round((child.x ?? 0) / GRID_PX) + 4;
        const nodeTopG = Math.round((child.y ?? 0) / GRID_PX) + 4;
        nodeOriginGrid.set(tplIdx, {
          cxG: nodeLeftG + tpl.originInBoxXG,
          cyG: nodeTopG + tpl.originInBoxYG,
        });
      }

      for (const edge of laidOut.edges || []) {
        const meta = edgeMeta.get(edge.id);
        if (!meta) continue;
        const pts: Array<{ x: number; y: number }> = [];
        for (const sec of edge.sections || []) {
          if (sec.startPoint) pts.push(sec.startPoint);
          if (sec.bendPoints) pts.push(...sec.bendPoints);
          if (sec.endPoint) pts.push(sec.endPoint);
        }
        routedEdgePaths.push({
          ...meta,
          rawBendsPx: pts,
        });
      }
    } catch {
      // Deterministic grid fallback if ELK fails
      let curXG = 10;
      let curYG = 10;
      let maxRowH = 0;
      for (const tplIdx of wiredIndices) {
        const tpl = templates[tplIdx];
        if (curXG + tpl.bboxWG > 140) {
          curXG = 10;
          curYG += maxRowH + 8;
          maxRowH = 0;
        }
        nodeOriginGrid.set(tplIdx, {
          cxG: curXG + tpl.originInBoxXG,
          cyG: curYG + tpl.originInBoxYG,
        });
        curXG += tpl.bboxWG + 10;
        maxRowH = Math.max(maxRowH, tpl.bboxHG);
      }
    }
  }

  // Compute bounding extent of wired schematic area
  let maxWiredBottomG = 6;
  let maxWiredRightG = 60;
  for (const [tplIdx, pos] of nodeOriginGrid.entries()) {
    const tpl = templates[tplIdx];
    const rightG = pos.cxG - tpl.originInBoxXG + tpl.bboxWG;
    const botG = pos.cyG - tpl.originInBoxYG + tpl.bboxHG;
    if (rightG > maxWiredRightG) maxWiredRightG = rightG;
    if (botG > maxWiredBottomG) maxWiredBottomG = botG;
  }

  // Place unconnected components cleanly in tidy rows below the wired schematic
  if (unconnectedIndices.length > 0) {
    let curXG = 10;
    let curYG = wiredIndices.length > 0 ? maxWiredBottomG + 8 : 8;
    let rowMaxHG = 0;
    const targetRowMaxXG = Math.max(125, maxWiredRightG);

    for (const tplIdx of unconnectedIndices) {
      const tpl = templates[tplIdx];
      if (curXG + tpl.bboxWG + 4 > targetRowMaxXG) {
        curXG = 10;
        curYG += Math.max(rowMaxHG, 6) + 4;
        rowMaxHG = 0;
      }

      nodeOriginGrid.set(tplIdx, {
        cxG: curXG + tpl.originInBoxXG,
        cyG: curYG + tpl.originInBoxYG,
      });
      curXG += tpl.bboxWG + 6;
      rowMaxHG = Math.max(rowMaxHG, tpl.bboxHG);
    }
  }

  // Build final placed symbols with absolute grid coordinates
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
        // KiCad symbol-local coordinate space uses Y-up relative to symbol origin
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

  // Build keepout boxes covering every symbol body + pin column so wires never overlap graphics or sibling pins
  const keepoutBoxes: GridBox[] = placedSymbols.map((s) => ({
    x1: s.bboxXG,
    y1: s.bboxYG,
    x2: s.bboxXG + s.bboxWG,
    y2: s.bboxYG + s.bboxHG,
  }));

  let gridMinX = 2;
  let gridMinY = 2;
  let gridMaxX = 80;
  let gridMaxY = 60;
  for (const s of placedSymbols) {
    gridMinX = Math.min(gridMinX, s.bboxXG - 6);
    gridMinY = Math.min(gridMinY, s.bboxYG - 6);
    gridMaxX = Math.max(gridMaxX, s.bboxXG + s.bboxWG + 10);
    gridMaxY = Math.max(gridMaxY, s.bboxYG + s.bboxHG + 10);
  }
  gridMinX = Math.max(1, gridMinX);
  gridMinY = Math.max(1, gridMinY);
  const routeBounds = { minX: gridMinX, maxX: gridMaxX, minY: gridMinY, maxY: gridMaxY };

  // Build orthogonal wire segments from ELK sections (snapped strictly to pin exit stubs & clear of boxes/other nets)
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
    // Canonical undirected key so duplicate overlapping stubs are merged cleanly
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

  const pathHasOtherNetOverlap = (
    pts: Array<{ xG: number; yG: number }>,
    otherVSpans: Map<number, Array<[number, number]>>,
    otherHSpans: Map<number, Array<[number, number]>>
  ): boolean => {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a.xG === b.xG) {
        const spans = otherVSpans.get(a.xG);
        if (spans) {
          const lo = Math.min(a.yG, b.yG);
          const hi = Math.max(a.yG, b.yG);
          if (spans.some(([s0, s1]) => Math.max(lo, s0) <= Math.min(hi, s1))) return true;
        }
      } else if (a.yG === b.yG) {
        const spans = otherHSpans.get(a.yG);
        if (spans) {
          const lo = Math.min(a.xG, b.xG);
          const hi = Math.max(a.xG, b.xG);
          if (spans.some(([s0, s1]) => Math.max(lo, s0) <= Math.min(hi, s1))) return true;
        }
      }
    }
    return false;
  };

  const commitPinToPinRoute = (
    netId: string,
    srcPin: SchematicPlacedPin,
    dstPin: SchematicPlacedPin,
    rawBendsPx: Array<{ x: number; y: number }>
  ) => {
    const srcStart = { xG: srcPin.tipXG, yG: srcPin.tipYG };
    const dstEnd = { xG: dstPin.tipXG, yG: dstPin.tipYG };
    const sOut = outwardStep(srcPin, 1);
    const dOut = outwardStep(dstPin, 1);
    const { otherVSpans, otherHSpans } = getOtherNetSpans(netId);

    const rawMidBendsG =
      rawBendsPx.length > 2
        ? rawBendsPx.slice(1, -1).map((b) => ({
            xG: Math.round(b.x / GRID_PX) + 4,
            yG: Math.round(b.y / GRID_PX) + 4,
          }))
        : [];

    // Filter out any ELK bends that pull backwards behind sOut / dOut into pin stubs
    const validMidBends = rawMidBendsG.filter((b) => {
      if (srcPin.side === 'EAST' && b.xG < sOut.xG && b.yG === srcPin.tipYG) return false;
      if (srcPin.side === 'WEST' && b.xG > sOut.xG && b.yG === srcPin.tipYG) return false;
      if (dstPin.side === 'EAST' && b.xG < dOut.xG && b.yG === dstPin.tipYG) return false;
      if (dstPin.side === 'WEST' && b.xG > dOut.xG && b.yG === dstPin.tipYG) return false;
      return true;
    });

    const candidateMid = enforceOrthogonalGridPath([sOut, ...validMidBends, dOut]);
    let needsDetour = pathHasOtherNetOverlap(
      enforceOrthogonalGridPath([srcStart, ...candidateMid, dstEnd]),
      otherVSpans,
      otherHSpans
    );
    if (!needsDetour) {
      for (let i = 0; i < candidateMid.length - 1; i++) {
        if (
          segmentHitsAnyBox(
            candidateMid[i].xG,
            candidateMid[i].yG,
            candidateMid[i + 1].xG,
            candidateMid[i + 1].yG,
            keepoutBoxes
          )
        ) {
          needsDetour = true;
          break;
        }
      }
    }

    const innerRoute = needsDetour
      ? findObstacleFreeOrthogonalPath(
          sOut,
          dOut,
          keepoutBoxes,
          routeBounds,
          otherVSpans,
          otherHSpans
        )
      : candidateMid;

    const fullPts = enforceOrthogonalGridPath([srcStart, ...innerRoute, dstEnd]);
    for (let i = 0; i < fullPts.length - 1; i++) {
      pushSegment(netId, fullPts[i].xG, fullPts[i].yG, fullPts[i + 1].xG, fullPts[i + 1].yG);
    }
  };

  for (const edge of routedEdgePaths) {
    const srcPin = placedSymbols[edge.srcTplIdx]?.pins[edge.srcPinIdx];
    const dstPin = placedSymbols[edge.dstTplIdx]?.pins[edge.dstPinIdx];
    if (!srcPin || !dstPin) continue;
    commitPinToPinRoute(edge.netId, srcPin, dstPin, edge.rawBendsPx);
  }

  // Fallback orthogonal routing for any routed net edge ELK skipped (e.g. if ELK fallback used)
  for (const netId of routedNets) {
    const conns = netConnections.get(netId) || [];
    if (conns.length < 2) continue;
    const alreadyHasWire = wires.some((w) => w.netId === netId);
    if (alreadyHasWire) continue;

    const p0 = placedSymbols[conns[0].tplIdx]?.pins[conns[0].pinIdx];
    if (!p0) continue;
    for (let i = 1; i < conns.length; i++) {
      const pi = placedSymbols[conns[i].tplIdx]?.pins[conns[i].pinIdx];
      if (!pi) continue;
      commitPinToPinRoute(netId, p0, pi, []);
    }
  }

  // Build Power / Ground Symbols & Net Flags + Stubs
  const powerNodes: SchematicPowerNode[] = [];
  const netFlags: SchematicNetFlag[] = [];
  const noConnects: SchematicNoConnect[] = [];

  for (const sym of placedSymbols) {
    for (const p of sym.pins) {
      if (!p.net) {
        // Put KiCad NoConnect (x) on unused IC/connector pins or explicit 'nc' pins
        if (sym.pins.length >= 3 || p.pin.pinType === 'nc') {
          noConnects.push({
            id: `nc_${sym.comp.id}_${p.pin.id}`,
            xG: p.tipXG,
            yG: p.tipYG,
          });
        }
        continue;
      }

      const netId = p.net.id;
      if (routedNets.has(netId)) continue;

      const powerRole = powerNets.get(netId);
      if (powerRole) {
        const isGround = powerRole === 'ground';
        // Place stub out horizontally 1 grid if WEST/EAST, then vertically 1 grid down (GND) or up (VCC)
        let cornerXG = p.tipXG;
        let cornerYG = p.tipYG;
        let symXG = p.tipXG;
        let symYG = p.tipYG;

        if (p.side === 'WEST') {
          cornerXG = p.tipXG - 1;
          symXG = cornerXG;
          symYG = isGround ? cornerYG + 1 : cornerYG - 1;
        } else if (p.side === 'EAST') {
          cornerXG = p.tipXG + 1;
          symXG = cornerXG;
          symYG = isGround ? cornerYG + 1 : cornerYG - 1;
        } else if (p.side === 'NORTH') {
          symYG = p.tipYG - 1;
        } else {
          symYG = p.tipYG + 1;
        }

        if (cornerXG !== p.tipXG || cornerYG !== p.tipYG) {
          pushSegment(netId, p.tipXG, p.tipYG, cornerXG, cornerYG);
        }
        pushSegment(netId, cornerXG, cornerYG, symXG, symYG);

        powerNodes.push({
          id: `pwr_${sym.comp.id}_${p.pin.id}`,
          netId,
          name: p.net.name,
          color: p.net.color,
          isGround,
          pinXG: p.tipXG,
          pinYG: p.tipYG,
          symXG,
          symYG,
        });
        continue;
      }

      // Signal net needing Label / GlobalLabel stub
      const connsCount = (netConnections.get(netId) || []).length;
      const kind: 'label' | 'global' = connsCount >= 2 || labelOnlyNets.has(netId) ? 'global' : 'label';
      let stubXG = p.tipXG;
      let stubYG = p.tipYG;
      let direction: SchematicNetFlag['direction'] = 'RIGHT';

      if (p.side === 'WEST') {
        stubXG = p.tipXG - 2;
        direction = 'LEFT';
      } else if (p.side === 'EAST') {
        stubXG = p.tipXG + 2;
        direction = 'RIGHT';
      } else if (p.side === 'NORTH') {
        stubYG = p.tipYG - 2;
        direction = 'UP';
      } else {
        stubYG = p.tipYG + 2;
        direction = 'DOWN';
      }

      pushSegment(netId, p.tipXG, p.tipYG, stubXG, stubYG);
      netFlags.push({
        id: `flag_${sym.comp.id}_${p.pin.id}`,
        netId,
        name: p.net.name,
        color: p.net.color,
        kind,
        xG: stubXG,
        yG: stubYG,
        direction,
      });
    }
  }

  // Compute authentic T-junctions & >=3-way branch junctions for each net
  const junctions: SchematicJunctionPoint[] = [];
  const junctionKeys = new Set<string>();
  const wiresByNet = new Map<string, SchematicWireSegment[]>();
  wires.forEach((w) => {
    const arr = wiresByNet.get(w.netId) || [];
    arr.push(w);
    wiresByNet.set(w.netId, arr);
  });

  for (const [netId, segs] of wiresByNet.entries()) {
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

    // Any node with >= 3 connected segment ends OR endpoint landing strictly inside another segment gets a Junction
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

  // Determine final sheet bounds cleanly
  let maxXG = 80;
  let maxYG = 60;
  placedSymbols.forEach((s) => {
    maxXG = Math.max(maxXG, s.bboxXG + s.bboxWG + 8);
    maxYG = Math.max(maxYG, s.bboxYG + s.bboxHG + 10);
  });
  wires.forEach((w) => {
    maxXG = Math.max(maxXG, w.x1G + 6, w.x2G + 6);
    maxYG = Math.max(maxYG, w.y1G + 8, w.y2G + 8);
  });
  netFlags.forEach((f) => {
    maxXG = Math.max(maxXG, f.xG + 8);
    maxYG = Math.max(maxYG, f.yG + 8);
  });

  const { paperName, sheetWG, sheetHG } = choosePaperSize(maxXG, maxYG);

  return {
    projectName: project.projectName || 'TraceLens Project',
    wiringMode,
    paperName,
    sheetWG,
    sheetHG,
    symbols: placedSymbols,
    powerNodes,
    wires,
    junctions,
    netFlags,
    noConnects,
    metrics: {
      symbolCount: placedSymbols.length,
      routedNetCount: routedNets.size,
      powerPinCount: powerNodes.length,
      wireSegmentCount: wires.length,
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
