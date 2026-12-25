export const DEFAULT_RELEASE_INFO = {
  releaseVersion: "v2.2.0",
  minBackendVersion: "v2.2.0",
  minClientVersion: "v2.2.0",
  skillVersion: "v2.2.0",
  repo: "Akira362680164/wardrobe-outfit-pwa",
} as const;

export function getRuntimeReleaseVersion(): string {
  return process.env.RELEASE_VERSION?.trim() || DEFAULT_RELEASE_INFO.releaseVersion;
}

export function getRuntimeGitCommit(): string | null {
  return process.env.GIT_COMMIT?.trim() || null;
}
