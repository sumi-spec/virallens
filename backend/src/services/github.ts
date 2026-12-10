export interface GitHubFile {
  path: string;
  content: string;
}

export interface GitHubImportResult {
  owner: string;
  repo: string;
  branch: string;
  displayName: string;
  files: GitHubFile[];
  skippedCount: number;
}

const VALID_SEGMENT = /^[A-Za-z0-9_.-]+$/;
const MAX_SINGLE_FILE_BYTES = 200 * 1024;
const MAX_TOTAL_BYTES = 600 * 1024;
const DEFAULT_MAX_FILES = 25;

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'coverage',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  'target',
]);

const IGNORED_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'cargo.lock',
  'poetry.lock',
]);

const ALLOWED_EXTENSIONS = new Set([
  '.md',
  '.mdx',
  '.txt',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.rb',
  '.php',
  '.cs',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.sql',
  '.prisma',
  '.json',
  '.yml',
  '.yaml',
  '.toml',
  '.xml',
  '.html',
  '.css',
  '.scss',
  '.sh',
  '.bash',
  '.ps1',
  '.example',
  '.gitignore',
  '.dockerignore',
]);

const ALLOWED_BASENAMES = new Set([
  'readme',
  'license',
  'makefile',
  'dockerfile',
  'procfile',
]);

function isAllowedTextPath(filePath: string): boolean {
  const parts = filePath.split('/');
  if (parts.some((p) => IGNORED_DIRS.has(p.toLowerCase()))) return false;
  const base = parts[parts.length - 1].toLowerCase();
  if (IGNORED_FILES.has(base)) return false;
  if (ALLOWED_BASENAMES.has(base)) return true;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return ALLOWED_EXTENSIONS.has(base.slice(dotIdx));
}

export function parseGitHubInput(
  rawInput: string,
  explicitBranch?: string,
  explicitPath?: string
): { owner: string; repo: string; branch?: string; path?: string; isBlob?: boolean } {
  const trimmed = rawInput.trim().replace(/\.git$/i, '');
  let owner = '';
  let repo = '';
  let branch = explicitBranch?.trim() || undefined;
  let subPath = explicitPath?.trim().replace(/^\/+|\/+$/g, '') || undefined;
  let isBlob = false;

  if (/^https?:\/\//i.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error('Invalid GitHub URL.');
    }
    if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com') {
      throw new Error('Only github.com repository URLs are supported.');
    }
    const segs = url.pathname.split('/').filter(Boolean);
    if (segs.length < 2) {
      throw new Error('Provide a GitHub repository URL like https://github.com/owner/repo.');
    }
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
    if (segs.length >= 4 && (segs[2] === 'tree' || segs[2] === 'blob')) {
      branch = branch || decodeURIComponent(segs[3]);
      isBlob = segs[2] === 'blob';
      if (segs.length > 4 && !subPath) {
        subPath = segs.slice(4).map(decodeURIComponent).join('/');
      }
    }
  } else {
    const segs = trimmed.split('/').filter(Boolean);
    if (segs.length < 2) {
      throw new Error('Provide a GitHub URL or owner/repo shorthand.');
    }
    owner = segs[0];
    repo = segs[1];
    if (segs.length > 2 && !subPath) {
      subPath = segs.slice(2).join('/');
    }
  }

  if (!VALID_SEGMENT.test(owner) || !VALID_SEGMENT.test(repo)) {
    throw new Error('Invalid GitHub owner or repository name.');
  }

  return { owner, repo, branch, path: subPath, isBlob };
}

function buildHeaders(token?: string, raw = false): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'ViralLens-MVP',
    Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
  };
  const authToken = token?.trim() || process.env.GITHUB_TOKEN?.trim();
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  return headers;
}

