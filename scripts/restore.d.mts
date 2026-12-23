export function validateBackup(file: string): boolean;
export function restoreBackup(options: {
  file: string;
  databasePath: string;
  backupsDir: string;
  coreUrl?: string;
  skipRunningCheck?: boolean;
}): Promise<{ databasePath: string; source: string; rollbackDir: string | null; integrity: 'ok' }>;
