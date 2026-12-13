import {
  GlobalLabel,
  Junction,
  KicadSch,
  Label,
  LibSymbols,
  NoConnect,
  Paper,
  Pts,
  SchematicSymbol,
  SheetInstances,
  SheetInstancesRootPage,
  SheetInstancesRootPath,
  Stroke,
  SymbolArc,
  SymbolArcEnd,
  SymbolArcFill,
  SymbolArcMid,
  SymbolArcStart,
  SymbolCircle,
  SymbolCircleCenter,
  SymbolCircleFill,
  SymbolCircleRadius,
  SymbolInstancePath,
  SymbolInstanceReference,
  SymbolInstanceUnit,
  SymbolInstances,
  SymbolInstancesProject,
  SymbolLibId,
  SymbolPin,
  SymbolPinName,
  SymbolPinNames,
  SymbolPinNumber,
  SymbolPinNumbers,
  SymbolPolyline,
  SymbolPolylineFill,
  SymbolPower,
  SymbolProperty,
  SymbolRectangle,
  SymbolRectangleEnd,
  SymbolRectangleFill,
  SymbolRectangleStart,
  TextEffects,
  TextEffectsFont,
  TextEffectsFontSize,
  TextEffectsJustify,
  TitleBlock,
  TitleBlockComment,
  Wire,
  Xy,
} from 'kicadts';
import {
  BoardSide,
  CopperZone,
  DEFAULT_VIA_DIAMETER,
  DetectedComponent,
  NetOverlay,
  Point2D,
  ProjectBoardData,
  TraceSegment,
  ViaPoint,
} from '../types/pcb';
import {
  layoutPinsAroundBbox,
  normalizeCategory,
  normalizePinType,
  reconcileCopperZonesWithViasAndPins,
  reconcilePinNetsFromTracesAndVias,
  syncThroughHolePinVias,
} from './componentGeometry';
import {
  ComputedSchematic,
  SchematicPlacedSymbol,
  SchematicWiringMode,
  computeSchematicLayoutAsync,
  gridToMm,
} from './schematicLayoutEngine';

function makeUuid(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (n: number, len: number) =>
    ((n >>> 0).toString(16).padStart(8, '0') + 'a4b9c8d7e6f5').slice(0, len);
  const h1 = hex(hash, 8);
  const h2 = hex(hash * 31, 4);
  const h3 = '4' + hex(hash * 17, 3);
  const h4 = '8' + hex(hash * 53, 3);
  const h5 = hex(hash * 97, 8) + hex(hash * 13, 4);
  return `${h1}-${h2}-${h3}-${h4}-${h5}`;
}

function makeStroke(width = 0.254, type: 'default' | 'solid' = 'default'): Stroke {
  const s = new Stroke();
  s.width = width;
  s.type = type;
  return s;
}

function makeEffects(opts?: {
  size?: number;
  justifyH?: 'left' | 'right';
  justifyV?: 'top' | 'bottom';
  hidden?: boolean;
}): TextEffects {
  const sz = opts?.size ?? 1.27;
  const font = new TextEffectsFont();
  font.size = new TextEffectsFontSize(sz, sz);
  const eff = new TextEffects({ font, hiddenText: opts?.hidden });
  if (opts?.justifyH || opts?.justifyV) {
    eff.justify = new TextEffectsJustify({
      horizontal: opts.justifyH,
      vertical: opts.justifyV,
    });
  }
  return eff;
}

function makePoly(
  pts: Array<[number, number]>,
  fillType: 'none' | 'outline' | 'background' = 'none',
  width = 0.254
): SymbolPolyline {
  const fill = new SymbolPolylineFill();
  fill.type = fillType;
  return new SymbolPolyline({
    points: new Pts(pts.map(([x, y]) => new Xy(x, y))),
    stroke: makeStroke(width),
    fill,
  });
}

function makeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  fillType: 'none' | 'outline' | 'background' = 'background',
  width = 0.254
): SymbolRectangle {
  const r = new SymbolRectangle();
  (r as any)._sxStart = new SymbolRectangleStart(x1, y1);
  (r as any)._sxEnd = new SymbolRectangleEnd(x2, y2);
  (r as any)._sxStroke = makeStroke(width);
  const fill = new SymbolRectangleFill();
  fill.type = fillType;
  (r as any)._sxFill = fill;
  return r;
}

function makeCircle(
  cx: number,
  cy: number,
  radius: number,
  fillType: 'none' | 'outline' | 'background' = 'none',
  width = 0.254
): SymbolCircle {
  const c = new SymbolCircle();
  (c as any)._sxCenter = new SymbolCircleCenter(cx, cy);
  (c as any)._sxRadius = new SymbolCircleRadius(radius);
  (c as any)._sxStroke = makeStroke(width);
  const fill = new SymbolCircleFill();
  fill.type = fillType;
  (c as any)._sxFill = fill;
  return c;
}

function makeArc(
  sx: number,
  sy: number,
  mx: number,
  my: number,
  ex: number,
  ey: number,
  width = 0.254
): SymbolArc {
  const a = new SymbolArc();
  (a as any)._sxStart = new SymbolArcStart(sx, sy);
  (a as any)._sxMid = new SymbolArcMid(mx, my);
  (a as any)._sxEnd = new SymbolArcEnd(ex, ey);
  (a as any)._sxStroke = makeStroke(width);
  const fill = new SymbolArcFill();
  fill.type = 'none';
  (a as any)._sxFill = fill;
  return a;
}

type KiCadPinType =
  | 'input'
  | 'output'
  | 'bidirectional'
  | 'tri_state'
  | 'passive'
  | 'free'
  | 'unspecified'
  | 'power_in'
  | 'power_out'
  | 'open_collector'
  | 'open_emitter'
  | 'no_connect';

function mapPinElectricalType(t: string): KiCadPinType {
  switch (t) {
    case 'power_in':
      return 'power_in';
    case 'power_out':
      return 'power_out';
    case 'input':
      return 'input';
    case 'output':
      return 'output';
    case 'nc':
      return 'no_connect';
    case 'passive':
      return 'passive';
    default:
      return 'bidirectional';
  }
}

function makeLibPin(params: {
  x: number;
  y: number;
  angle: 0 | 90 | 180 | 270;
  length: number;
  name: string;
  number: string;
  eType: KiCadPinType;
  hidden?: boolean;
}): SymbolPin {
  const p = new SymbolPin();
  p.pinElectricalType = params.eType;
  p.pinGraphicStyle = 'line';
  p.at = [params.x, params.y, params.angle];
  p.length = params.length;
  (p as any)._sxName = new SymbolPinName({
    value: params.name,
    effects: makeEffects({ size: 1.016 }),
  });
  (p as any)._sxNumber = new SymbolPinNumber({
    value: params.number,
    effects: makeEffects({ size: 1.016 }),
  });
  if (params.hidden) {
    p.hidden = true;
  }
  return p;
}

