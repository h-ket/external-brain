export const IMPORT_TABLES: string[];
export function readExportFile(file: string): Record<string, unknown>;
export function importExportData(
  db: import('node:sqlite').DatabaseSync,
  payload: Record<string, unknown>,
): Record<string, number>;
