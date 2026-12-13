import {
  BoardSide,
  ComponentCategory,
  CopperZone,
  DEFAULT_VIA_DIAMETER,
  DetectedComponent,
  NetOverlay,
  PinDefinition,
  PinElectricalType,
  Point2D,
  TraceSegment,
  ViaPoint,
} from '../types/pcb';

const VALID_CATEGORIES: ComponentCategory[] = [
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

const VALID_PIN_TYPES: PinElectricalType[] = [
  'power_in',
  'power_out',
  'input',
  'output',
  'bidirectional',
  'passive',
  'nc',
];

export function normalizeCategory(raw: string): ComponentCategory {
  const lower = (raw || '').toLowerCase().trim() as ComponentCategory;
  return VALID_CATEGORIES.includes(lower) ? lower : 'other';
}

export function normalizePinType(raw: string): PinElectricalType {
  const lower = (raw || '').toLowerCase().trim() as PinElectricalType;
  return VALID_PIN_TYPES.includes(lower) ? lower : 'bidirectional';
}

/**
 * Computes realistic perimeter pad coordinates (x, y) inside the component's bounding box
 * based on pin count, package shape, and aspect ratio.
 */
export function layoutPinsAroundBbox(
  compId: string,
  bbox: { x: number; y: number; width: number; height: number },
  rawPins: Array<{ pinNumber: string; pinName: string; pinType: string; netId?: string | null }>,
  pkg: string
): PinDefinition[] {
  const pins = rawPins.length > 0 ? rawPins : [{ pinNumber: '1', pinName: '1', pinType: 'passive' }, { pinNumber: '2', pinName: '2', pinType: 'passive' }];
  const n = pins.length;
  const { x, y, width, height } = bbox;
  const cx = x + width / 2;
  const cy = y + height / 2;
  const upperPkg = (pkg || '').toUpperCase();

  // 2-pin passives (resistors, capacitors, LEDs, diodes)
  if (n === 2) {
    const horizontal = width >= height;
    return pins.map((p, idx) => ({
      id: `${compId}_p${idx + 1}`,
      pinNumber: String(p.pinNumber || idx + 1),
      pinName: String(p.pinName || idx + 1),
      pinType: normalizePinType(p.pinType),
      netId: p.netId ?? null,
      x: horizontal ? (idx === 0 ? x + 4 : x + width - 4) : cx,
      y: horizontal ? cy : (idx === 0 ? y + 4 : y + height - 4),
    }));
  }

  // 3-pin or 4-pin SOT-223 / SOT-23
  if ((n === 3 || n === 4) && upperPkg.includes('SOT')) {
    return pins.map((p, idx) => {
      if (idx === 3 || (n === 4 && idx === 3)) {
        return {
          id: `${compId}_p${idx + 1}`,
          pinNumber: String(p.pinNumber || idx + 1),
          pinName: String(p.pinName || `P${idx + 1}`),
          pinType: normalizePinType(p.pinType),
          netId: p.netId ?? null,
          x: cx,
          y: y + 4,
        };
      }
      const bottomCount = n === 4 ? 3 : 3;
      const px = x + ((idx + 0.5) / bottomCount) * width;
      return {
        id: `${compId}_p${idx + 1}`,
        pinNumber: String(p.pinNumber || idx + 1),
        pinName: String(p.pinName || `P${idx + 1}`),
        pinType: normalizePinType(p.pinType),
        netId: p.netId ?? null,
        x: px,
        y: y + height - 4,
      };
    });
  }

  // QFN / QFP / Quad perimeter packages (>= 12 pins and roughly square or labeled QFN/QFP/ESP32)
  const isQuad =
    (upperPkg.includes('QFN') ||
      upperPkg.includes('QFP') ||
      upperPkg.includes('TQFP') ||
      upperPkg.includes('WROOM') ||
      (n >= 16 && Math.abs(width - height) / Math.max(width, height) < 0.35)) &&
    n >= 8;

  if (isQuad) {
    const perSide = Math.ceil(n / 4);
    return pins.map((p, idx) => {
      const sideIdx = Math.floor(idx / perSide);
      const posOnSide = idx % perSide;
      const frac = (posOnSide + 0.6) / (perSide + 0.2);

      let px = cx;
      let py = cy;
      if (sideIdx === 0) {
        // Left side top->bottom
        px = x + 3;
        py = y + frac * height;
      } else if (sideIdx === 1) {
        // Bottom side left->right
        px = x + frac * width;
        py = y + height - 3;
      } else if (sideIdx === 2) {
        // Right side bottom->top
        px = x + width - 3;
        py = y + (1 - frac) * height;
      } else {
        // Top side right->left
        px = x + (1 - frac) * width;
        py = y + 3;
      }

      return {
        id: `${compId}_p${idx + 1}`,
        pinNumber: String(p.pinNumber || idx + 1),
        pinName: String(p.pinName || `P${idx + 1}`),
        pinType: normalizePinType(p.pinType),
        netId: p.netId ?? null,
        x: Math.round(px * 10) / 10,
        y: Math.round(py * 10) / 10,
      };
    });
  }

  // Single-row connector / header
  if (upperPkg.includes('HDR') || upperPkg.includes('CONN') || upperPkg.includes('USB')) {
    const horizontal = width >= height;
    return pins.map((p, idx) => {
      const frac = (idx + 0.5) / n;
      return {
        id: `${compId}_p${idx + 1}`,
        pinNumber: String(p.pinNumber || idx + 1),
        pinName: String(p.pinName || `P${idx + 1}`),
        pinType: normalizePinType(p.pinType),
        netId: p.netId ?? null,
        x: horizontal ? x + frac * width : x + width - 5,
        y: horizontal ? y + height - 5 : y + frac * height,
      };
    });
  }

  // Dual-inline (SOIC, TSSOP, DIP, etc.): left side down, right side up
  const half = Math.ceil(n / 2);
  return pins.map((p, idx) => {
    const isLeft = idx < half;
    const row = isLeft ? idx : n - 1 - idx;
    const countOnSide = isLeft ? half : Math.max(1, n - half);
    const frac = (row + 0.5) / countOnSide;
    return {
      id: `${compId}_p${idx + 1}`,
      pinNumber: String(p.pinNumber || idx + 1),
      pinName: String(p.pinName || `P${idx + 1}`),
      pinType: normalizePinType(p.pinType),
      netId: p.netId ?? null,
      x: isLeft ? x + 3 : x + width - 3,
      y: y + frac * height,
    };
  });
}

export function buildComponentFromGemini(
  raw: any,
  boardWidth: number,
  boardHeight: number,
  side: BoardSide,
  customBbox?: { x: number; y: number; width: number; height: number }
): DetectedComponent {
  const id = `comp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  let bbox = customBbox;

  if (!bbox) {
    const [ymin = 100, xmin = 100, ymax = 200, xmax = 200] = Array.isArray(raw.box_2d)
      ? raw.box_2d
      : [100, 100, 200, 200];
    const x = Math.max(0, Math.min(boardWidth - 10, (xmin / 1000) * boardWidth));
    const y = Math.max(0, Math.min(boardHeight - 10, (ymin / 1000) * boardHeight));
    const width = Math.max(18, ((xmax - xmin) / 1000) * boardWidth);
    const height = Math.max(18, ((ymax - ymin) / 1000) * boardHeight);
    bbox = { x, y, width, height };
  }

  const pkg = String(raw.package || 'SMD');
  const category = normalizeCategory(raw.category);
  const pkgIsTht = isComponentThroughHolePackage(pkg, category);
  const rawPins = Array.isArray(raw.pins) ? raw.pins : [];
  const pins = layoutPinsAroundBbox(id, bbox, rawPins, pkg).map((pin, idx) => ({
    ...pin,
    isThroughHole: Boolean(rawPins[idx]?.isThroughHole ?? raw.isThroughHole ?? pkgIsTht),
  }));

  return {
    id,
    designator: String(raw.designator || 'U?'),
    partNumber: String(raw.partNumber || 'Unknown Part'),
    package: pkg,
    topMarking: String(raw.topMarking || ''),
    datasheetSummary: String(raw.datasheetSummary || ''),
    category,
    side,
    bbox,
    confidence: typeof raw.confidence === 'number' ? raw.confidence : 0.85,
    pins,
  };
}

/**
 * Determines whether a package/category represents a plated through-hole (THT) part
 * whose pins penetrate from Top to Bottom copper.
 */
export function isComponentThroughHolePackage(
  pkg: string,
  category?: ComponentCategory
): boolean {
  const upper = (pkg || '').toUpperCase().trim();
  const explicitTht =
    /\b(DIP|PDIP|CDIP|CERDIP|SDIP|SIP|TH|THT|PTH|AXIAL|RADIAL|HDR|HEADER|JUMPER|TO-92|TO92|TO-220|TO220|TO-247|TO247|TO-3|TO-18|TO-5|HC49|HC-49|DO-41|DO-35|DO-15|1N4|TERM|SCREW|JACK|BNC)\b/.test(
      upper
    ) ||
    upper.includes('THROUGH') ||
    upper.includes('PINHEADER') ||
    upper.includes('HDR-');
  if (explicitTht) return true;

  const explicitSmd =
    /\b(SMD|SMT|0201|0402|0603|0805|1206|1210|1812|2010|2512|SOT|SOIC|SOP|SSOP|TSSOP|MSOP|VSOP|QSOP|QFN|DFN|MLF|QFP|LQFP|TQFP|PQFP|BGA|FBGA|WLCSP|SC70|SC-70|SOD|SMA|SMB|SMC|DO-214|TO-252|DPAK|TO-263|D2PAK|WROOM|CHIP)\b/.test(
      upper
    ) || upper.includes('SMD');
  if (explicitSmd) return false;

  if (category === 'connector' || category === 'switch' || category === 'led') {
    return true;
  }
  return false;
}

/**
 * Reconciles component pin nets and via nets bidirectionally against connected
 * copper trace endpoints and co-located vias (so routes/vias placed from either
 * Top or Bottom view always link reliably to overlapping pins).
 */
export function reconcilePinNetsFromTracesAndVias(
  components: DetectedComponent[],
  traces: TraceSegment[],
  vias: ViaPoint[],
  nets?: NetOverlay[],
  options?: {
    hitRadiusPx?: number;
    forcedPinNetUpdates?: Map<string, string | null>;
  }
): { components: DetectedComponent[]; vias: ViaPoint[] } {
  const hitRadius = options?.hitRadiusPx ?? 9;
  const validNetIds = nets ? new Set(nets.map((n) => n.id)) : null;
  const isValidNet = (id?: string | null): id is string =>
    Boolean(id && (!validNetIds || validNetIds.has(id)));

  const nextComponents = components.map((c) => ({
    ...c,
    pins: c.pins.map((p) => {
      if (options?.forcedPinNetUpdates?.has(p.id)) {
        return { ...p, netId: options.forcedPinNetUpdates.get(p.id) ?? null };
      }
      return { ...p };
    }),
  }));

  const nextVias = vias.map((v) => ({ ...v }));

  const findNearestPin = (x: number, y: number): { comp: DetectedComponent; pin: PinDefinition } | null => {
    let best: { comp: DetectedComponent; pin: PinDefinition } | null = null;
    let bestDist = hitRadius;
    for (const comp of nextComponents) {
      for (const pin of comp.pins) {
        const d = Math.hypot(pin.x - x, pin.y - y);
        if (d <= bestDist) {
          bestDist = d;
          best = { comp, pin };
        }
      }
    }
    return best;
  };

  const pinById = new Map<string, { comp: DetectedComponent; pin: PinDefinition }>();
  for (const comp of nextComponents) {
    for (const pin of comp.pins) {
      pinById.set(pin.id, { comp, pin });
    }
  }

  // Two passes to cleanly propagate nets: Trace/Pin <-> Via <-> Pin
  for (let pass = 0; pass < 2; pass++) {
    // 1. Explicit trace startPinId / endPinId and geometric trace endpoints -> pins & empty vias
    for (const tr of traces) {
      if (!isValidNet(tr.netId) || tr.points.length === 0) continue;

      if (tr.startPinId) {
        const match = pinById.get(tr.startPinId);
        if (match && !isValidNet(match.pin.netId) && !options?.forcedPinNetUpdates?.has(match.pin.id)) {
          match.pin.netId = tr.netId;
        }
      }
      if (tr.endPinId) {
        const match = pinById.get(tr.endPinId);
        if (match && !isValidNet(match.pin.netId) && !options?.forcedPinNetUpdates?.has(match.pin.id)) {
          match.pin.netId = tr.netId;
        }
      }

      const endpoints = [tr.points[0], tr.points[tr.points.length - 1]];
      for (const ep of endpoints) {
        const nearPin = findNearestPin(ep.x, ep.y);
        if (
          nearPin &&
          !isValidNet(nearPin.pin.netId) &&
          !options?.forcedPinNetUpdates?.has(nearPin.pin.id)
        ) {
          nearPin.pin.netId = tr.netId;
        }
        for (const v of nextVias) {
          if (!isValidNet(v.netId) && Math.hypot(v.x - ep.x, v.y - ep.y) <= hitRadius) {
            v.netId = tr.netId;
          }
        }
      }
    }

    // 2. Co-located vias <-> pins
    for (const v of nextVias) {
      const target =
        (v.pinId ? pinById.get(v.pinId) : undefined) ?? findNearestPin(v.x, v.y);
      if (!target) continue;

      if (!v.componentId && !v.pinId) {
        v.componentId = target.comp.id;
        v.pinId = target.pin.id;
      }

      if (
        isValidNet(v.netId) &&
        !isValidNet(target.pin.netId) &&
        !options?.forcedPinNetUpdates?.has(target.pin.id)
      ) {
        target.pin.netId = v.netId;
      } else if (!isValidNet(v.netId) && isValidNet(target.pin.netId)) {
        v.netId = target.pin.netId;
      }
    }
  }

  return {
    components: nextComponents,
    vias: nextVias,
  };
}

/**
 * Synchronizes auto-generated cross-layer Through-Hole Vias (`via_th_<pinId>`)
 * for all through-hole component pins so Top/Bottom parts stay electrically
 * linked and visibly rendered as connected vias on the opposite layer.
 */
export function syncThroughHolePinVias(
  components: DetectedComponent[],
  vias: ViaPoint[],
  defaultDiameter = DEFAULT_VIA_DIAMETER
): { components: DetectedComponent[]; vias: ViaPoint[] } {
  const prevThByPinId = new Map<string, ViaPoint>();
  const manualOrCvVias: ViaPoint[] = [];

  for (const v of vias) {
    const isTh = v.isThroughHolePin || v.id.startsWith('via_th_');
    if (isTh) {
      const pid = v.pinId || (v.id.startsWith('via_th_') ? v.id.slice('via_th_'.length) : '');
      if (pid) prevThByPinId.set(pid, v);
    } else {
      manualOrCvVias.push({ ...v });
    }
  }

  const syncedThVias: ViaPoint[] = [];

  const nextComponents = components.map((comp) => {
    const pkgIsTht = isComponentThroughHolePackage(comp.package, comp.category);
    let pinsChanged = false;
    const nextPins = comp.pins.map((pin) => {
      // Respect explicit false (e.g., if user manually deleted that single THT via),
      // otherwise enable THT via if pin.isThroughHole === true or package is THT.
      const isTht =
        pin.isThroughHole === false ? false : Boolean(pin.isThroughHole || pkgIsTht);

      if (!isTht) {
        return pin;
      }

      const px = Math.round(pin.x * 10) / 10;
      const py = Math.round(pin.y * 10) / 10;

      // Reuse nearby non-THT manual/CV via instead of duplicating at identical coordinates
      const nearbyExisting = manualOrCvVias.find(
        (mv) => Math.hypot(mv.x - px, mv.y - py) <= 9
      );
      if (nearbyExisting) {
        let nextPinNet = pin.netId;
        if (pin.netId && !nearbyExisting.netId) {
          nearbyExisting.netId = pin.netId;
        } else if (!pin.netId && nearbyExisting.netId) {
          nextPinNet = nearbyExisting.netId;
          pinsChanged = true;
        }
        if (pin.isThroughHole !== true || nextPinNet !== pin.netId) {
          pinsChanged = true;
          return { ...pin, netId: nextPinNet, isThroughHole: true };
        }
        return pin;
      }

      const existingTh = prevThByPinId.get(pin.id);
      let resolvedNetId = pin.netId ?? null;
      if (!resolvedNetId && existingTh?.netId) {
        resolvedNetId = existingTh.netId;
      }

      syncedThVias.push({
        id: existingTh?.id || `via_th_${pin.id}`,
        netId: resolvedNetId || '',
        x: px,
        y: py,
        diameter: existingTh?.diameter ?? defaultDiameter,
        label: `${comp.designator}.${pin.pinNumber}`,
        visible: existingTh?.visible,
        isThroughHolePin: true,
        componentId: comp.id,
        pinId: pin.id,
      });

      if (pin.isThroughHole !== true || resolvedNetId !== pin.netId) {
        pinsChanged = true;
        return {
          ...pin,
          netId: resolvedNetId,
          isThroughHole: true,
        };
      }
      return pin;
    });

    return pinsChanged ? { ...comp, pins: nextPins } : comp;
  });

  return {
    components: nextComponents,
    vias: [...manualOrCvVias, ...syncedThVias],
  };
}

function distToPolygonEdge(x: number, y: number, poly: Point2D[]): number {
  let minD = Infinity;
  const n = poly.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ax = poly[j].x;
    const ay = poly[j].y;
    const bx = poly[i].x;
    const by = poly[i].y;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-8 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lenSq)) : 0;
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < minD) minD = d;
  }
  return minD;
}

/**
 * Ray-casting point-in-polygon check with optional edge tolerance.
 */
export function isPointInPolygon(
  x: number,
  y: number,
  poly: Point2D[],
  edgeTolerancePx = 0
): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  if (inside) return true;
  if (edgeTolerancePx > 0) {
    return distToPolygonEdge(x, y, poly) <= edgeTolerancePx;
  }
  return false;
}

/**
 * Checks whether (x, y) falls inside a CopperZone's outer boundary while NOT
 * falling inside any of the zone's isolated cutout hole polygons.
 */
export function isPointInCopperZone(
  x: number,
  y: number,
  zone: CopperZone,
  edgeTolerancePx = 0
): boolean {
  if (zone.points.length < 3) return false;
  if (!isPointInPolygon(x, y, zone.points, edgeTolerancePx)) return false;
  if (zone.holes && zone.holes.length > 0) {
    for (const hole of zone.holes) {
      if (hole.length >= 3 && isPointInPolygon(x, y, hole, 0)) {
        return false;
      }
    }
  }
  return true;
}

export interface ZoneCollisionItem {
  kind: 'via' | 'pin';
  id: string;
  label: string;
  x: number;
  y: number;
  netId: string | null;
  status: 'connected' | 'isolated' | 'conflict';
  linkedPinId?: string;
  linkedViaId?: string;
  compId?: string;
}

/**
 * Finds all Vias and layer-matching / Through-Hole Pins geometrically inside a CopperZone,
 * reporting whether each item is connected to the zone net, explicitly excluded (clearance),
 * or held off due to a conflicting net assignment.
 */
export function inspectCopperZoneCollisions(
  zone: CopperZone,
  components: DetectedComponent[],
  vias: ViaPoint[]
): ZoneCollisionItem[] {
  const excludedVias = new Set(zone.excludedViaIds ?? []);
  const excludedPins = new Set(zone.excludedPinIds ?? []);
  const items: ZoneCollisionItem[] = [];
  const handledPinIds = new Set<string>();

  for (const via of vias) {
    const tol = Math.min(4, Math.max(1.5, via.diameter * 0.2));
    if (!isPointInCopperZone(via.x, via.y, zone, tol)) continue;

    const linkedPin = via.pinId
      ? components.flatMap((c) => c.pins.map((p) => ({ comp: c, pin: p }))).find((e) => e.pin.id === via.pinId)
      : undefined;

    if (linkedPin) handledPinIds.add(linkedPin.pin.id);

    const isExplicitlyExcluded =
      excludedVias.has(via.id) || (via.pinId ? excludedPins.has(via.pinId) : false);
    const effectiveNet = via.netId || linkedPin?.pin.netId || null;

    let status: ZoneCollisionItem['status'] = 'isolated';
    if (isExplicitlyExcluded) {
      status = 'isolated';
    } else if (effectiveNet && effectiveNet === zone.netId) {
      status = 'connected';
    } else if (effectiveNet && effectiveNet !== zone.netId) {
      status = 'conflict';
    }

    items.push({
      kind: 'via',
      id: via.id,
      label: via.label || (linkedPin ? `${linkedPin.comp.designator}.${linkedPin.pin.pinNumber}` : 'VIA'),
      x: via.x,
      y: via.y,
      netId: effectiveNet,
      status,
      linkedPinId: linkedPin?.pin.id,
      compId: linkedPin?.comp.id,
    });
  }

  for (const comp of components) {
    for (const pin of comp.pins) {
      if (handledPinIds.has(pin.id)) continue;
      if (comp.side !== zone.side && !pin.isThroughHole) continue;
      if (!isPointInCopperZone(pin.x, pin.y, zone, 3)) continue;

      const isExplicitlyExcluded = excludedPins.has(pin.id);
      let status: ZoneCollisionItem['status'] = 'isolated';
      if (isExplicitlyExcluded) {
        status = 'isolated';
      } else if (pin.netId && pin.netId === zone.netId) {
        status = 'connected';
      } else if (pin.netId && pin.netId !== zone.netId) {
        status = 'conflict';
      }

      items.push({
        kind: 'pin',
        id: pin.id,
        label: `${comp.designator}.${pin.pinNumber}${pin.pinName && pin.pinName !== pin.pinNumber ? ` (${pin.pinName})` : ''}`,
        x: pin.x,
        y: pin.y,
        netId: pin.netId,
        status,
        compId: comp.id,
      });
    }
  }

  return items;
}

/**
 * Collides CopperZones (Ground / Power Pours) against all Vias and matching-layer / Through-Hole
 * component pins. Unassigned non-excluded vias and pins touching a pour inherit the pour's netId
 * (and propagate across layers via Through-Hole vias), while already-assigned conflicting signal nets
 * and excluded clearance pads stay safely isolated.
 */
export function reconcileCopperZonesWithViasAndPins(
  components: DetectedComponent[],
  vias: ViaPoint[],
  zones: CopperZone[],
  nets?: NetOverlay[],
  options?: {
    targetZoneId?: string;
    connectUnassigned?: boolean;
  }
): {
  components: DetectedComponent[];
  vias: ViaPoint[];
  connectedViaCount: number;
  connectedPinCount: number;
} {
  if (!zones || zones.length === 0) {
    return { components, vias, connectedViaCount: 0, connectedPinCount: 0 };
  }

  const validNetIds = nets ? new Set(nets.map((n) => n.id)) : null;
  const isValidNet = (id?: string | null): id is string =>
    Boolean(id && (!validNetIds || validNetIds.has(id)));

  const nextComponents = components.map((c) => ({
    ...c,
    pins: c.pins.map((p) => ({ ...p })),
  }));
  const nextVias = vias.map((v) => ({ ...v }));

  const pinById = new Map<string, { comp: DetectedComponent; pin: PinDefinition }>();
  for (const comp of nextComponents) {
    for (const pin of comp.pins) {
      pinById.set(pin.id, { comp, pin });
    }
  }

  let connectedViaCount = 0;
  let connectedPinCount = 0;
  const connectUnassigned = options?.connectUnassigned !== false;

  for (const zone of zones) {
    if (options?.targetZoneId && zone.id !== options.targetZoneId) continue;
    if (!isValidNet(zone.netId) || zone.points.length < 3) continue;

    const excludedVias = new Set(zone.excludedViaIds ?? []);
    const excludedPins = new Set(zone.excludedPinIds ?? []);

    // 1. Vias colliding with this zone (Vias pierce both Top & Bottom layers!)
    for (const via of nextVias) {
      if (excludedVias.has(via.id) || (via.pinId && excludedPins.has(via.pinId))) {
        continue;
      }
      const tol = Math.min(4, Math.max(1.5, via.diameter * 0.2));
      if (!isPointInCopperZone(via.x, via.y, zone, tol)) continue;

      const linkedEntry =
        (via.pinId ? pinById.get(via.pinId) : undefined) ??
        (() => {
          for (const comp of nextComponents) {
            for (const pin of comp.pins) {
              if (Math.hypot(pin.x - via.x, pin.y - via.y) <= 9) {
                return { comp, pin };
              }
            }
          }
          return undefined;
        })();

      if (connectUnassigned && !isValidNet(via.netId)) {
        // Only inherit zone net if linked pin doesn't already hold a different valid net
        if (!linkedEntry || !isValidNet(linkedEntry.pin.netId) || linkedEntry.pin.netId === zone.netId) {
          via.netId = zone.netId;
          connectedViaCount++;
        }
      }

      if (
        via.netId === zone.netId &&
        linkedEntry &&
        !excludedPins.has(linkedEntry.pin.id) &&
        !isValidNet(linkedEntry.pin.netId)
      ) {
        linkedEntry.pin.netId = zone.netId;
        connectedPinCount++;
      }
    }

    // 2. Component pins on zone.side (or THT pins) colliding with this zone
    for (const comp of nextComponents) {
      for (const pin of comp.pins) {
        if (excludedPins.has(pin.id)) continue;
        if (comp.side !== zone.side && !pin.isThroughHole) continue;
        if (!isPointInCopperZone(pin.x, pin.y, zone, 3)) continue;

        if (connectUnassigned && !isValidNet(pin.netId)) {
          pin.netId = zone.netId;
          connectedPinCount++;
        }

        if (pin.netId === zone.netId) {
          for (const via of nextVias) {
            if (excludedVias.has(via.id)) continue;
            if (
              (via.pinId === pin.id || Math.hypot(via.x - pin.x, via.y - pin.y) <= 9) &&
              !isValidNet(via.netId)
            ) {
              via.netId = zone.netId;
              connectedViaCount++;
            }
          }
        }
      }
    }
  }

  return {
    components: nextComponents,
    vias: nextVias,
    connectedViaCount,
    connectedPinCount,
  };
}
