// Shared plain-data types. No I/O in src/domain.

export type Tier = "auto" | "careful";
export type RuleClass = Tier | "report-only";

/** Rule tiers as stored in config/rule-tiers.json. */
export interface RuleTiers {
  auto: Record<string, string>;
  careful: Record<string, string>;
  reportOnly: { patterns: string[]; rules: Record<string, string> };
  skipPathPatterns: string[];
}

/** A SonarQube issue, normalised from /api/issues/search. */
export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  status: string;
  /** Raw component key, `<projectKey>:<path>`. */
  component: string;
  /** Repo-relative POSIX path ('' for project-level issues). */
  filePath: string;
  line?: number;
  message: string;
  effort?: string;
  effortMinutes: number;
}