function buildLibSymbolFromPlaced(placed: SchematicPlacedSymbol): SchematicSymbol {
  const libId = placed.kicadLibId;
  const shortName = libId.includes(':') ? libId.split(':')[1] : libId;

  const pinNumbers = new SymbolPinNumbers();
  if (placed.pins.length <= 2) pinNumbers.hide = true;
  const pinNames = new SymbolPinNames();
  pinNames.offset = placed.pins.length <= 2 ? 0 : 0.762;
  if (placed.pins.length <= 2 && placed.kind !== 'connector') {
    pinNames.hide = true;
  }

  let polylines: SymbolPolyline[] = [];
  let rectangles: SymbolRectangle[] = [];
  let circles: SymbolCircle[] = [];
  let arcs: SymbolArc[] = [];
  let kicadPins: SymbolPin[] = [];

  if (placed.kind === 'resistor') {
    polylines = [
      makePoly([
        [-5.08, 0],
        [-3.048, 0],
        [-2.54, 1.016],
        [-1.524, -1.016],
        [-0.508, 1.016],
        [0.508, -1.016],
        [1.524, 1.016],
        [2.54, -1.016],
        [3.048, 0],
        [5.08, 0],
      ]),
    ];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '~', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '~', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'capacitor') {
    polylines = [
      makePoly([[-5.08, 0], [-0.762, 0]]),
      makePoly([[0.762, 0], [5.08, 0]]),
      makePoly([[-0.762, 2.286], [-0.762, -2.286]], 'none', 0.406),
      makePoly([[0.762, 2.286], [0.762, -2.286]], 'none', 0.406),
    ];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '~', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '~', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'capacitor_pol') {
    polylines = [
      makePoly([[-5.08, 0], [-0.762, 0]]),
      makePoly([[0.762, 0], [5.08, 0]]),
      makePoly([[-0.762, 2.286], [-0.762, -2.286]], 'none', 0.406),
      makePoly([[-2.286, 1.524], [-1.27, 1.524]], 'none', 0.203),
      makePoly([[-1.778, 2.032], [-1.778, 1.016]], 'none', 0.203),
    ];
    arcs = [makeArc(1.27, 2.286, 0.508, 0, 1.27, -2.286, 0.406)];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '+', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '-', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'inductor') {
    polylines = [
      makePoly([[-5.08, 0], [-4.064, 0]]),
      makePoly([[4.064, 0], [5.08, 0]]),
    ];
    arcs = [
      makeArc(-4.064, 0, -3.048, 1.016, -2.032, 0),
      makeArc(-2.032, 0, -1.016, 1.016, 0, 0),
      makeArc(0, 0, 1.016, 1.016, 2.032, 0),
      makeArc(2.032, 0, 3.048, 1.016, 4.064, 0),
    ];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '1', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '2', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'diode' || placed.kind === 'led') {
    polylines = [
      makePoly([[-5.08, 0], [-1.27, 0]]),
      makePoly([[1.27, 0], [5.08, 0]]),
      makePoly([[-1.27, 1.27], [-1.27, -1.27], [1.27, 0], [-1.27, 1.27]], 'outline'),
      makePoly([[1.27, 1.27], [1.27, -1.27]], 'none', 0.35),
    ];
    if (placed.kind === 'led') {
      polylines.push(
        makePoly([[-0.254, 1.778], [1.016, 3.048]]),
        makePoly([[1.016, 3.048], [0.254, 3.048], [1.016, 2.286], [1.016, 3.048]], 'outline'),
        makePoly([[0.762, 1.27], [2.032, 2.54]]),
        makePoly([[2.032, 2.54], [1.27, 2.54], [2.032, 1.778], [2.032, 2.54]], 'outline')
      );
    }
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: 'A', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: 'K', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'crystal') {
    polylines = [
      makePoly([[-5.08, 0], [-2.032, 0]]),
      makePoly([[2.032, 0], [5.08, 0]]),
      makePoly([[-2.032, 1.778], [-2.032, -1.778]], 'none', 0.3048),
      makePoly([[2.032, 1.778], [2.032, -1.778]], 'none', 0.3048),
    ];
    rectangles = [makeRect(-1.016, 1.778, 1.016, -1.778, 'none', 0.254)];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '1', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '2', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'switch') {
    polylines = [
      makePoly([[-5.08, 0], [-2.54, 0]]),
      makePoly([[2.54, 0], [5.08, 0]]),
      makePoly([[-2.032, 0.254], [2.032, 1.778]], 'none', 0.3048),
    ];
    circles = [makeCircle(-2.286, 0, 0.35), makeCircle(2.286, 0, 0.35)];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '1', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '2', number: '2', eType: 'passive' }),
    ];
  } else if (placed.kind === 'fuse') {
    rectangles = [makeRect(-2.54, 1.016, 2.54, -1.016, 'none', 0.254)];
    polylines = [makePoly([[-5.08, 0], [5.08, 0]])];
    kicadPins = [
      makeLibPin({ x: -7.62, y: 0, angle: 0, length: 2.54, name: '~', number: '1', eType: 'passive' }),
      makeLibPin({ x: 7.62, y: 0, angle: 180, length: 2.54, name: '~', number: '2', eType: 'passive' }),
    ];
  } else if (
    placed.kind === 'transistor_npn' ||
    placed.kind === 'transistor_pnp' ||
    placed.kind === 'mosfet_n'
  ) {
    circles = [makeCircle(0.254, 0, 2.794, 'background')];
    polylines = [
      makePoly([[-5.08, 0], [-1.016, 0]]),
      makePoly([[-1.016, 1.778], [-1.016, -1.778]], 'none', 0.508),
      makePoly([[-1.016, 0.762], [2.54, 2.54], [2.54, 5.08]]),
      makePoly([[-1.016, -0.762], [2.54, -2.54], [2.54, -5.08]]),
    ];
    kicadPins = [
      makeLibPin({
        x: -7.62,
        y: 0,
        angle: 0,
        length: 2.54,
        name: placed.kind === 'mosfet_n' ? 'G' : 'B',
        number: placed.pins[0]?.pin.pinNumber || '1',
        eType: 'input',
      }),
      makeLibPin({
        x: 2.54,
        y: 7.62,
        angle: 270,
        length: 2.54,
        name: placed.kind === 'mosfet_n' ? 'D' : 'C',
        number: placed.pins[1]?.pin.pinNumber || '2',
        eType: 'passive',
      }),
      makeLibPin({
        x: 2.54,
        y: -7.62,
        angle: 90,
        length: 2.54,
        name: placed.kind === 'mosfet_n' ? 'S' : 'E',
        number: placed.pins[2]?.pin.pinNumber || '3',
        eType: 'passive',
      }),
    ];
  } else {
    // Connector or IC rectangular box matching exact ELK layout grid bounds
    const halfW = gridToMm(placed.bodyHalfWG);
    const topY = gridToMm(-placed.bodyTopG);
    const botY = gridToMm(-placed.bodyBotG);
    rectangles = [makeRect(-halfW, topY, halfW, botY, 'background', 0.254)];
    if (placed.kind === 'connector') {
      placed.pins.forEach((p) => {
        const py = gridToMm(-p.localTipYG);
        rectangles.push(makeRect(halfW - 1.524, py + 0.508, halfW, py - 0.508, 'none', 0.203));
      });
    }
    kicadPins = placed.pins.map((p) =>
      makeLibPin({
        x: p.kicadLocalTipXMm,
        y: p.kicadLocalTipYMm,
        angle: p.kicadAngle,
        length: p.kicadLengthMm,
        name: p.pin.pinName || p.pin.pinNumber,
        number: p.pin.pinNumber,
        eType: mapPinElectricalType(p.pin.pinType),
      })
    );
  }

  const refPrefix = (placed.kicadRef.match(/^[A-Za-z]+/)?.[0] || 'U').toUpperCase();
  const bodyTopY = gridToMm(-placed.bodyTopG);
  const bodyBotY = gridToMm(-placed.bodyBotG);

  return new SchematicSymbol({
    libraryId: libId,
    pinNumbers,
    pinNames,
    inBom: true,
    onBoard: true,
    properties: [
      new SymbolProperty({
        key: 'Reference',
        value: refPrefix,
        id: 0,
        at: [0, bodyTopY + 1.524, 0],
        effects: makeEffects({ size: 1.27 }),
      }),
      new SymbolProperty({
        key: 'Value',
        value: placed.comp.partNumber || shortName,
        id: 1,
        at: [0, bodyBotY - 1.524, 0],
        effects: makeEffects({ size: 1.27 }),
      }),
    ],
    subSymbols: [
      new SchematicSymbol({
        libraryId: `${shortName}_0_1`,
        polylines,
        rectangles,
        circles,
        arcs,
      }),
      new SchematicSymbol({
        libraryId: `${shortName}_1_1`,
        pins: kicadPins,
      }),
    ],
  });
}

