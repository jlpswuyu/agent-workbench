/**
 * 持久化验证。
 *
 * 模拟两次「应用启动」：
 *   1) 第一次：跑一个任务到底，再故意留一个 "running" 状态的假任务
 *   2) 第二次：新建 TaskStore/Scheduler，hydrate 后检查
 *        - 完成的任务恢复且状态正确
 *        - 被打断的任务变成 interrupted
 *        - 事件能从磁盘读回来
 */
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { TaskScheduler } = require('./dist/main/core/scheduler.js');
const { TaskStore } = require('./dist/main/core/store.js');
const { newId } = require('./dist/main/adapters/util.js');

const REPO = path.resolve(__dirname, '..', '.wb-persist-repo');
const DATA = path.join(os.tmpdir(), 'wb-persist-test-' + Date.now());

function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function makeRepo() {
  if (fs.existsSync(REPO)) fs.rmSync(REPO, { recursive: true, force: true });
  fs.mkdirSync(REPO, { recursive: true });
  sh(REPO, 'init', '-q', '-b', 'main');
  sh(REPO, 'config', 'user.email', 't@e.com');
  sh(REPO, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(REPO, 'app.py'), "def greet(name):\n    return 'hi ' + name\n");
  sh(REPO, 'add', '-A');
  sh(REPO, 'commit', '-q', '-m', 'initial');
}

async function main() {
  let failures = 0;
  const check = (cond, label, extra) => {
    console.log(`  ${cond ? '✓' : '✕'} ${label}${extra ? '  — ' + extra : ''}`);
    if (!cond) failures++;
  };

  makeRepo();
  console.log(`数据目录: ${DATA}\n`);

  // ================= 第一次启动 =================
  console.log('[第一次启动]');
  const store1 = new TaskStore(DATA);
  const s1 = new TaskScheduler({ store: store1 });
  await s1.hydrate();

  // 1) 真跑一个任务
  console.log('  跑一个真实任务…');
  const done = await s1.create({
    prompt: 'Create a file named persisted.txt containing exactly: PERSISTED. Do nothing else.',
    agent: 'opencode',
    model: 'opencode-go/glm-5.3-flash',
    projectPath: REPO,
    useWorktree: true,
  });

  const finished = await new Promise((resolve) => {
    const t = setInterval(() => {
      const cur = s1.get(done.id);
      if (cur && ['done', 'failed', 'cancelled', 'interrupted'].includes(cur.status)) {
        clearInterval(t);
        resolve(cur);
      }
    }, 300);
    setTimeout(() => {
      clearInterval(t);
      resolve(s1.get(done.id));
    }, 180000);
  });
  check(finished.status === 'done', '任务正常完成', `status=${finished.status}`);
  check(finished.eventCount > 0, '产生了事件', `count=${finished.eventCount}`);
  check(Boolean(finished.worktreePath), '有 worktree');

  // 等最后一次落盘
  await new Promise((r) => setTimeout(r, 600));

  // 2) 手动塞一个「运行中」的任务，模拟应用被杀
  console.log('  模拟一个被中断的任务…');
  const orphanId = newId('task');
  const orphan = {
    id: orphanId,
    title: '会被中断的任务',
    prompt: '这是一个模拟任务',
    agent: 'opencode',
    model: 'opencode-go/glm-5.3-flash',
    projectPath: REPO,
    worktreePath: path.join(os.tmpdir(), 'fake-wt', orphanId),
    branch: `wb/${orphanId}`,
    baseBranch: 'main',
    status: 'running',
    createdAt: Date.now() - 5000,
    startedAt: Date.now() - 4000,
    usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, durationMs: 0 },
    eventCount: 3,
  };
  const indexFile = path.join(DATA, 'tasks', 'index.json');
  const idx = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  idx.push(orphan);
  fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2));

  console.log(`  磁盘上任务数: ${idx.length}\n`);

  // ================= 第二次启动 =================
  console.log('[第二次启动 — 模拟重启]');
  const store2 = new TaskStore(DATA);
  const s2 = new TaskScheduler({ store: store2 });
  const result = await s2.hydrate();

  check(result.restored === 2, '恢复了两个任务', `restored=${result.restored}`);
  check(result.interrupted === 1, '识别出一个被中断的任务', `interrupted=${result.interrupted}`);

  const restoredDone = s2.get(done.id);
  check(Boolean(restoredDone), '完成的那个任务还在');
  if (restoredDone) {
    check(restoredDone.status === 'done', '状态仍是 done', restoredDone.status);
    check(restoredDone.usage.inputTokens > 0, '用量保留', `in=${restoredDone.usage.inputTokens}`);
    check(
      Array.isArray(restoredDone.changes) && restoredDone.changes.some((c) => c.path === 'persisted.txt'),
      '改动记录保留',
      (restoredDone.changes || []).map((c) => c.path).join(',')
    );
    check(restoredDone.branch === finished.branch, '分支名保留');

    // 关键：日志能从磁盘读回来
    const evs = await s2.getEventsWithHistory(done.id);
    check(evs.length > 0, '日志可从磁盘读回', `${evs.length} 条`);
    const hasText = evs.some((e) => e.type === 'text' && e.text);
    check(hasText, '日志里保留了 agent 的输出文本');
  }

  const restoredOrphan = s2.get(orphanId);
  check(Boolean(restoredOrphan), '被中断的任务也恢复了');
  if (restoredOrphan) {
    check(restoredOrphan.status === 'interrupted', '状态变成 interrupted', restoredOrphan.status);
    check(Boolean(restoredOrphan.error), '带上了中断说明');
    check(Boolean(restoredOrphan.worktreePath), 'worktree 信息保留（现场不丢）');
  }

  // 损坏文件的容错：写坏 index.json 后应能启动
  console.log('\n[容错]');
  fs.writeFileSync(indexFile, '{ 这不是合法 JSON');
  const s3 = new TaskScheduler({ store: new TaskStore(DATA) });
  let threw = false;
  try {
    await s3.hydrate();
  } catch {
    threw = true;
  }
  check(!threw, 'index.json 损坏时不崩溃');
  check(s3.list().length === 0, '损坏时降级为空列表');

  // 清理
  console.log('\n[清理]');
  try {
    const root = sh(REPO, 'rev-parse', '--show-toplevel');
    if (finished.worktreePath) {
      execFileSync('git', ['worktree', 'remove', '--force', finished.worktreePath], { cwd: REPO, stdio: 'ignore' });
    }
    void root;
  } catch {
    /* ignore */
  }
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.rmSync(REPO, { recursive: true, force: true });

  console.log(failures === 0 ? '\n=== 持久化验证通过 ===' : `\n=== 失败 ${failures} 项 ===`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
