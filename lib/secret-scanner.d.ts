export interface SecretFinding {
  source: string;
  line: number;
  ruleId: string;
  label: string;
  preview: string;
}

export function scanTextForSecrets(text: string, sourceLabel?: string): SecretFinding[];

export function scanRepositorySecrets(options?: {
  repoDir?: string;
  scanHistory?: boolean;
  historyLimit?: number;
  scanBuiltBundles?: boolean;
  stagedOnly?: boolean;
}): {
  clean: boolean;
  filesScanned: number;
  commitsScanned: number;
  bundleFilesScanned: number;
  findings: SecretFinding[];
};
