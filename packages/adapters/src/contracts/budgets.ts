export const defaultLimits = Object.freeze({
  maxInputBytes: 2 * 1024 * 1024,
  maxInventoryBytes: 16 * 1024 * 1024,
  maxRecordBytes: 1024 * 1024,
  maxStreamBytes: 4 * 1024 * 1024 * 1024,
  maxDepth: 32,
  maxRows: 10_000_000,
  maxAccounts: 2_000_000,
  maxOutputBytes: 32 * 1024 * 1024,
  maxScratchBytes: 8 * 1024 * 1024 * 1024,
  maxImportMs: 60 * 60 * 1000,
  maxImportErrors: 100,
});

export const maxInventoryRows = 12_000_000;
export const maxInventoryStreamBytes = 6 * 1024 * 1024 * 1024;

export const maxAccountChildren = 4096;

// The in-memory line reader cannot use the full stream budget without a disk index.
export const inventoryLineMemoryLimits = Object.freeze({
  maxPayloadBytes: 32 * 1024 * 1024,
  maxRows: 100_000,
});

export type InventoryCountLimits = {
  maxRows?: number;
  maxAccounts?: number;
};