function buildPowerLibSymbol(libId: string, name: string, isGround: boolean): SchematicSymbol {
  const shortName = libId.includes(':') ? libId.split(':')[1] : libId;
  const pinNumbers = new SymbolPinNumbers();
  pinNumbers.hide = true;
  const pinNames = new SymbolPinNames();
  pinNames.hide = true;

  const polylines = isGround
    ? [
        makePoly([[0, 0], [0, -1.27]]),
        makePoly([[-1.27, -1.27], [1.27, -1.27]]),
        makePoly([[-0.762, -2.032], [0.762, -2.032]]),
        makePoly([[-0.254, -2.794], [0.254, -2.794]]),
      ]
    : [
        makePoly([[0, 0], [0, 1.27]]),
        makePoly([[-0.762, 1.27], [0, 2.54], [0.762, 1.27]]),
      ];

  const sym = new SchematicSymbol({
    libraryId: libId,
    pinNumbers,
    pinNames,
    inBom: true,
    onBoard: true,
    properties: [
      new SymbolProperty({
        key: 'Reference',
        value: '#PWR',
        id: 0,
        at: [0, isGround ? -3.81 : 3.81, 0],
        hidden: true,
        effects: makeEffects({ size: 1.27, hidden: true }),
      }),
      new SymbolProperty({
        key: 'Value',
        value: name,
        id: 1,
        at: [0, isGround ? -4.064 : 3.556, 0],
        effects: makeEffects({ size: 1.27 }),
      }),
    ],
    subSymbols: [
      new SchematicSymbol({
        libraryId: `${shortName}_0_1`,
        polylines,
      }),
      new SchematicSymbol({
        libraryId: `${shortName}_1_1`,
        pins: [
          makeLibPin({
            x: 0,
            y: 0,
            angle: isGround ? 270 : 90,
            length: 0,
            name: name,
            number: '1',
            eType: 'power_in',
            hidden: true,
          }),
        ],
      }),
    ],
  });
  sym._sxPower = new SymbolPower('global');
  return sym;
}

/**
 * Generates a valid, ELK-routed KiCad 8/9 S-expression schematic file (.kicad_sch)
 * using the `kicadts` AST toolkit so components, standard IEEE symbols, wires, junctions,
 * power symbols, and net labels match the interactive Schematic View 1:1.
 */
