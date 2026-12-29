import { confirmDialog, toast } from "@openrin/ui";
import { onUnmounted, type Ref, ref } from "vue";
import type { MailboxMessageDetailDTO, MailboxMessageListItemDTO } from "../server/types.ts";
import { mailboxApi } from "./api.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const CLIENT_BATCH_DELETE_CHUNK = 1000;
const QUEUED_REFRESH_DELAY_MS = 1800;

interface UseMessageSelectionOptions {
  messages: Ref<MailboxMessageListItemDTO[]>;
  totalMessages?: Ref<number>;
  activeMessage: Ref<MailboxMessageDetailDTO | null>;
  reloadAfterDelete: () => Promise<void>;
}

export function useMessageSelection({
  messages,
  totalMessages,
  activeMessage,
  reloadAfterDelete,
}: UseMessageSelectionOptions) {
  const { t } = useMailboxI18n();

  const selectMode = ref(false);
  const selectedIds = ref<number[]>([]);
  const lastSelectedId = ref<number | null>(null);
  const deletingBatch = ref(false);
  let queuedRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  function cancelQueuedRefresh() {
    if (queuedRefreshTimer !== null) {
      clearTimeout(queuedRefreshTimer);
      queuedRefreshTimer = null;
    }
  }

  function scheduleQueuedRefresh() {
    cancelQueuedRefresh();
    queuedRefreshTimer = setTimeout(() => {
      queuedRefreshTimer = null;
      void reloadAfterDelete();
    }, QUEUED_REFRESH_DELAY_MS);
  }

  onUnmounted(cancelQueuedRefresh);

  function clearSelection() {
    selectMode.value = false;
    selectedIds.value = [];
    lastSelectedId.value = null;
  }

  function toggleSelectMode() {
    if (selectMode.value) {
      clearSelection();
      return;
    }
    selectMode.value = true;
    selectedIds.value = [];
    lastSelectedId.value = null;
  }

  function toggleSelectMessage(id: number, shiftKey: boolean) {
    if (shiftKey && lastSelectedId.value !== null) {
      const startIdx = messages.value.findIndex((m) => m.id === lastSelectedId.value);
      const endIdx = messages.value.findIndex((m) => m.id === id);
      if (startIdx !== -1 && endIdx !== -1) {
        const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
        const next = new Set(selectedIds.value);
        for (let i = from; i <= to; i += 1) {
          next.add(messages.value[i]!.id);
        }
        selectedIds.value = [...next];
        lastSelectedId.value = id;
        return;
      }
    }
    const next = new Set(selectedIds.value);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    selectedIds.value = [...next];
    lastSelectedId.value = id;
  }

  function toggleSelectAll() {
    if (
      messages.value.length > 0 &&
      messages.value.every((m) => selectedIds.value.includes(m.id))
    ) {
      selectedIds.value = [];
      lastSelectedId.value = null;
      return;
    }
    selectedIds.value = messages.value.map((m) => m.id);
  }

  async function batchDeleteSelected() {
    const ids = [...selectedIds.value];
    if (ids.length === 0 || deletingBatch.value) return;
    const ok = await confirmDialog({
      title: t("plugin.mailbox.batchDeleteTitle", { count: ids.length }),
      description: t("plugin.mailbox.deleteMessageDesc"),
      confirmLabel: t("plugin.mailbox.batchDelete"),
      cancelLabel: t("plugin.mailbox.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    deletingBatch.value = true;
    const processedIds: number[] = [];
    let totalDeleted = 0;
    let totalQueued = 0;
    let usedQueue = false;
    try {
      for (let i = 0; i < ids.length; i += CLIENT_BATCH_DELETE_CHUNK) {
        const chunk = ids.slice(i, i + CLIENT_BATCH_DELETE_CHUNK);
        const res = await mailboxApi.batchDeleteMessages(chunk);
        processedIds.push(...chunk);
        if (res.mode === "queue") {
          usedQueue = true;
          totalQueued += res.queuedCount ?? chunk.length;
        } else {
          totalDeleted += res.deletedCount;
        }
      }

      const removedSet = new Set(processedIds);
      if (activeMessage.value && removedSet.has(activeMessage.value.id)) {
        activeMessage.value = null;
      }

      if (usedQueue) {
        const removedVisibleCount = messages.value.filter((m) => removedSet.has(m.id)).length;
        messages.value = messages.value.filter((m) => !removedSet.has(m.id));
        if (totalMessages) {
          totalMessages.value = Math.max(0, totalMessages.value - removedVisibleCount);
        }
        clearSelection();
        toast.success(t("plugin.mailbox.batchDeleteQueued", { count: totalQueued + totalDeleted }));
        scheduleQueuedRefresh();
      } else {
        clearSelection();
        toast.success(t("plugin.mailbox.batchDeleted", { count: totalDeleted }));
        await reloadAfterDelete();
      }
    } catch (err) {
      if (processedIds.length > 0) {
        const removedSet = new Set(processedIds);
        const removedVisibleCount = messages.value.filter((m) => removedSet.has(m.id)).length;
        messages.value = messages.value.filter((m) => !removedSet.has(m.id));
        if (totalMessages) {
          totalMessages.value = Math.max(0, totalMessages.value - removedVisibleCount);
        }
        if (activeMessage.value && removedSet.has(activeMessage.value.id)) {
          activeMessage.value = null;
        }
        selectedIds.value = selectedIds.value.filter((id) => !removedSet.has(id));
        if (usedQueue) {
          scheduleQueuedRefresh();
        } else {
          void reloadAfterDelete();
        }
      }
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      deletingBatch.value = false;
    }
  }

  return {
    selectMode,
    selectedIds,
    deletingBatch,
    clearSelection,
    toggleSelectMode,
    toggleSelectMessage,
    toggleSelectAll,
    batchDeleteSelected,
  };
}
