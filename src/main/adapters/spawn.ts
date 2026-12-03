import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

/**
 * Windows 上 npm 全局安装的 CLI 通常只有 .ps1 / .cmd / .cmd shim，
 * Node 的 spawn 无法直接执行它们（会 ENOENT 或需要 shell）。
 * 这里按优先级找出真正的可执行文件，避免依赖 shell:true 带来的转义问题。
 */

const isWin = process.platform === 'win32';

/** 常见全局安装位置，用于在 PATH 缺失时兜底。 */
function fallbackDirs(): string[] {
  const home = os.homedir();
  return [
    path.join(home, 'AppData', 'Roaming', 'npm'),
    path.join(home, 'AppData', 'Local', 'Programs'),
    path.join(home, '.local', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    path.join(home, '.bun', 'bin'),
    path.join(home, '.cargo', 'bin'),
  ];
}

function splitPathDirs(): string[] {
  const raw = process.env.PATH ?? '';
  return raw.split(path.delimiter).filter(Boolean);
}

/**
 * 解析命令到真实可执行文件。
 * 返回 null 表示找不到。
 */
export function resolveExecutable(command: string): string | null {
  const exts = isWin ? ['.exe', '.cmd', '.bat', ''] : [''];

  // 1) 如果给了绝对/相对路径，直接检查
  if (command.includes('/') || command.includes('\\')) {
    for (const ext of exts) {
      const p = command + ext;
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  // 2) 在 PATH 中查找
  const dirs = [...splitPathDirs(), ...fallbackDirs()];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {
        // 权限问题等，跳过
      }
    }
  }
  return null;
}

/**
 * spawn 的真实实现：.exe 直接跑，.cmd/.bat 需要走 cmd.exe，
 * 但参数用数组传递由 Node 处理转义。
 */
export function spawnCommand(
  exe: string,
  args: string[],
  opts: { cwd: string; env?: NodeJS.ProcessEnv }
): ChildProcessWithoutNullStreams {
  const lower = exe.toLowerCase();

  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    // Node 在 Windows 上对 .cmd/.bat 会拒绝直接 spawn，必须经 cmd.exe
    const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', exe, ...args], {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      windowsHide: true,
      windowsVerbatimArguments: false,
    });
    return child as ChildProcessWithoutNullStreams;
  }

  const child = spawn(exe, args, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    windowsHide: true,
  });
  return child as ChildProcessWithoutNullStreams;
}

/**
 * 执行命令并返回输出（一次性，不流式）。
 *
 * 与 spawnCommand 的区别：这个是「跑完拿结果」，用于 --version、models 这类探测。
 * 同样要处理 .cmd/.bat：Node 的 execFile 直接跑 .cmd 会抛 spawn EINVAL，
 * 但 execFile 又不支持 windowsVerbatimArguments，走 cmd.exe /c 时参数里若有
 * 空格会被 cmd 重新解析。这里对探测场景（参数都是简单标识符）是安全的。
 */
export async function execCommand(
  exe: string,
  args: string[],
  opts?: { cwd?: string; timeout?: number }
): Promise<{ stdout: string; stderr: string }> {
  const lower = exe.toLowerCase();
  const isScript = lower.endsWith('.cmd') || lower.endsWith('.bat');
  const comSpec = process.env.ComSpec ?? 'cmd.exe';

  // 用 spawn + 手动收集，而不是 execFile：这样可以复用同一个 .cmd 处理分支
  return new Promise((resolve, reject) => {
    const child = isScript
      ? spawn(comSpec, ['/d', '/s', '/c', exe, ...args], {
          cwd: opts?.cwd,
          windowsHide: true,
        })
      : spawn(exe, args, {
          cwd: opts?.cwd,
          windowsHide: true,
        });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = opts?.timeout
      ? setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          reject(new Error(`命令超时: ${exe} ${args.join(' ')}`));
        }, opts.timeout)
      : null;

    child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr?.on('data', (c: Buffer) => (stderr += c.toString('utf8')));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          new Error(
            `命令失败 (exit ${code}): ${exe} ${args.join(' ')}\n${stderr.trim().slice(0, 500)}`
          )
        );
      }
    });

    // 探测类命令不需要 stdin，立刻关掉防止某些 CLI 等待输入
    try {
      child.stdin?.end();
    } catch {
      /* ignore */
    }
  });
}

/** 把 Buffer 流切成行。 */
export function lineSplitter(onLine: (line: string) => void): {
  push: (chunk: Buffer) => void;
  flush: () => void;
} {
  let buffer = '';
  return {
    push(chunk: Buffer) {
      buffer += chunk.toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);
        if (line.trim()) onLine(line);
      }
    },
    flush() {
      const rest = buffer.trim();
      buffer = '';
      if (rest) onLine(rest);
    },
  };
}
