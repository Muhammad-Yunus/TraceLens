/**
 * TraceLens CV Core (PRISM-inspired Modular Pipeline Facade)
 * Refactored from monolithic vision.ts into modular geometry, K-Means Lab/HSV color profiling,
 * pad/via pairing, dual-wall + Frangi trace extraction, and AI Vision contact sheet generation.
 */

export {
  computeHomography4Points,
  applyHomography,
  invert3x3,
  renderAlignedBottomCanvas,
  mapRawBottomToDisplayed,
  mapDisplayedToRawBottom,
  simplifyPolyline,
  cleanPcbPolyline,
} from './prismCore/geometry';

export { analyzeColorsPcb } from './prismCore/colorProfile';
export type { PcbColorProfile } from './prismCore/colorProfile';

export {
  analyzePcbFeatureBuffers,
  extractCvPadsAndClusters,
  pairTopBottomPads,
} from './prismCore/padsAndHoles';
export type { CvPadFeature, CvHolePair, PcbFeatureBuffers } from './prismCore/padsAndHoles';

export { extractCopperTracesAndNets } from './prismCore/traceEngine';
export type { PrismExtractionStats } from './prismCore/traceEngine';

export {
  detectCopperZoneFromRgba,
  detectCopperZoneAtPoint,
} from './prismCore/zoneDetector';
export type { DetectedCopperZoneResult } from './prismCore/zoneDetector';

export {
  applyCopperEnhancement,
  autoTraceCopperPath,
  extractCvComponentProposals,
  createProposalContactSheets,
  buildComponentFromProposal,
  createFramedScanView,
  snapDetectedComponentsToCvPads,
  cropRegionToBase64,
} from './prismCore/proposalsAndVision';
export type {
  CvComponentProposal,
  ContactSheetItemMeta,
  ProposalContactSheetBatch,
} from './prismCore/proposalsAndVision';
