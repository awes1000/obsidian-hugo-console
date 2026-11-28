import { describe, expect, it } from 'vitest';
import { detectLegacyVaultFromRoot } from '../src/vault/legacyDetector.js';

describe('detectLegacyVaultFromRoot', () => {
  it('flags legacy Remotely Save Vault with metadata files or root posts/ without content/', () => {
    const res1 = detectLegacyVaultFromRoot(
      ['_remotely-save-metadata-on-remote.json', 'about.md'],
      ['posts', 'tags']
    );
    expect(res1.isLegacy).toBe(true);
    expect(res1.reasons.length).toBeGreaterThanOrEqual(2);

    const res2 = detectLegacyVaultFromRoot(['about.md', 'archives.md'], ['posts']);
    expect(res2.isLegacy).toBe(true);
  });

  it('does not flag empty Vault or new 8-folder categorized Vault', () => {
    expect(detectLegacyVaultFromRoot([], []).isLegacy).toBe(false);
    expect(
      detectLegacyVaultFromRoot([], ['content', 'config', 'assets', 'i18n', 'layouts', 'static']).isLegacy
    ).toBe(false);
  });
});
