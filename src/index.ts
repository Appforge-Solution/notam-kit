/**
 * notam-kit — zero-dependency NOTAM parsing, Q-code classification, schedule
 * evaluation, chain resolution and RFC 7946 GeoJSON for ICAO Annex 15,
 * US Domestic, FAA GeoJSON and AIXM 5.1 inputs.
 *
 * This entry point uses no Node.js APIs and runs in Node 22+, Bun, Deno,
 * browsers and Cloudflare Workers.
 */

export { VERSION } from "./version.js";

export type {
  LatLon,
  Notam,
  NotamBatch,
  NotamCategory,
  NotamFormat,
  NotamIssue,
  NotamShape,
  NotamSource,
  NotamType,
  QCodeInfo,
  QualifierLine,
  Severity,
  VerticalKind,
  VerticalLimit,
  VerticalReference,
} from "./types.js";
export { NotamParseError } from "./types.js";

export {
  assembleNotam,
  domesticKeyword,
  formatNotamId,
  parseNotam,
  parseNotamFeed,
  parseNotamId,
  parseQualifierLine,
  type FeedParseOptions,
  type NotamId,
  type NotamParts,
  type ParseOptions,
} from "./parser.js";

export {
  Q_CONDITIONS,
  Q_SUBJECTS,
  SEVERITIES,
  categoryForSubject,
  decodeQCode,
  inferDomesticQCode,
  isSeverity,
  normalizeQCode,
  severityFor,
  severityRank,
} from "./qcode.js";

export {
  evaluateSchedule,
  parseSchedule,
  type Activity,
  type CalendarDay,
  type HolidayCalendar,
  type ContinuousClause,
  type DateRange,
  type EvaluateOptions,
  type MonthDay,
  type RecurringClause,
  type Schedule,
  type ScheduleClause,
  type TimeOfDay,
  type TimeSpan,
} from "./schedule.js";
export { solarEventUtcMinutes } from "./sun.js";

export { FEET_PER_METRE, findVerticalRange, parseVerticalLimit } from "./vertical.js";
export { parseDateTimeGroup, parseIsoUtc, parseNotamTime, type NotamTime } from "./time.js";
export { findCoordinates, parseCoordinatePairAt, parseQLocation, type CoordinateMatch } from "./coords.js";

export {
  EARTH_RADIUS_NM,
  circleRings,
  densifyGreatCircle,
  destinationPoint,
  distanceNm,
  distanceToPlanarEdgeNm,
  distanceToPolylineNm,
  distanceToSegmentNm,
  isValidPosition,
  normalizeLon,
  pointInPolygon,
  splitAtAntimeridian,
  splitPolygonAtAntimeridian,
} from "./geo.js";

export {
  extractNotamGeometry,
  extractTextShapes,
  qLineShapes,
  shapesToGeometry,
  toFeature,
  toGeoJSON,
  type GeometryOptions,
  type GeometrySource,
  type NotamFeature,
  type NotamFeatureCollection,
  type NotamFeatureProperties,
  type NotamGeometry,
  type ToGeoJsonOptions,
} from "./geometry.js";

export {
  NotamStore,
  evaluateNotamActivity,
  filterNotams,
  isNotamActive,
  notamAltitudeBand,
  notamDistanceNm,
  notamIntersectsCorridor,
  notamKey,
  resolveNotamSet,
  type ActivityOptions,
  type AltitudeBand,
  type KeyCollision,
  type KeyNamespace,
  type KeyOptions,
  type NotamFilter,
  type ResolvedNotamSet,
  type RouteCorridor,
  type SupersededNotam,
} from "./store.js";

export { MAX_GEOMETRY_COORDINATES, geometryToShapes, gmlShapes, parseAixmBasicMessage, parseFaaGeoJson, renderIcaoText } from "./adapters.js";
export { XmlParseError, parseXml, type XmlElement, type XmlOptions } from "./xml.js";

export type {
  Feature,
  FeatureCollection,
  Geometry,
  GeometryCollection,
  LineStringGeometry,
  MultiPointGeometry,
  MultiPolygonGeometry,
  PointGeometry,
  PolygonGeometry,
  Position,
} from "./geojson.js";
