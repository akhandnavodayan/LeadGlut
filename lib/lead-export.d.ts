export declare const CSV_HEADERS: string[];
export declare function formatCellValue(
  value: unknown,
  options?: { allowSignedPhone?: boolean },
): string;
export declare function serializeLeadCsvRow(lead: Record<string, unknown>): string;
export declare function iterateLeadsCsvChunks(
  leads?: Array<Record<string, unknown>>,
  chunkSize?: number,
): Generator<string, void, unknown>;
export declare function buildLeadsCsv(leads: Array<Record<string, unknown>>): string;
