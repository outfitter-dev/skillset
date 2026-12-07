export {
  classifyTarget,
  isWritable,
  type Classification,
  type Fingerprint,
  type Target,
  type WriteRecord,
} from "./classify";
export { applyWrites, StaleTargetError, WriteSetError, type WriterFs } from "./apply";
export { editJson, type EditResult, type JsonEdit, type JsonPath, type JsonValue } from "./json";
export { defaultMarkers, readManagedBlock, setManagedBlock, type BlockMarkers } from "./markdown";
export { lineDiff, planWrites, type Plan, type PlannedWrite, type Refusal } from "./plan";
