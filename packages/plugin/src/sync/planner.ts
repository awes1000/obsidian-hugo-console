import {
  classifyVaultPath,
  type SyncBaselineEntry,
  type SyncDiffItem,
  type SyncPlan
} from '@hugo-console/shared';

export interface SyncPlanInput {
  local: Record<string, SyncBaselineEntry>;
  remote: Record<string, SyncBaselineEntry>;
  baseline: Record<string, SyncBaselineEntry>;
  knownSections?: string[];
}

/**
 * Pure three-way diff planner comparing (local, baseline, remote) SHA-256 hashes.
 * Guarantees no silent overwrites: any concurrent divergence becomes an explicit conflict.
 */
export function computeSyncPlan(input: SyncPlanInput): SyncPlan {
  const allPaths = new Set<string>([
    ...Object.keys(input.local),
    ...Object.keys(input.remote),
    ...Object.keys(input.baseline)
  ]);

  const items: SyncDiffItem[] = [];
  let pushCount = 0;
  let pullCount = 0;
  let deleteRemoteCount = 0;
  let deleteLocalCount = 0;
  let conflictCount = 0;
  let unchangedCount = 0;

  for (const filePath of Array.from(allPaths).sort()) {
    const local = input.local[filePath];
    const remote = input.remote[filePath];
    const base = input.baseline[filePath];
    const category = classifyVaultPath(filePath, input.knownSections);

    // 1. Both missing -> stale baseline entry, ignore
    if (!local && !remote) {
      continue;
    }

    // 2. Both exist and identical -> unchanged
    if (local && remote && local.sha256 === remote.sha256) {
      unchangedCount++;
      items.push({ path: filePath, category, action: 'unchanged', local, remote, base, reason: '已同步' });
      continue;
    }

    // 3. Only local exists
    if (local && !remote) {
      if (!base) {
        pushCount++;
        items.push({ path: filePath, category, action: 'push', local, reason: '本地新增' });
      } else if (local.sha256 === base.sha256) {
        deleteLocalCount++;
        items.push({
          path: filePath,
          category,
          action: 'delete-local',
          local,
          base,
          reason: '远端已删除'
        });
      } else {
        conflictCount++;
        items.push({
          path: filePath,
          category,
          action: 'conflict',
          local,
          base,
          reason: '冲突：本地已修改但远端已删除'
        });
      }
      continue;
    }

    // 4. Only remote exists
    if (!local && remote) {
      if (!base) {
        pullCount++;
        items.push({ path: filePath, category, action: 'pull', remote, reason: '远端新增' });
      } else if (remote.sha256 === base.sha256) {
        deleteRemoteCount++;
        items.push({
          path: filePath,
          category,
          action: 'delete-remote',
          remote,
          base,
          reason: '本地已删除'
        });
      } else {
        conflictCount++;
        items.push({
          path: filePath,
          category,
          action: 'conflict',
          remote,
          base,
          reason: '冲突：本地已删除但远端已更新'
        });
      }
      continue;
    }

    // 5. Both exist with different hashes
    if (local && remote) {
      if (base && local.sha256 === base.sha256 && remote.sha256 !== base.sha256) {
        pullCount++;
        items.push({ path: filePath, category, action: 'pull', local, remote, base, reason: '远端有更新' });
      } else if (base && remote.sha256 === base.sha256 && local.sha256 !== base.sha256) {
        pushCount++;
        items.push({ path: filePath, category, action: 'push', local, remote, base, reason: '本地有修改' });
      } else {
        conflictCount++;
        items.push({
          path: filePath,
          category,
          action: 'conflict',
          local,
          remote,
          base,
          reason: base ? '冲突：本地与远端均有修改' : '冲突：两端新增了不同内容'
        });
      }
    }
  }

  return {
    items,
    pushCount,
    pullCount,
    deleteRemoteCount,
    deleteLocalCount,
    conflictCount,
    unchangedCount
  };
}
