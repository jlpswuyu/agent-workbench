import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import type { FileChange } from '../../shared/types';

const execFileAsync = promisify(execFile);

/**
 * Git worktree 管理。
 *
 * 核心思路：每个任务切一个独立 worktree + 独立分支，多个 agent 并行时
 * 互不踩脚。任务结束后用户可以选择把分支合并回主分支，或者直接丢弃。
 *
 * worktree 放在项目外的独立目录（.workbench/worktrees/<taskId>），
 * 而不是项目内，避免污染仓库、被 git status 扫到、被 agent 自己改到。
 */

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

async function git(cwd: string, args: string[]): Promise<GitResult> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    return { ok: true, stdout, stderr };
  } catch (err: any) {
    return {
      ok: false,
      stdout: err?.stdout?.toString?.() ?? '',
      stderr: err?.stderr?.toString?.() ?? err?.message ?? 'git failed',
    };
  }
}

export async function isGitRepo(dir: string): Promise<boolean> {
  const r = await git(dir, ['rev-parse', '--is-inside-work-tree']);
  return r.ok && r.stdout.trim() === 'true';
}

export async function currentBranch(dir: string): Promise<string | undefined> {
  const r = await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!r.ok) return undefined;
  const b = r.stdout.trim();
  return b && b !== 'HEAD' ? b : undefined;
}

export async function repoRoot(dir: string): Promise<string | undefined> {
  const r = await git(dir, ['rev-parse', '--show-toplevel']);
  return r.ok ? r.stdout.trim() : undefined;
}

/** worktree 根目录：放在用户临时目录下，按项目名隔离。 */
export function worktreeBaseDir(projectPath: string): string {
  const name = path.basename(path.resolve(projectPath)).replace(/[^\w.-]/g, '_');
  return path.join(os.tmpdir(), 'agent-workbench', 'worktrees', name);
}

export async function createWorktree(opts: {
  projectPath: string;
  taskId: string;
  baseBranch: string;
}): Promise<{ worktreePath: string; branch: string }> {
  const { projectPath, taskId, baseBranch } = opts;
  const branch = `wb/${taskId}`;
  const worktreePath = path.join(worktreeBaseDir(projectPath), taskId);

  await fs.mkdir(path.dirname(worktreePath), { recursive: true });

  // -b 建新分支；如果分支已存在（重试场景）则退回到直接 checkout
  let r = await git(projectPath, ['worktree', 'add', '-b', branch, worktreePath, baseBranch]);
  if (!r.ok && /already exists/i.test(r.stderr)) {
    r = await git(projectPath, ['worktree', 'add', worktreePath, branch]);
  }
  if (!r.ok) {
    throw new Error(`创建 worktree 失败: ${r.stderr.trim()}`);
  }

  return { worktreePath, branch };
}

export async function removeWorktree(projectPath: string, worktreePath: string): Promise<void> {
  await git(projectPath, ['worktree', 'remove', '--force', worktreePath]);
  await git(projectPath, ['worktree', 'prune']);
  try {
    await fs.rm(worktreePath, { recursive: true, force: true });
  } catch {
    /* worktree remove 已经处理过 */
  }
}

export async function deleteBranch(projectPath: string, branch: string): Promise<void> {
  await git(projectPath, ['branch', '-D', branch]);
}

/** 统计 worktree 相对基准分支的改动文件。 */
export async function diffStat(worktreePath: string, baseBranch: string): Promise<FileChange[]> {
  // --numstat 输出 "增 删 路径"，二进制文件用 "-"
  const r = await git(worktreePath, ['diff', '--numstat', baseBranch, '--']);
  if (!r.ok) return [];

  // 同时拿到状态（A/M/D/R）
  const nameStatus = await git(worktreePath, ['diff', '--name-status', baseBranch, '--']);
  const statusMap = new Map<string, FileChange['status']>();
  if (nameStatus.ok) {
    for (const line of nameStatus.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const code = parts[0]?.[0];
      const file = parts[parts.length - 1];
      if (!file) continue;
      const st: FileChange['status'] =
        code === 'A' ? 'added' : code === 'D' ? 'deleted' : code === 'R' ? 'renamed' : 'modified';
      statusMap.set(file, st);
    }
  }

  const changes: FileChange[] = [];
  for (const line of r.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [addRaw, delRaw, ...rest] = line.split('\t');
    const file = rest.join('\t');
    if (!file) continue;
    changes.push({
      path: file,
      status: statusMap.get(file) ?? 'modified',
      additions: addRaw === '-' ? 0 : Number(addRaw) || 0,
      deletions: delRaw === '-' ? 0 : Number(delRaw) || 0,
    });
  }

  // git diff 不包含「未跟踪的新文件」——agent 新建文件是最常见的情况，
  // 漏掉会让用户以为任务什么都没做。这里单独补上。
  const untracked = await git(worktreePath, ['ls-files', '--others', '--exclude-standard']);
  if (untracked.ok && untracked.stdout.trim()) {
    for (const file of untracked.stdout.trim().split(/\r?\n/)) {
      if (!file.trim()) continue;
      if (changes.some((c) => c.path === file)) continue;
      let additions = 0;
      try {
        const abs = path.join(worktreePath, file);
        const stat = await fs.stat(abs);
        if (stat.size <= 512 * 1024) {
          const content = await fs.readFile(abs, 'utf8');
          additions = content.split(/\r?\n/).length;
          if (content.endsWith('\n')) additions -= 1;
        }
      } catch {
        additions = 0;
      }
      changes.push({ path: file, status: 'added', additions, deletions: 0 });
    }
  }

  return changes;
}

