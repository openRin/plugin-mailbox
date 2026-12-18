import { confirmDialog, toast } from "@openrin/ui";
import { ref, type Ref } from "vue";
import { mailboxApi } from "./api.ts";
import type { MailboxMessageDetailDTO, MailboxMessageListItemDTO } from "../server/types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

interface UseMessageSelectionOptions {
  messages: Ref<MailboxMessageListItemDTO[]>;
  activeMessage: Ref<MailboxMessageDetailDTO | null>;
  reloadAfterDelete: () => Promise<void>;
}

export function useMessageSelection({
  messages,
  activeMessage,
  reloadAfterDelete,
}: UseMessageSelectionOptions) {
  const { t } = useMailboxI18n();

  const selectMode = ref(false);
  const selectedIds = ref<number[]>([]);
  const lastSelectedId = ref<number | null>(null);
  const deletingBatch = ref(false);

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
      title: t("batchDeleteTitle", { count: ids.length }),
      description: t("deleteMessageDesc"),
      confirmLabel: t("batchDelete"),
      cancelLabel: t("cancel"),
      tone: "danger",
    });
    if (!ok) return;
    deletingBatch.value = true;
    try {
      const res = await mailboxApi.batchDeleteMessages(ids);
      toast.success(t("batchDeleted", { count: res.deletedCount }));
      if (activeMessage.value && ids.includes(activeMessage.value.id)) {
        activeMessage.value = null;
      }
      clearSelection();
      await reloadAfterDelete();
    } catch (err) {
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
