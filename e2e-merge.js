/**
 * 合并闭环验证：
 *   建任务 → agent 改文件 → 审阅 diff → 合并回主分支 → 验证文件真的进了主仓库
 */
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { TaskScheduler } = require('./dist/main/core/scheduler.js');

const REPO = path.resolve(__dirname, '..', '.wb-test-repo');

function git(...args) {
  return execFileSync('git', args, { cwd: REPO, encoding: 'utf8' }).trim();
}

async function main() {
  const sched = new TaskScheduler();

  // 确保主仓库干净
  const dirty = git('status', '--porcelain');
  if (dirty) {
    console.log('主仓库有未提交改动，先清理：');
    console.log(dirty);
  }

  console.log('[1] 创建任务并执行…');
  const task = await sched.create({
    prompt: 'Create a file named merged.txt containing exactly: MERGED_OK. Do nothing else.',
    agent: 'opencode',
    model: 'opencode-go/glm-5.3-flash',
    projectPath: REPO,
    useWorktree: true,
  });

  const final = await new Promise((resolve) => {
    const timer = setInterval(() => {
      const t = sched.get(task.id);
      if (t && ['done', 'failed', 'cancelled'].includes(t.status)) {
        clearInterval(timer);
        resolve(t);
      }
    }, 300);
    setTimeout(() => {
      clearInterval(timer);
      resolve(sched.get(task.id));
    }, 180000);
  });

  console.log(`    状态: ${final.status}`);
  if (final.status !== 'done') {
    console.log(`    错误: ${final.error}`);
    await sched.remove(task.id);
    process.exit(1);
  }

  console.log('[2] 审阅改动…');
  const diff = await sched.getDiff(task.id);
  console.log(`    改动文件: ${diff.changes.map((c) => `${c.path}(+${c.additions})`).join(', ')}`);
  console.log(`    diff 行数: ${diff.unifiedDiff.split('\n').length}`);

  // 合并前：主仓库不应有这个文件
  const beforeExists = fs.existsSync(path.join(REPO, 'merged.txt'));
  console.log(`[3] 合并前主仓库有 merged.txt: ${beforeExists} ${beforeExists ? '✕' : '✓'}`);

  console.log('[4] 执行合并…');
  const result = await sched.merge(task.id);
  console.log(`    ok=${result.ok}`);
  console.log(`    message=${result.message.slice(0, 300)}`);

  // 合并后：文件应该在主仓库
  const afterExists = fs.existsSync(path.join(REPO, 'merged.txt'));
  const content = afterExists ? fs.readFileSync(path.join(REPO, 'merged.txt'), 'utf8').trim() : '';
  console.log(`[5] 合并后主仓库有 merged.txt: ${afterExists} ${afterExists ? '✓' : '✕'}`);
  console.log(`    内容: "${content}"`);

  console.log(`[6] 合并后状态: ${sched.get(task.id).status}`);
  console.log(`[7] 主仓库最近提交:`);
  console.log(
    git('log', '--oneline', '-3')
      .split('\n')
      .map((l) => '    ' + l)
      .join('\n')
  );

  const ok = result.ok && afterExists && content === 'MERGED_OK';
  console.log(ok ? '\n=== 合并闭环验证通过 ===' : '\n=== 合并验证失败 ===');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
