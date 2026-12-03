/**
 * 并行与多适配器验证。
 * 同时跑 3 个任务（不同 agent、不同文件），验证 worktree 隔离真的生效。
 */
const path = require('node:path');
const fs = require('node:fs');
const { TaskScheduler } = require('./dist/main/core/scheduler.js');

const REPO = path.resolve(__dirname, '..', '.wb-test-repo');

const TASKS = [
  {
    agent: 'opencode',
    model: 'opencode-go/glm-5.3-flash',
    prompt: 'Create a file named alpha.txt containing exactly: ALPHA. Do nothing else.',
    file: 'alpha.txt',
  },
  {
    agent: 'opencode',
    model: 'opencode-go/kimi-k3',
    prompt: 'Create a file named beta.txt containing exactly: BETA. Do nothing else.',
    file: 'beta.txt',
  },
  {
    agent: 'claude',
    model: 'haiku',
    prompt: 'Create a file named gamma.txt containing exactly: GAMMA. Do nothing else.',
    file: 'gamma.txt',
  },
];

async function main() {
  const sched = new TaskScheduler();
  const started = Date.now();

  console.log(`启动 ${TASKS.length} 个任务（并行）…\n`);

  const created = [];
  for (const t of TASKS) {
    const task = await sched.create({
      prompt: t.prompt,
      agent: t.agent,
      model: t.model,
      projectPath: REPO,
      useWorktree: true,
    });
    created.push({ task, spec: t });
    console.log(`  [${t.agent}/${t.model.split('/').pop()}] ${task.id}`);
  }

  // 等全部结束
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      const all = created.every(({ task }) => {
        const t = sched.get(task.id);
        return t && ['done', 'failed', 'cancelled', 'merged'].includes(t.status);
      });
      if (all) {
        clearInterval(timer);
        resolve();
      }
    }, 400);
    setTimeout(() => {
      clearInterval(timer);
      resolve();
    }, 240000);
  });

  const elapsed = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n全部结束，总耗时 ${elapsed}s（串行的话会明显更久）\n`);

  let allOk = true;
  for (const { task, spec } of created) {
    const t = sched.get(task.id);
    console.log(`── ${spec.agent} / ${spec.model}`);
    console.log(`   状态: ${t.status}`);
    console.log(`   worktree: ${path.basename(t.worktreePath ?? 'none')}`);

    // 关键验证：各自 worktree 里只有自己的文件
    const files = t.worktreePath ? fs.readdirSync(t.worktreePath).filter((f) => f.endsWith('.txt')) : [];
    console.log(`   该 worktree 内的 .txt: ${files.join(', ') || '（无）'}`);

    const diff = await sched.getDiff(task.id);
    if (diff.changes.length > 0) {
      console.log(`   改动: ${diff.changes.map((c) => `${c.path}(+${c.additions})`).join(', ')}`);
    } else {
      console.log('   改动: 无');
      allOk = false;
    }

    // 隔离检查：不应出现别人的文件
    for (const other of ['alpha.txt', 'beta.txt', 'gamma.txt']) {
      if (other !== spec.file && files.includes(other)) {
        console.log(`   ✕ 隔离失败：看到了别人的文件 ${other}`);
        allOk = false;
      }
    }
    console.log('');
  }

  // 主仓库必须干净：不允许出现本次运行新建的文件。
  // 注意：仓库里可能已有历史文件（比如上一轮 merge 测试合进来的 merged.txt），
  // 那属于仓库既有内容，不是被本次任务污染，不能算失败。
  const OWN_FILES = ['alpha.txt', 'beta.txt', 'gamma.txt'];
  const rootFiles = fs.readdirSync(REPO).filter((f) => OWN_FILES.includes(f));
  console.log(`主仓库根目录的本次产物: ${rootFiles.join(', ') || '（无，正确）'}`);
  if (rootFiles.length > 0) {
    console.log('✕ 主仓库被污染了');
    allOk = false;
  }

  // 清理
  console.log('\n清理…');
  for (const { task } of created) await sched.remove(task.id);

  console.log(allOk ? '\n=== 并行隔离验证通过 ===' : '\n=== 有问题，见上 ===');
  process.exit(allOk ? 0 : 1);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
