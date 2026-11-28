import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../src/config.js';
import { buildHugoInvocation } from '../src/hugo/builder.js';
import { ensureAuthAndTemplate, formatOnboardingBanner } from '../src/tokenInit.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

describe('tokenInit: automatic random token & Obsidian data.json template', () => {
  it('auto-generates a 64-hex token on first run, persists it across restarts, and writes data.json template', async () => {
    const dataDir = await makeTempDir('hugo-data-');
    const baseCfg: ServerConfig = {
      host: '0.0.0.0',
      port: 8082,
      token: 'AUTO',
      publicUrl: 'https://sync.example.com',
      dataDir,
      srcDir: dataDir,
      outputMode: 'releases',
      destDir: path.join(dataDir, 'public'),
      siteDir: path.join(dataDir, 'site'),
      keepReleases: 5,
      buildMode: 'local',
      hugoBin: 'hugo',
      hugoArgs: ['--minify'],
      dockerBin: 'docker',
      gitEnabled: true,
      gitAuthorName: 'Test',
      gitAuthorEmail: 'test@localhost',
      corsOrigin: '*',
      maxBodyBytes: 8 * 1024 * 1024,
      mockBuild: false,
      printConfigOnStart: false
    };

    const first = await ensureAuthAndTemplate(baseCfg, {
      baseURL: 'https://blog.example.com/',
      title: 'My Blog',
      theme: 'PaperMod',
      defaultContentLanguage: 'zh-cn',
      timeZone: 'Asia/Shanghai',
      configPath: 'config/hugo.yaml',
      configFormat: 'yaml',
      mainSections: ['posts'],
      sections: ['posts'],
      taxonomies: { tag: 'tags', category: 'categories' },
      permalinks: {},
      goldmarkUnsafe: false,
      params: {},
      menu: {}
    });

    expect(first.generatedNow).toBe(true);
    expect(first.token).toMatch(/^[0-9a-f]{64}$/);
    expect(first.pluginDataTemplate.serverUrl).toBe('https://sync.example.com');
    expect(first.pluginDataTemplate.apiToken).toBe(first.token);
    expect(first.pluginDataTemplate.frontMatterPreset).toBe('papermod');

    const savedTemplate = JSON.parse(await fs.readFile(first.templateFilePath, 'utf8'));
    expect(savedTemplate.apiToken).toBe(first.token);

    const banner = formatOnboardingBanner(first);
    expect(banner).toContain(first.token);
    expect(banner).toContain('https://sync.example.com');

    // Second run must reuse the exact persisted token!
    const second = await ensureAuthAndTemplate(baseCfg);
    expect(second.generatedNow).toBe(false);
    expect(second.token).toBe(first.token);
  });
});

describe('buildHugoInvocation: Docker & host build modes', () => {
  const common = {
    hugoBin: 'hugo',
    hugoArgs: ['--minify', '--gc'],
    baseURL: 'https://blog.example.com/',
    srcDir: '/blog/src',
    siteDir: '/blog/site',
    destDir: '/blog/public',
    outputMode: 'releases' as const,
    dockerBin: 'docker'
  };

  it('constructs docker-exec invocation with translated container paths for releases and dry-run', () => {
    const prod = buildHugoInvocation(
      {
        ...common,
        buildMode: 'docker-exec',
        dockerContainer: 'hugo-builder',
        dockerSrcDir: '/src',
        dockerOutputDir: '/site'
      },
      path.join('/blog/site', 'releases', '20261128T060000Z'),
      false
    );

    expect(prod.bin).toBe('docker');
    expect(prod.args).toEqual([
      'exec',
      '-w',
      '/src',
      'hugo-builder',
      'hugo',
      '--minify',
      '--gc',
      '--baseURL',
      'https://blog.example.com/',
      '--destination',
      '/site/releases/20261128T060000Z'
    ]);

    const dry = buildHugoInvocation(
      {
        ...common,
        buildMode: 'docker-exec',
        dockerContainer: 'hugo-builder',
        dockerSrcDir: '/src',
        dockerOutputDir: '/site'
      },
      '/tmp/hugo-console-dryrun-abc',
      true
    );
    expect(dry.args[dry.args.length - 1]).toContain('/tmp/hugo-console-dryrun-');
  });

  it('constructs ephemeral docker-run invocation cleanly', () => {
    const run = buildHugoInvocation(
      {
        ...common,
        buildMode: 'docker-run',
        dockerImage: 'hugomods/hugo:exts-0.146.0',
        dockerSrcDir: '/src',
        dockerOutputDir: '/out'
      },
      '/blog/site/releases/20261128T060000Z',
      false
    );

    expect(run.bin).toBe('docker');
    expect(run.args).toContain('run');
    expect(run.args).toContain('--rm');
    expect(run.args).toContain('hugomods/hugo:exts-0.146.0');
    expect(run.args).toContain('/blog/src:/src:ro');
    expect(run.args).toContain('/blog/site/releases/20261128T060000Z:/out');
  });
});
