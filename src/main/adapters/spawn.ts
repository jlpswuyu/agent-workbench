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
  const env = cleanChildEnv(opts.env);

  if (lower.endsWith('.cmd') || lower.endsWith('.bat')) {
    // Node 在 Windows 上对 .cmd/.bat 会拒绝直接 spawn，必须经 cmd.exe
    const child = spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', exe, ...args], {
      cwd: opts.cwd,
      env,
      windowsHide: true,
      windowsVerbatimArguments: false,
    });
    return child as ChildProcessWithoutNullStreams;
  }

  const child = spawn(exe, args, {
    cwd: opts.cwd,
    env,
    windowsHide: true,
  });
  return child as ChildProcessWithoutNullStreams;
}

/**
 * 清理会干扰子 CLI 的环境变量。
 *
 * Electron 主进程启动的子进程会继承一批 Electron 专属变量，其中这几个
 * 会破坏基于 Node 的 CLI（如 opencode、claude）：
 *
 *  - ELECTRON_RUN_AS_NODE：让 electron 二进制以纯 Node 模式跑，
 *    但更麻烦的是某些 CLI 的内部启动器看到它会改变行为
 *  - NODE_OPTIONS：可能带上 Electron 自己的 --require 注入，
 *    导致子进程加载不属于它的模块而崩溃
 *  - ELECTRON_NO_ATTACH_CONSOLE / ELECTRON_FORCE_IS_PACKAGED 等同理
 *
 * 另外处理 $HOME/.local/share/opencode 不可写的问题（详见
 * OPENCODE_SAFE_DATA 的注释）。
 */
export function cleanChildEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };

  for (const key of Object.keys(env)) {
    if (key.startsWith('ELECTRON_')) delete env[key];
    if (key === 'NODE_OPTIONS') delete env[key];
    if (key === 'npm_config_prefix') delete env[key];
  }

  // 确保 HOME 有值：部分 CLI 用 HOME 找配置目录，Windows 上默认只有 USERPROFILE
  if (!env.HOME && env.USERPROFILE) env.HOME = env.USERPROFILE;

  return env;
}

/**
 * 已经存在的诊断证据：opencode 在 Electron 里以
 *   Unknown: FileSystem.open (C:\Users\...\.local\share\opencode\log\opencode.log)
 * 失败退出，而同一台机器的普通终端里完全正常。
 * 我们无法在受控环境复现（Electron 在这里起不来），所以不去猜根因，
 * 而是从行为上绕开：给子进程一套独立的数据目录，让它不再碰那个路径。
 *
 * 用 OPENCODE_DSH_HOME 可以覆盖默认位置。
 */
export function ensureOpencodeDataDir(): string | undefined {
  if (process.env.OPENCODE_DSH_HOME) return process.env.OPENCODE_DSH_HOME;
  try {
    const fs = require('node:fs') as typeof import('node:fs');
    const base =
      process.env.APPDATA ??
      process.env.LOCALAPPDATA ??
      (process.env.USERPROFILE ? `${process.env.USERPROFILE}\\AppData\\Roaming` : undefined);
    if (!base) return undefined;

    const dir = `${base}\\agent-workbench\\opencode-home`;
    for (const sub of ['data', 'config', 'cache', 'state']) {
      fs.mkdirSync(`${dir}\\${sub}`, { recursive: true });
    }

    // 登录凭据必须带过来，否则会掉回只有免费模型的 12 个，
    // 用户会以为「订阅没生效」。只复制一次，之后以新位置为准。
    const authDst = `${dir}\\data\\opencode\\auth.json`;
    if (!fs.existsSync(authDst)) {
      const home = process.env.USERPROFILE || process.env.HOME;
      const candidates = [
        home ? `${home}\\.local\\share\\opencode\\auth.json` : '',
        process.env.XDG_DATA_HOME ? `${process.env.XDG_DATA_HOME}\\opencode\\auth.json` : '',
      ].filter(Boolean);

      for (const src of candidates) {
        try {
          if (fs.existsSync(src)) {
            fs.mkdirSync(require('node:path').dirname(authDst), { recursive: true });
            fs.copyFileSync(src, authDst);
            break;
          }
        } catch {
          // 单个候选失败不影响继续尝试
        }
      }
    }

    return dir;
  } catch {
    return undefined;
  }
}

/** 把 XDG 变量指向独立目录；opencode 认这套变量。 */
export function applyOpencodeEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dir = ensureOpencodeDataDir();
  if (!dir) return base;
  return {
    ...base,
    XDG_DATA_HOME: `${dir}\\data`,
    XDG_CONFIG_HOME: `${dir}\\config`,
    XDG_CACHE_HOME: `${dir}\\cache`,
    XDG_STATE_HOME: `${dir}\\state`,
  };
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
  opts?: { cwd?: string; timeout?: number; env?: NodeJS.ProcessEnv }
): Promise<{ stdout: string; stderr: string }> {
  const lower = exe.toLowerCase();
  const isScript = lower.endsWith('.cmd') || lower.endsWith('.bat');
  const comSpec = process.env.ComSpec ?? 'cmd.exe';
  const env = cleanChildEnv(opts?.env);

  // 用 spawn + 手动收集，而不是 execFile：这样可以复用同一个 .cmd 处理分支
  return new Promise((resolve, reject) => {
    const child = isScript
      ? spawn(comSpec, ['/d', '/s', '/c', exe, ...args], {
          cwd: opts?.cwd,
          env,
          windowsHide: true,
        })
      : spawn(exe, args, {
          cwd: opts?.cwd,
          env,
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
