export type VaultCategory =
  | 'posts'
  | 'pages'
  | 'taxonomies'
  | 'config'
  | 'assets'
  | 'i18n'
  | 'layouts'
  | 'static'
  | 'data'
  | 'archetypes';

export type ConfigFormat = 'yaml' | 'toml' | 'json';

export type FrontMatterFormat = 'yaml' | 'toml';

export type FrontMatterPreset = 'generic' | 'papermod';

export type ServerOutputMode = 'directory' | 'releases' | 'command';

export interface HugoMenuEntry {
  identifier?: string;
  name: string;
  url?: string;
  pageRef?: string;
  weight?: number;
  parent?: string;
  [key: string]: unknown;
}

export interface HugoSiteProfile {
  baseURL: string;
  title: string;
  theme: string | string[] | null;
  defaultContentLanguage: string;
  timeZone: string;
  configPath: string | null;
  configFormat: ConfigFormat | null;
  mainSections: string[];
  sections: string[];
  taxonomies: Record<string, string>;
  permalinks: Record<string, string>;
  goldmarkUnsafe: boolean;
  params: Record<string, unknown>;
  menu: Record<string, HugoMenuEntry[]>;
}

export interface FileManifestEntry {
  /** Normalized vault path, e.g. content/posts/2026-10-24-keyboard/index.md or config/hugo.yaml */
  path: string;
  /** Mapped path relative to Hugo source root, e.g. hugo.yaml */
  serverPath: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  category: VaultCategory;
}

export interface ManifestResponse {
  generatedAt: string;
  siteProfile: HugoSiteProfile;
  files: FileManifestEntry[];
}

export type HealthWarningCode =
  | 'NESTED_GIT_REPO'
  | 'GITLINK_DETECTED'
  | 'GITIGNORE_INCOMPLETE'
  | 'HUGO_VERSION_TOO_OLD'
  | 'HUGO_NOT_FOUND'
  | 'SRC_DIR_WORLD_WRITABLE'
  | 'SRC_DIR_NOT_WRITABLE';

export interface HealthWarning {
  code: HealthWarningCode;
  severity: 'error' | 'warning';
  message: string;
  hint?: string;
}

export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  outputMode: ServerOutputMode;
  hugoVersion: string | null;
  themeMinHugoVersion?: string | null;
  mockBuild: boolean;
  srcDir: string;
  activeRelease: string | null;
  lastBuild: BuildJobSummary | null;
  diskFreeBytes: number | null;
  warnings: HealthWarning[];
  siteProfile: HugoSiteProfile;
}

export interface MoveFileRequest {
  from: string;
  to: string;
  isDirectory?: boolean;
}

export interface MoveFileResponse {
  moved: Array<{ from: string; to: string }>;
}

export type BuildStatus = 'queued' | 'running' | 'success' | 'failed';

export interface BuildJobSummary {
  id: string;
  status: BuildStatus;
  dryRun: boolean;
  force: boolean;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  releaseId: string | null;
  pageCount: number | null;
  fileCount: number | null;
  commitSha: string | null;
  error: string | null;
}

export interface BuildJob extends BuildJobSummary {
  logs: string[];
}

export interface BuildTriggerRequest {
  dryRun?: boolean;
  force?: boolean;
  commitMessage?: string;
}

export interface ReleaseInfo {
  id: string;
  active: boolean;
  createdAt: string;
  sizeBytes: number | null;
}

export interface ReleasesResponse {
  outputMode: ServerOutputMode;
  activeRelease: string | null;
  releases: ReleaseInfo[];
}

export interface RollbackRequest {
  releaseId?: string;
}

export interface RollbackResponse {
  previousRelease: string | null;
  activeRelease: string;
  logs: string[];
}

export interface GitCommitEntry {
  sha: string;
  shortSha: string;
  date: string;
  author: string;
  message: string;
}

export interface GitLogResponse {
  enabled: boolean;
  commits: GitCommitEntry[];
}

export interface GitRestoreRequest {
  sha: string;
  path?: string;
  autoBuild?: boolean;
}

export interface GitRestoreResponse {
  restoredSha: string;
  path: string | null;
  snapshotSha: string | null;
  build?: BuildJobSummary;
}

export interface HugoCoverConfig {
  image?: string;
  alt?: string;
  caption?: string;
  relative?: boolean;
  hidden?: boolean;
  [key: string]: unknown;
}

export interface HugoFrontMatter {
  title?: string;
  date?: string;
  lastmod?: string;
  publishDate?: string;
  expiryDate?: string;
  draft?: boolean;
  slug?: string;
  url?: string;
  weight?: number;
  summary?: string;
  description?: string;
  tags?: string[];
  categories?: string[];
  keywords?: string[];
  aliases?: string[];
  layout?: string;
  placeholder?: string;
  // PaperMod common fields
  ShowToc?: boolean;
  TocOpen?: boolean;
  ShowReadingTime?: boolean;
  ShowWordCount?: boolean;
  ShowShareButtons?: boolean;
  ShowBreadCrumbs?: boolean;
  ShowPostNavLinks?: boolean;
  hideMeta?: boolean;
  comments?: boolean;
  cover?: HugoCoverConfig;
  [key: string]: unknown;
}

export interface ParsedMarkdownDocument {
  hasFrontMatter: boolean;
  format: FrontMatterFormat;
  frontMatter: HugoFrontMatter;
  rawFrontMatter: string;
  body: string;
  lineEnding: '\n' | '\r\n';
  parseError?: string;
}

export type LintSeverity = 'error' | 'warning' | 'info';

export interface LintIssue {
  ruleId: string;
  severity: LintSeverity;
  message: string;
  line?: number;
  fixable: boolean;
  detail?: string;
}

export interface LintOptions {
  /** Vault path of the markdown file, e.g. content/posts/2026-11-01-demo/index.md */
  vaultPath?: string;
  /** Whether Goldmark renderer.unsafe is enabled in site config */
  goldmarkUnsafe?: boolean;
  /** Existing vault relative paths (for checking local image links) */
  existingFiles?: ReadonlySet<string>;
  /** Default timezone (IANA or offset like +08:00) for date fix */
  timeZone?: string;
  /** Optional forbidden substrings or regex strings */
  forbiddenPatterns?: string[];
  /** Whether this file is a content section post (vs _index.md / standalone page) */
  isPost?: boolean;
}

export interface LintResult {
  issues: LintIssue[];
  errorCount: number;
  warningCount: number;
  infoCount: number;
}

export interface FixResult {
  content: string;
  appliedFixes: string[];
  remaining: LintResult;
}

export interface SyncBaselineEntry {
  sha256: string;
  size: number;
  mtimeMs: number;
}

export type SyncActionType =
  | 'push'
  | 'pull'
  | 'delete-remote'
  | 'delete-local'
  | 'conflict'
  | 'unchanged';

export interface SyncDiffItem {
  path: string;
  category: VaultCategory;
  action: SyncActionType;
  local?: SyncBaselineEntry;
  remote?: SyncBaselineEntry;
  base?: SyncBaselineEntry;
  reason: string;
}

export interface SyncPlan {
  items: SyncDiffItem[];
  pushCount: number;
  pullCount: number;
  deleteRemoteCount: number;
  deleteLocalCount: number;
  conflictCount: number;
  unchangedCount: number;
}