export async function generateKiCadSchematic(
  project: ProjectBoardData,
  precomputed?: ComputedSchematic,
  wiringMode: SchematicWiringMode = 'auto'
): Promise<string> {
  const layout = precomputed ?? (await computeSchematicLayoutAsync(project, wiringMode));
  const rootUuid = makeUuid(`root_${project.projectName || 'tracelens'}`);
  const projKey = project.projectName || 'TraceLensProject';

  const libSymbolMap = new Map<string, SchematicSymbol>();
  const placedSymbolNodes: SchematicSymbol[] = [];

  for (const sym of layout.symbols) {
    if (!libSymbolMap.has(sym.kicadLibId)) {
      libSymbolMap.set(sym.kicadLibId, buildLibSymbolFromPlaced(sym));
    }

    const symXMm = gridToMm(sym.cxG);
    const symYMm = gridToMm(sym.cyG);
    const symUuid = makeUuid(`sym_${sym.comp.id}_${sym.kicadRef}`);
    const bodyTopOffMm = gridToMm(sym.bodyTopG);
    const bodyBotOffMm = gridToMm(sym.bodyBotG);

    const symInstances = new SymbolInstances();
    const projInst = new SymbolInstancesProject(projKey);
    const pathInst = new SymbolInstancePath(`/${rootUuid}`);
    pathInst.reference = sym.kicadRef;
    pathInst.unit = 1;
    projInst.paths = [pathInst];
    symInstances.projects = [projInst];

    const inst = new SchematicSymbol({
      libraryId: new SymbolLibId(sym.kicadLibId) as any,
      at: [symXMm, symYMm, 0],
      unit: 1,
      inBom: true,
      onBoard: true,
      dnp: false,
      fieldsAutoplaced: true,
      uuid: symUuid,
      properties: [
        new SymbolProperty({
          key: 'Reference',
          value: sym.kicadRef,
          id: 0,
          at: [symXMm, Number((symYMm + bodyTopOffMm - 1.524).toFixed(2)), 0],
          effects: makeEffects({ size: 1.27 }),
        }),
        new SymbolProperty({
          key: 'Value',
          value: sym.comp.partNumber || sym.kicadRef,
          id: 1,
          at: [symXMm, Number((symYMm + bodyBotOffMm + 1.524).toFixed(2)), 0],
          effects: makeEffects({ size: 1.27 }),
        }),
        new SymbolProperty({
          key: 'Footprint',
          value: sym.kicadFootprint,
          id: 2,
          at: [symXMm, symYMm, 0],
          hidden: true,
          effects: makeEffects({ size: 1.27, hidden: true }),
        }),
        new SymbolProperty({
          key: 'Datasheet',
          value: '~',
          id: 3,
          at: [symXMm, symYMm, 0],
          hidden: true,
          effects: makeEffects({ size: 1.27, hidden: true }),
        }),
      ],
      pins: sym.pins.map((p, idx) => {
        const sp = new SymbolPin();
        sp.numberString = p.pin.pinNumber || String(idx + 1);
        (sp as any)._sxNumber = new SymbolPinNumber({
          value: p.pin.pinNumber || String(idx + 1),
        });
        sp.uuid = makeUuid(`${symUuid}_p_${idx}`);
        return sp;
      }),
      instances: symInstances,
    });
    // Ensure _sxLibId is serialized cleanly even if constructor accepts string|SymbolLibId
    (inst as any)._sxLibId = new SymbolLibId(sym.kicadLibId);
    placedSymbolNodes.push(inst);
  }

  // Power / GND symbol instances
  layout.powerNodes.forEach((pn, idx) => {
    const cleanName = pn.name.replace(/[^A-Za-z0-9_+.-]/g, '_') || (pn.isGround ? 'GND' : 'VCC');
    const libId = pn.isGround ? 'power:GND' : `power:${cleanName}`;
    if (!libSymbolMap.has(libId)) {
      libSymbolMap.set(libId, buildPowerLibSymbol(libId, pn.name, pn.isGround));
    }

    const pxMm = gridToMm(pn.symXG);
    const pyMm = gridToMm(pn.symYG);
    const pwrRef = `#PWR${String(idx + 1).padStart(3, '0')}`;
    const pwrUuid = makeUuid(`pwr_${pn.id}`);

    const symInstances = new SymbolInstances();
    const projInst = new SymbolInstancesProject(projKey);
    const pathInst = new SymbolInstancePath(`/${rootUuid}`);
    pathInst.reference = pwrRef;
    pathInst.unit = 1;
    projInst.paths = [pathInst];
    symInstances.projects = [projInst];

    const inst = new SchematicSymbol({
      at: [pxMm, pyMm, 0],
      unit: 1,
      inBom: true,
      onBoard: true,
      dnp: false,
      fieldsAutoplaced: true,
      uuid: pwrUuid,
      properties: [
        new SymbolProperty({
          key: 'Reference',
          value: pwrRef,
          id: 0,
          at: [pxMm, Number((pyMm + (pn.isGround ? 3.81 : -3.81)).toFixed(2)), 0],
          hidden: true,
          effects: makeEffects({ size: 1.27, hidden: true }),
        }),
        new SymbolProperty({
          key: 'Value',
          value: pn.name,
          id: 1,
          at: [pxMm, Number((pyMm + (pn.isGround ? 4.064 : -3.556)).toFixed(2)), 0],
          effects: makeEffects({ size: 1.27 }),
        }),
      ],
      pins: [
        (() => {
          const sp = new SymbolPin();
          (sp as any)._sxNumber = new SymbolPinNumber({ value: '1' });
          sp.uuid = makeUuid(`${pwrUuid}_p1`);
          return sp;
        })(),
      ],
      instances: symInstances,
    });
    (inst as any)._sxLibId = new SymbolLibId(libId);
    placedSymbolNodes.push(inst);
  });

  const wireNodes = layout.wires.map(
    (w) =>
      new Wire({
        points: new Pts([
          new Xy(gridToMm(w.x1G), gridToMm(w.y1G)),
          new Xy(gridToMm(w.x2G), gridToMm(w.y2G)),
        ]),
        stroke: makeStroke(0, 'default'),
        uuid: makeUuid(w.id),
      })
  );

  const junctionNodes = layout.junctions.map(
    (j) =>
      new Junction({
        at: [gridToMm(j.xG), gridToMm(j.yG)],
        diameter: 0,
        uuid: makeUuid(j.id),
      })
  );

  const labelNodes: Label[] = [];
  const globalLabelNodes: GlobalLabel[] = [];
  for (const f of layout.netFlags) {
    const xMm = gridToMm(f.xG);
    const yMm = gridToMm(f.yG);
    const angle =
      f.direction === 'LEFT'
        ? 180
        : f.direction === 'UP'
          ? 90
          : f.direction === 'DOWN'
            ? 270
            : 0;
    const justifyH = f.direction === 'LEFT' ? 'right' : 'left';
    const eff = makeEffects({ size: 1.016, justifyH });

    if (f.kind === 'global') {
      globalLabelNodes.push(
        new GlobalLabel({
          value: f.name,
          shape: 'bidirectional',
          at: [xMm, yMm, angle],
          fieldsAutoplaced: true,
          effects: eff,
          uuid: makeUuid(f.id),
        })
      );
    } else {
      labelNodes.push(
        new Label({
          value: f.name,
          at: [xMm, yMm, angle],
          fieldsAutoplaced: true,
          effects: eff,
          uuid: makeUuid(f.id),
        })
      );
    }
  }

  const noConnectNodes = layout.noConnects.map(
    (nc) =>
      new NoConnect({
        at: [gridToMm(nc.xG), gridToMm(nc.yG)],
        uuid: makeUuid(nc.id),
      })
  );

  const paper = new Paper();
  paper.size = layout.paperName;

  const libSymbols = new LibSymbols();
  libSymbols.symbols = Array.from(libSymbolMap.values());

  const sheetInstances = new SheetInstances();
  const rootPath = new SheetInstancesRootPath();
  rootPath.value = '/';
  rootPath.pages = [new SheetInstancesRootPage('1')];
  sheetInstances.paths = [rootPath];

  const sch = new KicadSch({
    version: 20231120,
    generator: 'eeschema',
    generatorVersion: '8.0',
    uuid: rootUuid,
    paper,
    titleBlock: new TitleBlock({
      title: project.projectName || 'TraceLens Reconstructed Schematic',
      date: new Date().toISOString().slice(0, 10),
      rev: '1.0',
      comments: [new TitleBlockComment(1, 'Generated by TraceLens AI with ELK & kicadts')],
    }),
    libSymbols,
    wires: wireNodes,
    junctions: junctionNodes,
    noConnects: noConnectNodes,
    labels: labelNodes,
    globalLabels: globalLabelNodes,
    symbols: placedSymbolNodes,
    sheetInstances,
  });

  return sch.getString();
}

