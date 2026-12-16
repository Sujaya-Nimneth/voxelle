import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative } from 'node:path';

const ROOT = process.cwd();

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    const relPath = relative(ROOT, fullPath).split('\\').join('/');
    if (entry.isDirectory()) {
      if (relPath === 'src/themes') continue;
      results.push(...collectSourceFiles(fullPath));
    } else if (/\.(ts|tsx|js|jsx|mts|mjs)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((offset) => {
    const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const [lighter, darker] = [relativeLuminance(hexA), relativeLuminance(hexB)].sort(
    (a, b) => b - a,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

describe('architecture invariants', () => {
  test('globals.css preserves Astryx CSS layer order, required imports, and has no :root overrides', () => {
    const css = readFileSync(join(ROOT, 'src/app/globals.css'), 'utf8');
    const trimmed = css.trimStart();

    assert.ok(
      trimmed.startsWith(
        '@layer reset, theme, base, astryx-base, astryx-theme, components, utilities;',
      ),
      'globals.css must declare the Astryx/Tailwind @layer order on the first rule',
    );

    const requiredImports = [
      '@import "tailwindcss";',
      '@import "@astryxdesign/core/reset.css";',
      '@import "@astryxdesign/core/astryx.css";',
      '@import "../themes/voxelle/voxelle.css";',
    ];
    let prevIndex = -1;
    for (const imp of requiredImports) {
      const idx = css.indexOf(imp);
      assert.ok(idx !== -1, `globals.css must include ${imp}`);
      assert.ok(idx > prevIndex, `globals.css import out of order: ${imp}`);
      prevIndex = idx;
    }

    assert.doesNotMatch(
      css,
      /:root\b/,
      'globals.css must not define :root overrides; palettes and tokens belong in voxelleTheme.ts',
    );
  });

  test('layout.tsx imports globals.css before any component imports', () => {
    const layout = readFileSync(join(ROOT, 'src/app/layout.tsx'), 'utf8');
    const globalsIdx = layout.indexOf('import "./globals.css";');
    assert.ok(globalsIdx !== -1, 'layout.tsx must import "./globals.css"');

    const appThemeIdx = layout.indexOf('AppThemeProvider');
    assert.ok(appThemeIdx !== -1, 'Expected AppThemeProvider import in layout.tsx');
    assert.ok(
      globalsIdx < appThemeIdx,
      'globals.css must be imported before AppThemeProvider',
    );

    const componentImportMatch = layout.match(/from\s+['"](?:@\/components\/|\.\/[^'"]+)['"]/);
    assert.ok(
      !componentImportMatch ||
        componentImportMatch.index === undefined ||
        globalsIdx < componentImportMatch.index,
      'globals.css must be imported before any component imports',
    );
  });

  test('audioLevelsStore.subscribe stays isolated to AudioMeter and BrandMark', () => {
    const files = collectSourceFiles(join(ROOT, 'src'));
    const subscribers = files
      .filter((filePath) => readFileSync(filePath, 'utf8').includes('audioLevelsStore.subscribe'))
      .map((filePath) => posix.normalize(relative(ROOT, filePath).split('\\').join('/')))
      .sort();

    assert.deepEqual(subscribers, [
      'src/components/AudioMeter.tsx',
      'src/components/design/BrandMark.tsx',
    ]);
  });

  test('voxelleTheme.ts maintains WCAG 2.1 AA contrast (>= 4.5:1) for light and dark token pairs', () => {
    const themeSource = readFileSync(join(ROOT, 'src/themes/voxelle/voxelleTheme.ts'), 'utf8');
    const tokens: Record<string, [string, string]> = {};
    for (const match of themeSource.matchAll(
      /'(--[a-z-]+)'\s*:\s*\[\s*'(#[0-9a-fA-F]{6})'\s*,\s*'(#[0-9a-fA-F]{6})'\s*\]/g,
    )) {
      tokens[match[1]] = [match[2], match[3]];
    }

    const pairs: Array<[string, string]> = [
      ['--color-text-primary', '--color-background-body'],
      ['--color-text-primary', '--color-background-surface'],
      ['--color-text-primary', '--color-background-card'],
      ['--color-text-primary', '--color-background-popover'],
      ['--color-text-primary', '--color-background-muted'],
      ['--color-text-secondary', '--color-background-body'],
      ['--color-text-secondary', '--color-background-surface'],
      ['--color-text-secondary', '--color-background-muted'],
      ['--color-text-accent', '--color-background-body'],
      ['--color-text-accent', '--color-background-surface'],
      ['--color-on-accent', '--color-accent'],
      ['--color-success', '--color-background-surface'],
      ['--color-warning', '--color-background-surface'],
      ['--color-error', '--color-background-surface'],
      ['--color-icon-primary', '--color-background-surface'],
      ['--color-icon-secondary', '--color-background-surface'],
      ['--color-icon-accent', '--color-background-surface'],
    ];

    for (const [fg, bg] of pairs) {
      assert.ok(tokens[fg], `Expected token ${fg} in voxelleTheme.ts`);
      assert.ok(tokens[bg], `Expected token ${bg} in voxelleTheme.ts`);

      const lightRatio = contrastRatio(tokens[fg][0], tokens[bg][0]);
      const darkRatio = contrastRatio(tokens[fg][1], tokens[bg][1]);

      assert.ok(
        lightRatio >= 4.5,
        `Light mode contrast for ${fg} on ${bg} (${lightRatio.toFixed(2)}:1) must be >= 4.5:1`,
      );
      assert.ok(
        darkRatio >= 4.5,
        `Dark mode contrast for ${fg} on ${bg} (${darkRatio.toFixed(2)}:1) must be >= 4.5:1`,
      );
    }
  });

  test('astryx doctor passes all checks and built-astryx-purity findings stay within baseline (<= 18)', () => {
    const raw = execFileSync(
      process.execPath,
      [
        join(ROOT, 'node_modules/@astryxdesign/cli/clients/cli/bin/astryx.mjs'),
        'doctor',
        '--built',
        '.',
        '--json',
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      },
    );

    const report = JSON.parse(raw) as {
      data: {
        summary: { fail: number };
        checks: Array<{ id: string; status: string; message: string }>;
      };
    };

    assert.strictEqual(report.data.summary.fail, 0, 'Expected zero failing astryx doctor checks');

    const agentDocs = report.data.checks.find((check) => check.id === 'agent-docs');
    assert.ok(agentDocs, 'Expected agent-docs check in astryx doctor report');
    assert.strictEqual(agentDocs.status, 'pass', 'Expected agent-docs check to pass');

    const purity = report.data.checks.find((check) => check.id === 'built-astryx-purity');
    assert.ok(purity, 'Expected built-astryx-purity check in astryx doctor report');
    if (purity.status === 'warn') {
      const match = purity.message.match(/^(\d+)\s+findings\b/);
      assert.ok(match, `Unexpected built-astryx-purity message format: ${purity.message}`);
      const count = Number(match[1]);
      assert.ok(
        count <= 18,
        `Expected built-astryx-purity findings (${count}) to stay <= baseline 18`,
      );
    } else {
      assert.strictEqual(purity.status, 'pass');
    }
  });
});
