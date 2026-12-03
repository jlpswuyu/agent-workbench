import fs from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../../shared/types';

const DEFAULT_CONFIG: AppConfig = {
  projectPaths: [],
  defaultAgent: 'opencode',
  maxEventsPerTask: 5000,
};

export class ConfigStore {
  private file: string;
  private cache: AppConfig | null = null;

  constructor(configDir: string) {
    this.file = path.join(configDir, 'config.json');
  }

  async load(): Promise<AppConfig> {
    if (this.cache) return this.cache;
    try {
      const raw = await fs.readFile(this.file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppConfig>;
      this.cache = { ...DEFAULT_CONFIG, ...parsed };
    } catch {
      // 首次启动或文件损坏：用默认值
      this.cache = { ...DEFAULT_CONFIG };
    }
    return this.cache;
  }

  async save(next: AppConfig): Promise<void> {
    this.cache = next;
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(next, null, 2), 'utf8');
  }

  async update(patch: Partial<AppConfig>): Promise<AppConfig> {
    const cur = await this.load();
    const next = { ...cur, ...patch };
    await this.save(next);
    return next;
  }
}