export function generateNetlistJson(project: ProjectBoardData): string {
  const netNameById = new Map<string, string>();
  project.nets.forEach((n) => netNameById.set(n.id, n.name));

  const netlist = {
    version: 2,
    project: project.projectName,
    exportedAt: new Date().toISOString(),
    boardWidth: project.boardWidth,
    boardHeight: project.boardHeight,
    components: project.components.map((c) => ({
      id: c.id,
      designator: c.designator,
      partNumber: c.partNumber,
      package: c.package,
      category: c.category,
      side: c.side,
      topMarking: c.topMarking,
      datasheetSummary: c.datasheetSummary,
      confidence: c.confidence,
      bbox: c.bbox,
      labelOffset: c.labelOffset,
      visible: c.visible,
      pins: c.pins.map((p) => ({
        id: p.id,
        pinNumber: p.pinNumber,
        pinName: p.pinName,
        pinType: p.pinType,
        net: p.netId ? netNameById.get(p.netId) ?? null : null,
        x: p.x,
        y: p.y,
        isThroughHole: p.isThroughHole,
      })),
    })),
    nets: project.nets.map((n) => ({
      id: n.id,
      name: n.name,
      color: n.color,
      visible: n.visible,
      description: n.description,
      connections: project.components.flatMap((c) =>
        c.pins
          .filter((p) => p.netId === n.id)
          .map((p) => `${c.designator}.${p.pinNumber} (${p.pinName})`)
      ),
      traceSegments: project.traces.filter((t) => t.netId === n.id).length,
      vias: project.vias.filter((v) => v.netId === n.id).length,
      zones: (project.zones ?? []).filter((z) => z.netId === n.id).length,
    })),
    traces: project.traces.map((t) => ({
      id: t.id,
      net: netNameById.get(t.netId) ?? null,
      netId: t.netId,
      side: t.side,
      width: t.width,
      points: t.points,
      startPinId: t.startPinId,
      endPinId: t.endPinId,
    })),
    vias: project.vias.map((v) => ({
      id: v.id,
      net: netNameById.get(v.netId) ?? null,
      netId: v.netId,
      x: v.x,
      y: v.y,
      diameter: v.diameter,
      label: v.label,
      visible: v.visible,
      isThroughHolePin: v.isThroughHolePin,
      componentId: v.componentId,
      pinId: v.pinId,
    })),
    zones: (project.zones ?? []).map((z) => ({
      id: z.id,
      net: netNameById.get(z.netId) ?? null,
      netId: z.netId,
      side: z.side,
      points: z.points,
      holes: z.holes,
      excludedPinIds: z.excludedPinIds,
      excludedViaIds: z.excludedViaIds,
      detectMode: z.detectMode,
      label: z.label,
      visible: z.visible,
    })),
  };
  return JSON.stringify(netlist, null, 2);
}

const IMPORT_NET_PALETTE = [
  '#06B6D4',
  '#F59E0B',
  '#10B981',
  '#F43F5E',
  '#8B5CF6',
  '#3B82F6',
  '#EC4899',
  '#84CC16',
  '#F97316',
  '#14B8A6',
];

export interface ImportedNetlistSummary {
  nextBoard: ProjectBoardData;
  stats: {
    netsAdded: number;
    netsMatched: number;
    componentsUpdated: number;
    componentsAdded: number;
    tracesImported: number;
    viasImported: number;
    zonesImported: number;
    hadExactPositions: boolean;
  };
}

/**
 * Parses a saved TraceLens Netlist JSON file (v1 or v2) and merges nets,
 * component pin assignments/geometry, wire traces, and vias onto the current board.
 */
