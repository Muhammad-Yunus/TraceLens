export type BoardSide = 'top' | 'bottom';

export type ViewMode = 'top' | 'bottom' | 'xray' | 'schematic';

export type ToolMode =
  | 'select'
  | 'block_select'
  | 'component_box'
  | 'trace'
  | 'auto_trace'
  | 'draw_zone'
  | 'detect_zone'
  | 'via'
  | 'fiducial';

export const DEFAULT_VIA_DIAMETER = 25;

export interface BoardVisibilitySettings {
  showParts: boolean;
  showTraces: boolean;
  showVias: boolean;
  showZones: boolean;
}

export type ComponentCategory =
  | 'ic'
  | 'resistor'
  | 'capacitor'
  | 'inductor'
  | 'diode'
  | 'led'
  | 'connector'
  | 'crystal'
  | 'switch'
  | 'transistor'
  | 'other';

export type PinElectricalType =
  | 'power_in'
  | 'power_out'
  | 'input'
  | 'output'
  | 'bidirectional'
  | 'passive'
  | 'nc';

export interface Point2D {
  x: number;
  y: number;
}

export interface PinDefinition {
  id: string;
  pinNumber: string;
  pinName: string;
  pinType: PinElectricalType;
  netId: string | null;
  /** Position in canonical board pixel coordinates */
  x: number;
  y: number;
  /** True when pad is a plated through-hole that bridges Top & Bottom layers */
  isThroughHole?: boolean;
}

export interface DetectedComponent {
  id: string;
  designator: string;
  partNumber: string;
  package: string;
  topMarking: string;
  datasheetSummary: string;
  category: ComponentCategory;
  side: BoardSide;
  /** Bounding box in canonical board pixel coordinates */
  bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Optional custom Designator tag offset (bottom-left anchor relative to bbox.x, bbox.y) */
  labelOffset?: Point2D;
  /** KiCad-style per-part visibility on canvas (defaults to true) */
  visible?: boolean;
  confidence: number;
  pins: PinDefinition[];
}

export interface NetOverlay {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  description?: string;
}

export interface TraceSegment {
  id: string;
  netId: string;
  side: BoardSide;
  points: Point2D[];
  width: number;
  startPinId?: string;
  endPinId?: string;
}

export interface CopperZone {
  id: string;
  netId: string;
  side: BoardSide;
  /** Outer boundary polygon vertices in canonical board pixel coordinates */
  points: Point2D[];
  /** Optional isolated cutouts / clearance holes inside the copper pour */
  holes?: Point2D[][];
  /** Component pin IDs inside polygon intentionally kept isolated (clearance gap) */
  excludedPinIds?: string[];
  /** Via IDs inside polygon intentionally kept isolated (clearance gap) */
  excludedViaIds?: string[];
  detectMode?: 'manual' | 'cv_flood';
  label?: string;
  visible?: boolean;
}

export interface ViaPoint {
  id: string;
  netId: string;
  x: number;
  y: number;
  diameter: number;
  label?: string;
  /** KiCad-style per-via visibility on canvas (defaults to true) */
  visible?: boolean;
  /** Auto-generated cross-layer through-hole via linked to a component pin */
  isThroughHolePin?: boolean;
  componentId?: string;
  pinId?: string;
}

export interface FiducialPair {
  id: string;
  label: string;
  /** Top photo pixel coordinates */
  top: Point2D | null;
  /** Bottom photo pixel coordinates (raw unmirrored image space) */
  bottom: Point2D | null;
}

export interface LayerTransform {
  mirrorBottomHorizontal: boolean;
  offsetX: number;
  offsetY: number;
  rotationDeg: number;
  scale: number;
  xrayOpacity: number;
  /** 3x3 row-major homography matrix mapping Bottom image coords -> Canonical Top board coords */
  homographyMatrix: number[] | null;
  homographyRmsError: number | null;
}

export interface ImageEnhancementSettings {
  enabled: boolean;
  mode: 'copper_ridge' | 'sobel_edge' | 'green_isolate';
  contrast: number;
  brightness: number;
  edgeStrength: number;
}

export interface TraceThicknessSettings {
  mode: 'auto' | 'manual';
  manualWidth: number;
}

export function computeSmartAutoTraceWidth(boardWidth: number, boardHeight: number): number {
  const longDim = Math.max(boardWidth, boardHeight, 600);
  return Math.round(Math.max(3.5, Math.min(22, longDim / 260)) * 2) / 2;
}

export interface AuditNetSuggestion {
  netId: string;
  currentName: string;
  suggestedName: string;
  reason: string;
}

export interface AuditFinding {
  id: string;
  severity: 'error' | 'warning' | 'info';
  title: string;
  description: string;
  affectedNetId?: string;
  affectedComponentId?: string;
}

export interface AuditReport {
  timestamp: string;
  summary: string;
  netSuggestions: AuditNetSuggestion[];
  findings: AuditFinding[];
}

export interface ProjectBoardData {
  projectName: string;
  boardWidth: number;
  boardHeight: number;
  topImageUrl: string | null;
  bottomImageUrl: string | null;
  transform: LayerTransform;
  fiducials: FiducialPair[];
  components: DetectedComponent[];
  nets: NetOverlay[];
  traces: TraceSegment[];
  vias: ViaPoint[];
  zones?: CopperZone[];
}

export interface ProjectState extends ProjectBoardData {
  viewMode: ViewMode;
  activeLayer: BoardSide;
  toolMode: ToolMode;
  enhancement: ImageEnhancementSettings;
  selectedComponentId: string | null;
  selectedNetId: string | null;
  hoveredNetId: string | null;
  selectedTraceId: string | null;
  auditReport: AuditReport | null;
}

export type ScanLogLevel = 'info' | 'progress' | 'success' | 'warning' | 'error';

export interface ScanLogEntry {
  id: string;
  timestamp: string;
  stage: string;
  level: ScanLogLevel;
  message: string;
  detail?: string;
}

export interface ScanProgressState {
  active: boolean;
  percent: number;
  stage: string;
  startedAt: number | null;
  elapsedMs: number;
}

