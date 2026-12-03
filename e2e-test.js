/**
 * 端到端验证：不启动 GUI，直接驱动调度器。
 * 验证点：worktree 创建 → 适配器启动 → 事件流 → diff 统计 → 清理。
 */
const path = require('node:path');
const { TaskScheduler } = require('./dist/main/core/scheduler.js');

const REPO = path.resolve(__dirname, '..', '.wb-test-repo');

async function main() {
  const sched = new TaskScheduler();

  const taskStart = Date.now();
  console.log('[1] 创建任务…');
  const task = await sched.create({
    prompt:
      'Add a function `farewell(name)` to app.py that returns "bye " + name. Keep the existing greet function.',
    agent: 'opencode',
    model: 'opencode-go/glm-5.3-flash',
    projectPath: REPO,
    useWorktree: true,
  });
  console.log(`    任务 id: ${task.id}`);

  // 收集事件
  const events = [];
  sched.on('agent-event', (ev) => events.push(ev));

  // 等待完成
  const final = await new Promise((resolve) => {
    const timer = setInterval(() => {
      const t = sched.get(task.id);
      if (t && ['done', 'failed', 'cancelled', 'merged'].includes(t.status)) {
        clearInterval(timer);
        resolve(t);
      }
    }, 300);
    setTimeout(() => {
      clearInterval(timer);
      resolve(sched.get(task.id));
    }, 180000);
  });

  console.log(`[2] 结束状态: ${final.status}  用时 ${((Date.now() - taskStart) / 1000).toFixed(1)}s`);
  console.log(`    worktree: ${final.worktreePath}`);
  console.log(`    分支: ${final.branch}`);
  console.log(`    事件数: ${events.length}`);
  console.log(`    用量: in=${final.usage.inputTokens} out=${final.usage.outputTokens}`);

  if (final.error) console.log(`    错误: ${final.error}`);

  // 事件类型分布
  const dist = {};
  for (const e of events) dist[e.type] = (dist[e.type] || 0) + 1;
  console.log(`[3] 事件分布: ${JSON.stringify(dist)}`);

  console.log('[4] 文本输出摘要:');
  const texts = events.filter((e) => e.type === 'text').map((e) => e.text);
  console.log(texts.slice(-6).map((t) => '    | ' + t.slice(0, 110)).join('\n'));

  console.log('[5] 改动:');
  const diff = await sched.getDiff(task.id);
  for (const c of diff.changes) {
    console.log(`    ${c.status.padEnd(9)} ${c.path}  +${c.additions}/-${c.deletions}`);
  }
  console.log(`    提交数: ${diff.commits.length}`);
  console.log(`    diff 长度: ${diff.unifiedDiff.length} 字符`);

  // 打印 diff 前 40 行
  if (diff.unifiedDiff) {
    console.log('[6] diff 片段:');
    console.log(
      diff.unifiedDiff
        .split('\n')
        .slice(0, 25)
        .map((l) => '    ' + l)
        .join('\n')
    );
  }

  // 清理
  console.log('[7] 清理…');
  await sched.remove(task.id);
  console.log('完成');
  process.exit(0);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