export function parseAndMergeNetlistJson(
  rawText: string,
  currentBoard: ProjectBoardData
): ImportedNetlistSummary {
  let parsed: any;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(
      `Invalid netlist JSON: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Netlist JSON must be an object.');
  }
  const hasNets = Array.isArray(parsed.nets);
  const hasComponents = Array.isArray(parsed.components);
  const hasTraces = Array.isArray(parsed.traces);
  if (!hasNets && !hasComponents && !hasTraces) {
    throw new Error('File does not contain valid nets, components, or traces.');
  }

  const hasParsedDims =
    typeof parsed.boardWidth === 'number' &&
    parsed.boardWidth > 0 &&
    typeof parsed.boardHeight === 'number' &&
    parsed.boardHeight > 0;
  const adoptImportedDims = !currentBoard.topImageUrl && hasParsedDims;
  const targetBoardWidth = adoptImportedDims ? parsed.boardWidth : currentBoard.boardWidth;
  const targetBoardHeight = adoptImportedDims ? parsed.boardHeight : currentBoard.boardHeight;

  const impW = hasParsedDims ? parsed.boardWidth : targetBoardWidth;
  const impH = hasParsedDims ? parsed.boardHeight : targetBoardHeight;
  const scaleX = targetBoardWidth / impW;
  const scaleY = targetBoardHeight / impH;
  const now = Date.now();

  const nextNets: NetOverlay[] = [...currentBoard.nets];
  const netByNameKey = new Map<string, NetOverlay>();
  const netByOldId = new Map<string, NetOverlay>();
  for (const n of nextNets) {
    netByNameKey.set(n.name.trim().toUpperCase(), n);
    netByOldId.set(n.id, n);
  }

  let netsAdded = 0;
  let netsMatched = 0;

  const ensureNet = (
    rawName: string | null | undefined,
    preferredColor?: string,
    preferredVisible?: boolean,
    preferredDescription?: string,
    oldId?: string
  ): NetOverlay | null => {
    const cleaned = (rawName || '').trim();
    if (!cleaned) {
      if (oldId && netByOldId.has(oldId)) return netByOldId.get(oldId)!;
      return null;
    }
    const key = cleaned.toUpperCase();
    const existing = netByNameKey.get(key);
    if (existing) {
      netsMatched++;
      if (oldId) netByOldId.set(oldId, existing);
      return existing;
    }
    const color =
      typeof preferredColor === 'string' && preferredColor.startsWith('#')
        ? preferredColor
        : IMPORT_NET_PALETTE[nextNets.length % IMPORT_NET_PALETTE.length];
    const created: NetOverlay = {
      id:
        oldId && !nextNets.some((n) => n.id === oldId)
          ? oldId
          : `net_imp_${now}_${nextNets.length + 1}`,
      name: cleaned,
      color,
      visible: preferredVisible !== false,
      description: preferredDescription,
    };
    nextNets.push(created);
    netByNameKey.set(key, created);
    if (oldId) netByOldId.set(oldId, created);
    netsAdded++;
    return created;
  };

  if (hasNets) {
    for (const rawNet of parsed.nets) {
      if (!rawNet || typeof rawNet !== 'object') continue;
      ensureNet(
        rawNet.name,
        rawNet.color,
        rawNet.visible,
        rawNet.description,
        typeof rawNet.id === 'string' ? rawNet.id : undefined
      );
    }
  }

  const nextComponents: DetectedComponent[] = currentBoard.components.map((c) => ({
    ...c,
    bbox: { ...c.bbox },
    pins: c.pins.map((p) => ({ ...p })),
  }));
  const updatedCompIds = new Set<string>();
  let componentsUpdated = 0;
  let componentsAdded = 0;

  const pinIdRemap = new Map<string, string>();

  let componentsWithBbox = 0;

  if (hasComponents) {
    let fallbackIndex = 0;
    for (const rawComp of parsed.components) {
      if (!rawComp || typeof rawComp !== 'object') continue;
      const designator = String(rawComp.designator || `U${nextComponents.length + 1}`).trim();
      const side: BoardSide = rawComp.side === 'bottom' ? 'bottom' : 'top';

      // Ensure all pin nets exist first
      const rawPins: any[] = Array.isArray(rawComp.pins) ? rawComp.pins : [];
      for (const rp of rawPins) {
        if (rp && typeof rp.net === 'string' && rp.net.trim()) {
          ensureNet(rp.net);
        }
      }

      const rawId = typeof rawComp.id === 'string' ? rawComp.id : null;
      const rawMarking = typeof rawComp.topMarking === 'string' ? rawComp.topMarking.trim() : '';
      const rawPart = typeof rawComp.partNumber === 'string' ? rawComp.partNumber.trim() : '';

      let existingIdx = rawId
        ? nextComponents.findIndex((c) => !updatedCompIds.has(c.id) && c.id === rawId)
        : -1;
      if (existingIdx === -1) {
        const candidates = nextComponents
          .map((c, idx) => ({ c, idx }))
          .filter(
            ({ c }) =>
              !updatedCompIds.has(c.id) &&
              c.designator.trim().toUpperCase() === designator.toUpperCase() &&
              c.side === side
          );
        if (candidates.length === 1) {
          existingIdx = candidates[0].idx;
        } else if (candidates.length > 1) {
          const exactMatch = candidates.find(
            ({ c }) =>
              (rawMarking && c.topMarking.trim() === rawMarking) ||
              (rawPart && c.partNumber.trim() === rawPart && c.pins.length === rawPins.length)
          );
          existingIdx = (exactMatch ?? candidates[0]).idx;
        }
      }

      const hasBbox =
        rawComp.bbox &&
        typeof rawComp.bbox.x === 'number' &&
        typeof rawComp.bbox.y === 'number' &&
        typeof rawComp.bbox.width === 'number' &&
        typeof rawComp.bbox.height === 'number';
      if (hasBbox) componentsWithBbox++;

      const hasAllPinCoords =
        rawPins.length > 0 &&
        rawPins.every((rp) => typeof rp?.x === 'number' && typeof rp?.y === 'number');

      if (existingIdx !== -1) {
        const existing = nextComponents[existingIdx];
        const nextBbox = hasBbox
          ? {
              x: rawComp.bbox.x * scaleX,
              y: rawComp.bbox.y * scaleY,
              width: Math.max(12, rawComp.bbox.width * scaleX),
              height: Math.max(12, rawComp.bbox.height * scaleY),
            }
          : existing.bbox;

        let nextPins: DetectedComponent['pins'];
        if (hasAllPinCoords) {
          nextPins = rawPins.map((rp, idx) => {
            const matchedExisting =
              existing.pins.find(
                (ep) => String(rp?.pinNumber || '').trim() === ep.pinNumber.trim()
              ) || existing.pins[idx];
            const resolvedNet = rp.net ? ensureNet(rp.net) : null;
            const pid =
              typeof rp.id === 'string'
                ? rp.id
                : matchedExisting?.id || `${existing.id}_p${idx + 1}`;
            if (typeof rp.id === 'string' && matchedExisting) {
              pinIdRemap.set(rp.id, pid);
            }
            return {
              id: pid,
              pinNumber: String(rp.pinNumber || idx + 1),
              pinName: rp.pinName
                ? String(rp.pinName)
                : matchedExisting?.pinName || String(idx + 1),
              pinType: rp.pinType
                ? normalizePinType(String(rp.pinType))
                : matchedExisting?.pinType || 'passive',
              netId: resolvedNet
                ? resolvedNet.id
                : rp.net === null
                  ? null
                  : matchedExisting?.netId ?? null,
              x: rp.x * scaleX,
              y: rp.y * scaleY,
              isThroughHole:
                typeof rp.isThroughHole === 'boolean'
                  ? rp.isThroughHole
                  : matchedExisting?.isThroughHole,
            };
          });
        } else {
          nextPins = existing.pins.map((ep, idx) => {
            const matchedRaw =
              rawPins.find((rp) => String(rp?.pinNumber || '').trim() === ep.pinNumber.trim()) ||
              rawPins[idx];
            if (!matchedRaw) return ep;
            const resolvedNet = matchedRaw.net ? ensureNet(matchedRaw.net) : null;
            if (typeof matchedRaw.id === 'string') {
              pinIdRemap.set(matchedRaw.id, ep.id);
            }
            const hasCoords =
              typeof matchedRaw.x === 'number' && typeof matchedRaw.y === 'number';
            return {
              ...ep,
              pinName: matchedRaw.pinName ? String(matchedRaw.pinName) : ep.pinName,
              pinType: matchedRaw.pinType
                ? normalizePinType(String(matchedRaw.pinType))
                : ep.pinType,
              netId: resolvedNet ? resolvedNet.id : matchedRaw.net === null ? null : ep.netId,
              x: hasCoords ? matchedRaw.x * scaleX : ep.x,
              y: hasCoords ? matchedRaw.y * scaleY : ep.y,
              isThroughHole:
                typeof matchedRaw.isThroughHole === 'boolean'
                  ? matchedRaw.isThroughHole
                  : ep.isThroughHole,
            };
          });

          if (rawPins.length > existing.pins.length) {
            for (let i = existing.pins.length; i < rawPins.length; i++) {
              const rp = rawPins[i];
              if (!rp) continue;
              const resolvedNet = rp.net ? ensureNet(rp.net) : null;
              const pid =
                typeof rp.id === 'string' ? rp.id : `${existing.id}_p${i + 1}`;
              nextPins.push({
                id: pid,
                pinNumber: String(rp.pinNumber || i + 1),
                pinName: String(rp.pinName || i + 1),
                pinType: normalizePinType(String(rp.pinType || 'passive')),
                netId: resolvedNet ? resolvedNet.id : null,
                x: typeof rp.x === 'number' ? rp.x * scaleX : nextBbox.x + nextBbox.width / 2,
                y: typeof rp.y === 'number' ? rp.y * scaleY : nextBbox.y + nextBbox.height / 2,
                isThroughHole: typeof rp.isThroughHole === 'boolean' ? rp.isThroughHole : undefined,
              });
            }
          }
        }

        nextComponents[existingIdx] = {
          ...existing,
          partNumber: rawComp.partNumber ? String(rawComp.partNumber) : existing.partNumber,
          package: rawComp.package ? String(rawComp.package) : existing.package,
          category: rawComp.category ? normalizeCategory(String(rawComp.category)) : existing.category,
          topMarking:
            typeof rawComp.topMarking === 'string' ? rawComp.topMarking : existing.topMarking,
          datasheetSummary:
            typeof rawComp.datasheetSummary === 'string'
              ? rawComp.datasheetSummary
              : existing.datasheetSummary,
          bbox: nextBbox,
          visible: typeof rawComp.visible === 'boolean' ? rawComp.visible : existing.visible,
          labelOffset:
            rawComp.labelOffset &&
            typeof rawComp.labelOffset.x === 'number' &&
            typeof rawComp.labelOffset.y === 'number'
              ? {
                  x: rawComp.labelOffset.x * scaleX,
                  y: rawComp.labelOffset.y * scaleY,
                }
              : existing.labelOffset,
          pins: nextPins,
        };
        updatedCompIds.add(existing.id);
        componentsUpdated++;
      } else {
        const compId =
          rawId && !nextComponents.some((c) => c.id === rawId)
            ? rawId
            : `comp_imp_${now}_${nextComponents.length + 1}`;
        const gridCol = fallbackIndex % 6;
        const gridRow = Math.floor(fallbackIndex / 6);
        fallbackIndex++;

        const bbox = hasBbox
          ? {
              x: rawComp.bbox.x * scaleX,
              y: rawComp.bbox.y * scaleY,
              width: Math.max(12, rawComp.bbox.width * scaleX),
              height: Math.max(12, rawComp.bbox.height * scaleY),
            }
          : {
              x: 40 + gridCol * 110,
              y: 40 + gridRow * 90,
              width: 72,
              height: Math.max(42, Math.min(120, (rawPins.length || 2) * 10 + 18)),
            };

        const pkg = String(rawComp.package || 'Generic');

        const pins = hasAllPinCoords
          ? rawPins.map((rp, idx) => {
              const resolvedNet = rp.net ? ensureNet(rp.net) : null;
              const pid = typeof rp.id === 'string' ? rp.id : `${compId}_p${idx + 1}`;
              return {
                id: pid,
                pinNumber: String(rp.pinNumber || idx + 1),
                pinName: String(rp.pinName || idx + 1),
                pinType: normalizePinType(String(rp.pinType || 'passive')),
                netId: resolvedNet ? resolvedNet.id : null,
                x: rp.x * scaleX,
                y: rp.y * scaleY,
                isThroughHole: typeof rp.isThroughHole === 'boolean' ? rp.isThroughHole : undefined,
              };
            })
          : layoutPinsAroundBbox(
              compId,
              bbox,
              rawPins.map((rp, idx) => {
                const resolvedNet = rp?.net ? ensureNet(rp.net) : null;
                return {
                  pinNumber: String(rp?.pinNumber || idx + 1),
                  pinName: String(rp?.pinName || idx + 1),
                  pinType: String(rp?.pinType || 'passive'),
                  netId: resolvedNet ? resolvedNet.id : null,
                };
              }),
              pkg
            );

        nextComponents.push({
          id: compId,
          designator,
          partNumber: String(rawComp.partNumber || designator),
          package: pkg,
          topMarking: String(rawComp.topMarking || ''),
          datasheetSummary: String(
            rawComp.datasheetSummary || 'Imported from saved netlist JSON.'
          ),
          category: normalizeCategory(String(rawComp.category || 'other')),
          side,
          bbox,
          visible: typeof rawComp.visible === 'boolean' ? rawComp.visible : undefined,
          labelOffset:
            rawComp.labelOffset &&
            typeof rawComp.labelOffset.x === 'number' &&
            typeof rawComp.labelOffset.y === 'number'
              ? {
                  x: rawComp.labelOffset.x * scaleX,
                  y: rawComp.labelOffset.y * scaleY,
                }
              : undefined,
          confidence:
            typeof rawComp.confidence === 'number' ? rawComp.confidence : 0.9,
          pins,
        });
        componentsAdded++;
      }
    }
  }

  // Merge or restore traces if present in v2 netlist
  const nextTraces: TraceSegment[] = [...currentBoard.traces];
  let tracesImported = 0;
  if (hasTraces) {
    for (const rt of parsed.traces) {
      if (!rt || !Array.isArray(rt.points) || rt.points.length < 2) continue;
      const net = ensureNet(rt.net, undefined, undefined, undefined, rt.netId);
      const fallbackNet = net ?? nextNets[0];
      if (!fallbackNet) continue;

      const scaledPts: Point2D[] = rt.points
        .filter((p: any) => p && typeof p.x === 'number' && typeof p.y === 'number')
        .map((p: any) => ({ x: p.x * scaleX, y: p.y * scaleY }));
      if (scaledPts.length < 2) continue;

      const traceId =
        typeof rt.id === 'string' && rt.id.trim()
          ? rt.id
          : `tr_imp_${now}_${nextTraces.length + 1}`;
      const existingTraceIdx = nextTraces.findIndex((t) => t.id === traceId);
      const importedTrace: TraceSegment = {
        id: traceId,
        netId: fallbackNet.id,
        side: rt.side === 'bottom' ? 'bottom' : 'top',
        points: scaledPts,
        width: typeof rt.width === 'number' && rt.width > 0 ? rt.width : 3.5,
        startPinId:
          typeof rt.startPinId === 'string'
            ? pinIdRemap.get(rt.startPinId) ?? rt.startPinId
            : undefined,
        endPinId:
          typeof rt.endPinId === 'string'
            ? pinIdRemap.get(rt.endPinId) ?? rt.endPinId
            : undefined,
      };
      if (existingTraceIdx !== -1) {
        nextTraces[existingTraceIdx] = importedTrace;
      } else {
        nextTraces.push(importedTrace);
      }
      tracesImported++;
    }
  }

  // Merge or restore vias if present in v2 netlist
  const nextVias: ViaPoint[] = [...currentBoard.vias];
  let viasImported = 0;
  if (Array.isArray(parsed.vias)) {
    for (const rv of parsed.vias) {
      if (!rv || typeof rv.x !== 'number' || typeof rv.y !== 'number') continue;
      const net = ensureNet(rv.net, undefined, undefined, undefined, rv.netId);

      const viaId =
        typeof rv.id === 'string' && rv.id.trim()
          ? rv.id
          : `via_imp_${now}_${nextVias.length + 1}`;
      const existingViaIdx = nextVias.findIndex((v) => v.id === viaId);
      const importedVia: ViaPoint = {
        id: viaId,
        netId: net?.id ?? '',
        x: rv.x * scaleX,
        y: rv.y * scaleY,
        diameter:
          typeof rv.diameter === 'number' && rv.diameter > 0
            ? rv.diameter
            : DEFAULT_VIA_DIAMETER,
        label: typeof rv.label === 'string' ? rv.label : undefined,
        visible: typeof rv.visible === 'boolean' ? rv.visible : undefined,
        isThroughHolePin:
          typeof rv.isThroughHolePin === 'boolean' ? rv.isThroughHolePin : undefined,
        componentId: typeof rv.componentId === 'string' ? rv.componentId : undefined,
        pinId: typeof rv.pinId === 'string' ? pinIdRemap.get(rv.pinId) ?? rv.pinId : undefined,
      };
      if (existingViaIdx !== -1) {
        nextVias[existingViaIdx] = importedVia;
      } else {
        nextVias.push(importedVia);
      }
      viasImported++;
    }
  }

  // Merge or restore copper zones (ground/power planes) if present in v2 netlist
  const nextZones: CopperZone[] = [...(currentBoard.zones ?? [])];
  let zonesImported = 0;
  if (Array.isArray(parsed.zones)) {
    for (const rz of parsed.zones) {
      if (!rz || !Array.isArray(rz.points) || rz.points.length < 3) continue;
      const net = ensureNet(rz.net ?? 'GND', undefined, undefined, undefined, rz.netId);
      const fallbackNet = net ?? nextNets[0];
      if (!fallbackNet) continue;

      const scaledPts: Point2D[] = rz.points
        .filter((p: any) => p && typeof p.x === 'number' && typeof p.y === 'number')
        .map((p: any) => ({ x: p.x * scaleX, y: p.y * scaleY }));
      if (scaledPts.length < 3) continue;

      const scaledHoles: Point2D[][] | undefined = Array.isArray(rz.holes)
        ? rz.holes
            .map((poly: any) =>
              Array.isArray(poly)
                ? poly
                    .filter((p: any) => p && typeof p.x === 'number' && typeof p.y === 'number')
                    .map((p: any) => ({ x: p.x * scaleX, y: p.y * scaleY }))
                : []
            )
            .filter((poly: Point2D[]) => poly.length >= 3)
        : undefined;

      const zoneId =
        typeof rz.id === 'string' && rz.id.trim()
          ? rz.id
          : `zone_imp_${now}_${nextZones.length + 1}`;
      const existingZoneIdx = nextZones.findIndex((z) => z.id === zoneId);
      const importedZone: CopperZone = {
        id: zoneId,
        netId: fallbackNet.id,
        side: rz.side === 'top' ? 'top' : 'bottom',
        points: scaledPts,
        holes: scaledHoles && scaledHoles.length > 0 ? scaledHoles : undefined,
        excludedPinIds: Array.isArray(rz.excludedPinIds)
          ? rz.excludedPinIds
              .filter((id: any) => typeof id === 'string')
              .map((id: string) => pinIdRemap.get(id) ?? id)
          : undefined,
        excludedViaIds: Array.isArray(rz.excludedViaIds)
          ? rz.excludedViaIds.filter((id: any) => typeof id === 'string')
          : undefined,
        detectMode: rz.detectMode === 'cv_flood' ? 'cv_flood' : 'manual',
        label: typeof rz.label === 'string' ? rz.label : undefined,
        visible: typeof rz.visible === 'boolean' ? rz.visible : undefined,
      };
      if (existingZoneIdx !== -1) {
        nextZones[existingZoneIdx] = importedZone;
      } else {
        nextZones.push(importedZone);
      }
      zonesImported++;
    }
  }

  const reconciled = reconcilePinNetsFromTracesAndVias(
    nextComponents,
    nextTraces,
    nextVias,
    nextNets
  );
  const syncedPreZone = syncThroughHolePinVias(
    reconciled.components,
    reconciled.vias,
    DEFAULT_VIA_DIAMETER
  );
  const zoneReconciled = reconcileCopperZonesWithViasAndPins(
    syncedPreZone.components,
    syncedPreZone.vias,
    nextZones,
    nextNets
  );
  const synced = syncThroughHolePinVias(
    zoneReconciled.components,
    zoneReconciled.vias,
    DEFAULT_VIA_DIAMETER
  );

  return {
    nextBoard: {
      ...currentBoard,
      boardWidth: targetBoardWidth,
      boardHeight: targetBoardHeight,
      projectName:
        !currentBoard.projectName && typeof parsed.project === 'string' && parsed.project.trim()
          ? parsed.project.trim()
          : currentBoard.projectName,
      nets: nextNets,
      components: synced.components,
      traces: nextTraces,
      vias: synced.vias,
      zones: nextZones,
    },
    stats: {
      netsAdded,
      netsMatched,
      componentsUpdated,
      componentsAdded,
      tracesImported,
      viasImported,
      zonesImported,
      hadExactPositions: componentsWithBbox > 0 || tracesImported > 0 || zonesImported > 0,
    },
  };
}

export function generateBomCsv(project: ProjectBoardData): string {
  const groups = new Map<
    string,
    { partNumber: string; package: string; category: string; designators: string[]; notes: string }
  >();

  for (const c of project.components) {
    const key = `${c.partNumber}__${c.package}`;
    if (!groups.has(key)) {
      groups.set(key, {
        partNumber: c.partNumber,
        package: c.package,
        category: c.category,
        designators: [],
        notes: c.datasheetSummary.replace(/[\r\n]+/g, ' '),
      });
    }
    groups.get(key)!.designators.push(c.designator);
  }

  const escapeCsv = (val: string) => `"${(val || '').replace(/"/g, '""')}"`;
  const rows = [
    ['Item', 'Quantity', 'Designators', 'Part Number / Value', 'Footprint', 'Category', 'Notes'].join(','),
  ];

  let idx = 1;
  for (const g of groups.values()) {
    rows.push(
      [
        String(idx++),
        String(g.designators.length),
        escapeCsv(g.designators.join(', ')),
        escapeCsv(g.partNumber),
        escapeCsv(g.package),
        escapeCsv(g.category),
        escapeCsv(g.notes),
      ].join(',')
    );
  }

  return rows.join('\n');
}
