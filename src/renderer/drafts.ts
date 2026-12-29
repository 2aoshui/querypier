import { message, type Tab } from './model'

export type DraftAction = 'keep' | 'save' | 'discard'

export async function saveUnsavedTabs(
  unsaved: Tab[],
  savers: Map<string, () => Promise<boolean>>,
): Promise<{ ok: true } | { ok: false; failedTab: Tab; reason: string }> {
  for (const tab of unsaved) {
    try {
      const saved = await savers.get(tab.id)?.()
      if (!saved) {
        return {
          ok: false,
          failedTab: tab,
          reason: '「' + tab.name + '」尚未保存，已取消操作并保留全部草稿。',
        }
      }
    } catch (error) {
      return {
        ok: false,
        failedTab: tab,
        reason: '保存「' + tab.name + '」失败：' + message(error) + '，已保留连接与全部草稿。',
      }
    }
  }
  return { ok: true }
}

export function resolveDisconnectTabs(
  tabs: Tab[],
  profileId: string,
  options: { interrupted?: boolean; reason?: string; keepDrafts?: boolean } = {},
): Tab[] {
  const { interrupted = false, reason, keepDrafts = interrupted } = options
  return tabs.flatMap((t) => {
    if (t.profile.id !== profileId || t.detached) return [t]
    if (interrupted && t.profile.kind === 'ssh') {
      return [{ ...t, disconnected: reason || 'SSH 连接已断开' }]
    }
    if (keepDrafts && t.dirty) {
      return [{ ...t, detached: true, auto: false }]
    }
    return []
  })
}