/** 完整 diff 文本（含未提交改动与未跟踪新文件）。 */
export async function fullDiff(worktreePath: string, baseBranch: string): Promise<string> {
  const r = await git(worktreePath, ['diff', baseBranch, '--']);
  let out = r.ok ? r.stdout : '';

  // git diff 不含未跟踪文件。agent 新建文件很常见，这里把内容以
  // 标准 diff 的「全新增」形式拼出来，用户在审阅里能直接看到写了什么。
  const untracked = await git(worktreePath, ['ls-files', '--others', '--exclude-standard']);
  if (untracked.ok && untracked.stdout.trim()) {
    const files = untracked.stdout.trim().split(/\r?\n/).filter(Boolean);
    for (const file of files) {
      let content = '';
      try {
        const abs = path.join(worktreePath, file);
        const stat = await fs.stat(abs);
        if (stat.size > 512 * 1024) {
          out += `\ndiff --git a/${file} b/${file}\n新文件（${Math.round(stat.size / 1024)} KB，过大未展开）\n`;
          continue;
        }
        content = await fs.readFile(abs, 'utf8');
      } catch {
        out += `\ndiff --git a/${file} b/${file}\n新文件（无法读取）\n`;
        continue;
      }

      const lines = content.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

      out += `\ndiff --git a/${file} b/${file}\n`;
      out += `new file\n--- /dev/null\n+++ b/${file}\n`;
      out += `@@ -0,0 +1,${lines.length} @@\n`;
      out += lines.map((l) => `+${l}`).join('\n');
      out += '\n';
    }
  }

  return out;
}

/** 分支上的提交列表。 */
export async function branchCommits(
  projectPath: string,
  baseBranch: string,
  branch: string
): Promise<{ sha: string; subject: string }[]> {
  const r = await git(projectPath, ['log', '--format=%h\t%s', `${baseBranch}..${branch}`]);
  if (!r.ok) return [];
  return r.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, ...rest] = line.split('\t');
      return { sha, subject: rest.join('\t') };
    });
}

/**
 * 把 worktree 里 agent 留下的改动提交到它自己的分支。
 *
 * 为什么需要这一步：agent 在 worktree 里改文件通常只是写盘，不会自己 commit。
 * 如果直接 merge 分支，git 会说 "Already up to date"——分支指针压根没动，
 * 用户以为合并了，实际改动全丢在 worktree 的工作区里。
 *
 * 返回是否产生了新提交。
 */
export async function commitWorktreeChanges(
  worktreePath: string,
  message: string
): Promise<{ committed: boolean; error?: string }> {
  const st = await git(worktreePath, ['status', '--porcelain']);
  if (!st.ok) return { committed: false, error: st.stderr.trim() };
  if (!st.stdout.trim()) return { committed: false };

  const add = await git(worktreePath, ['add', '-A']);
  if (!add.ok) return { committed: false, error: add.stderr.trim() };

  // -c user.* 兜底：用户可能没配 git 身份，直接 commit 会失败
  const commit = await git(worktreePath, [
    '-c',
    'user.name=Agent Workbench',
    '-c',
    'user.email=workbench@localhost',
    'commit',
    '-m',
    message,
  ]);
  if (!commit.ok) return { committed: false, error: commit.stderr.trim() };
  return { committed: true };
}

/**
 * 把任务分支合并回基准分支。
 * 失败时（冲突）会中止 merge 并返回错误，不留下半成品状态。
 */
export async function mergeBranch(opts: {
  projectPath: string;
  baseBranch: string;
  taskBranch: string;
  /** 提供时，合并前先把 worktree 改动提交掉 */
  worktreePath?: string;
  commitMessage?: string;
}): Promise<{ ok: boolean; message: string }> {
  const { projectPath, baseBranch, taskBranch, worktreePath, commitMessage } = opts;

  // 0) 先确保 worktree 的改动进了分支，否则 merge 无事可做
  if (worktreePath) {
    const c = await commitWorktreeChanges(worktreePath, commitMessage ?? `workbench: ${taskBranch}`);
    if (c.error) {
      return { ok: false, message: `提交任务改动失败: ${c.error}` };
    }
  }

  // 当前必须在 baseBranch 上
  const cur = await currentBranch(projectPath);
  if (cur !== baseBranch) {
    const co = await git(projectPath, ['checkout', baseBranch]);
    if (!co.ok) {
      return { ok: false, message: `切换到 ${baseBranch} 失败: ${co.stderr.trim()}` };
    }
  }

  // 有未提交改动时拒绝合并，避免用户工作丢失
  const st = await git(projectPath, ['status', '--porcelain']);
  if (st.ok && st.stdout.trim()) {
    return {
      ok: false,
      message: '项目当前有未提交的改动，请先提交或暂存后再合并',
    };
  }

  const merge = await git(projectPath, ['merge', '--no-ff', '-m', `merge ${taskBranch}`, taskBranch]);
  if (!merge.ok) {
    await git(projectPath, ['merge', '--abort']);
    return { ok: false, message: `合并冲突: ${merge.stderr.trim()}` };
  }

  return { ok: true, message: merge.stdout.trim() || '合并成功' };
}