async function fetchGitHubJson<T>(url: string, token?: string): Promise<T> {
  const res = await fetch(url, { headers: buildHeaders(token, false) });
  if (res.status === 404) {
    throw new Error('Repository, branch, or path not found on GitHub (if private, provide a personal access token).');
  }
  if (res.status === 401 || res.status === 403) {
    throw new Error('GitHub API access denied or rate-limited. Provide a valid GitHub personal access token.');
  }
  if (!res.ok) {
    throw new Error(`GitHub API request failed with status ${res.status}.`);
  }
  return (await res.json()) as T;
}

async function fetchGitHubRawFile(
  owner: string,
  repo: string,
  branch: string,
  filePath: string,
  token?: string
): Promise<string> {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, { headers: buildHeaders(token, true) });
  if (!res.ok) {
    throw new Error(`Could not fetch file "${filePath}" from GitHub (status ${res.status}).`);
  }
  return await res.text();
}

export async function fetchGitHubSource(options: {
  repoUrl: string;
  branch?: string;
  path?: string;
  maxFiles?: number;
  token?: string;
}): Promise<GitHubImportResult> {
  const parsed = parseGitHubInput(options.repoUrl, options.branch, options.path);
  const { owner, repo, token } = { ...parsed, token: options.token };

  const repoMeta = await fetchGitHubJson<{ default_branch: string }>(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    token
  );
  const branch = parsed.branch || repoMeta.default_branch || 'main';
  const maxFiles = Math.min(Math.max(options.maxFiles || DEFAULT_MAX_FILES, 1), 50);

  if (parsed.isBlob && parsed.path) {
    const content = await fetchGitHubRawFile(owner, repo, branch, parsed.path, token);
    if (!content.trim()) {
      throw new Error('The selected GitHub file is empty.');
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_SINGLE_FILE_BYTES) {
      throw new Error('The selected GitHub file exceeds the 200 KB per-file import limit.');
    }
    return {
      owner,
      repo,
      branch,
      displayName: `${owner}/${repo}/${parsed.path} (${branch})`,
      files: [{ path: parsed.path, content }],
      skippedCount: 0,
    };
  }

  const treeData = await fetchGitHubJson<{
    tree: { path: string; type: string; size?: number }[];
    truncated?: boolean;
  }>(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    token
  );

  const prefix = parsed.path ? `${parsed.path}/` : '';
  const matchingBlobs = treeData.tree.filter((item) => {
    if (item.type !== 'blob') return false;
    if (parsed.path && item.path !== parsed.path && !item.path.startsWith(prefix)) return false;
    return true;
  });

  const eligible = matchingBlobs.filter(
    (item) => isAllowedTextPath(item.path) && (item.size ?? 0) <= MAX_SINGLE_FILE_BYTES
  );

  if (!eligible.length) {
    throw new Error('No supported text or code files found at that GitHub repository/path.');
  }

  // Prioritize README/documentation files first, then source files in tree order.
  eligible.sort((a, b) => {
    const aReadme = /(^|\/)readme(\.|$)/i.test(a.path) ? 0 : 1;
    const bReadme = /(^|\/)readme(\.|$)/i.test(b.path) ? 0 : 1;
    if (aReadme !== bReadme) return aReadme - bReadme;
    return a.path.localeCompare(b.path);
  });

  const selected = eligible.slice(0, maxFiles);
  const files: GitHubFile[] = [];
  let totalBytes = 0;

  for (const item of selected) {
    const content = await fetchGitHubRawFile(owner, repo, branch, item.path, token);
    if (!content.trim() || content.includes('\u0000')) continue;
    const bytes = Buffer.byteLength(content, 'utf8');
    if (totalBytes + bytes > MAX_TOTAL_BYTES) break;
    totalBytes += bytes;
    files.push({ path: item.path, content });
  }

  if (!files.length) {
    throw new Error('Could not extract readable UTF-8 text from the selected GitHub files.');
  }

  const labelPath = parsed.path ? `/${parsed.path}` : '';
  return {
    owner,
    repo,
    branch,
    displayName: `${owner}/${repo}${labelPath} (${branch})`,
    files,
    skippedCount: matchingBlobs.length - files.length,
  };
}
