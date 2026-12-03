#!/usr/bin/env node
/**
 * 诊断工具：在「和应用完全相同的代码路径」下检查每个 CLI 的可用性。
 *
 * 用途：当界面上显示「0 个模型可用」或「未检测到」时，
 * 在终端跑这个脚本就能看到具体原因，不用猜。
 *
 *   npm run doctor
 */
const { allAdapters } = require('../dist/main/adapters/index.js');

async function main() {
  console.log('环境');
  console.log('  platform :', process.platform, process.arch);
  console.log('  node     :', process.version);
  console.log('  HOME     :', process.env.HOME || '(未设置)');
  console.log('  USERPROF :', process.env.USERPROFILE || '(未设置)');
  console.log('');

  const adapters = allAdapters();
  let problems = 0;

  for (const a of adapters) {
    console.log(`── ${a.kind}`);

    const det = await a.detect();
    if (!det.available) {
      problems++;
      console.log('   ✕ 不可用:', det.error);
      if (det.path) console.log('     路径存在但无法执行:', det.path);
      console.log('');
      continue;
    }
    console.log('   ✓ 可执行:', det.path);
    console.log('   ✓ 版本  :', det.version);

    const detailed = a.listModelsDetailed;
    if (typeof detailed === 'function') {
      const started = Date.now();
      const r = await detailed.call(a);
      const ms = Date.now() - started;
      if (r.models.length > 0) {
        console.log(`   ✓ 模型  : ${r.models.length} 个 (${ms}ms)`);
        const sample = r.models.slice(0, 3).map((m) => m.id).join(', ');
        console.log(`     例如  : ${sample}${r.models.length > 3 ? ' …' : ''}`);
      } else {
        problems++;
        console.log(`   ✕ 模型  : 获取失败 (${ms}ms)`);
        console.log('     原因  :', r.error);
      }
    } else {
      const started = Date.now();
      const models = await a.listModels().catch((e) => {
        console.log('   ✕ 模型  : 抛错', e.message);
        return [];
      });
      const ms = Date.now() - started;
      if (models.length > 0) {
        console.log(`   ✓ 模型  : ${models.length} 个 (${ms}ms)`);
      } else {
        problems++;
        console.log(`   ✕ 模型  : 0 个 (${ms}ms)`);
      }
    }
    console.log('');
  }

  if (problems === 0) {
    console.log('全部正常。');
    process.exit(0);
  }
  console.log(`有 ${problems} 项异常，见上面的原因。`);
  process.exit(1);
}

main().catch((e) => {
  console.error('诊断脚本本身出错:', e);
  process.exit(1);
});
