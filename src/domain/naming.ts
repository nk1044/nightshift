export const BRANCH_PREFIX = "night-crew/";

export function branchForIssue(issueKey: string): string {
  return `${BRANCH_PREFIX}${issueKey}`;
}

/** Returns the SonarQube issue key encoded in a Night Crew branch name, or null for other branches. */
export function issueKeyFromBranch(branch: string): string | null {
  if (!branch.startsWith(BRANCH_PREFIX)) return null;
  const key = branch.slice(BRANCH_PREFIX.length);
  return key.length > 0 ? key : null;
}

/** Subject prefix of every harness commit; the idempotency probe greps for it. */
export function commitMarker(issueKey: string): string {
  return `night-crew(${issueKey})`;
}
