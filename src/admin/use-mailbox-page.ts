import { confirmDialog, toast } from "@openrin/ui";
import { computed, onMounted, ref, watch } from "vue";
import type {
  MailboxMessageDetailDTO,
  MailboxMessageListItemDTO,
  MailboxRoutingStatusDTO,
  MailboxSummaryDTO,
} from "../server/types.ts";
import { mailboxApi } from "./api.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";
import { useMessageSelection } from "./use-message-selection.ts";

export function useMailboxPage() {
  const { t } = useMailboxI18n();

  const mailboxes = ref<MailboxSummaryDTO[]>([]);
  const suggestedDomain = ref<string | null>(null);
  const selectedMailboxId = ref<number | null>(null);
  const messages = ref<MailboxMessageListItemDTO[]>([]);
  const totalMessages = ref(0);
  const activeMessage = ref<MailboxMessageDetailDTO | null>(null);

  const loadingMailboxes = ref(true);
  const loadingMessages = ref(false);
  const checkingRouting = ref(false);
  const routingStatus = ref<MailboxRoutingStatusDTO | null>(null);
  const bannerDismissed = ref(false);

  const searchQuery = ref("");
  const filterMode = ref<"all" | "unread">("all");

  const formOpen = ref(false);
  const editingMailbox = ref<MailboxSummaryDTO | null>(null);
  const guideOpen = ref(false);

  const selectedMailbox = computed(
    () => mailboxes.value.find((m) => m.id === selectedMailboxId.value) ?? null,
  );
  const activeIndex = computed(() =>
    activeMessage.value ? messages.value.findIndex((m) => m.id === activeMessage.value!.id) : -1,
  );

  async function checkRoutingStatus() {
    checkingRouting.value = true;
    try {
      routingStatus.value = await mailboxApi.getRoutingStatus();
      bannerDismissed.value = false;
    } catch {
      // Keep UI functional if routing check fails transiently
    } finally {
      checkingRouting.value = false;
    }
  }

  async function loadMailboxes(keepSelection = true) {
    loadingMailboxes.value = true;
    try {
      const res = await mailboxApi.listMailboxes();
      mailboxes.value = res.items;
      suggestedDomain.value = res.suggestedDomain;
      if (!keepSelection || !res.items.some((m) => m.id === selectedMailboxId.value)) {
        selectedMailboxId.value = res.items[0]?.id ?? null;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      loadingMailboxes.value = false;
    }
  }

  let messagesReqSeq = 0;
  let openMessageReqSeq = 0;

  async function loadMessages(append = false) {
    const seq = ++messagesReqSeq;
    const mailboxId = selectedMailboxId.value;
    if (!mailboxId) {
      messages.value = [];
      totalMessages.value = 0;
      loadingMessages.value = false;
      return;
    }
    loadingMessages.value = true;
    try {
      const res = await mailboxApi.listMessages(mailboxId, {
        q: searchQuery.value,
        unreadOnly: filterMode.value === "unread",
        limit: 30,
        offset: append ? messages.value.length : 0,
      });
      if (seq !== messagesReqSeq) return;
      messages.value = append ? [...messages.value, ...res.items] : res.items;
      totalMessages.value = res.total;
    } catch (err) {
      if (seq !== messagesReqSeq) return;
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      if (seq === messagesReqSeq) loadingMessages.value = false;
    }
  }

  const selection = useMessageSelection({
    messages,
    totalMessages,
    activeMessage,
    reloadAfterDelete: async () => {
      await Promise.all([loadMailboxes(true), loadMessages(false)]);
    },
  });

  function closeMessage() {
    openMessageReqSeq += 1;
    activeMessage.value = null;
  }

  watch(selectedMailboxId, () => {
    closeMessage();
    selection.clearSelection();
    void loadMessages(false);
  });

  watch(filterMode, () => {
    selection.clearSelection();
    void loadMessages(false);
  });

  onMounted(async () => {
    await loadMailboxes(true);
    void checkRoutingStatus();
  });

  function selectMailbox(id: number) {
    if (selectedMailboxId.value === id) {
      closeMessage();
      return;
    }
    selectedMailboxId.value = id;
  }

  async function openMessage(id: number) {
    const seq = ++openMessageReqSeq;
    try {
      const res = await mailboxApi.getMessage(id, true);
      if (seq !== openMessageReqSeq) return;
      activeMessage.value = res.item;
      const target = messages.value.find((m) => m.id === id);
      if (target && !target.isRead) {
        target.isRead = true;
        const mb = mailboxes.value.find((m) => m.id === target.mailboxId);
        if (mb && mb.unreadCount > 0) mb.unreadCount -= 1;
      }
    } catch (err) {
      if (seq !== openMessageReqSeq) return;
      toast.error(err instanceof Error ? err.message : "Failed");
    }
  }

  async function toggleRowRead(msg: MailboxMessageListItemDTO) {
    const nextRead = !msg.isRead;
    try {
      await mailboxApi.setMessageRead(msg.id, nextRead);
      msg.isRead = nextRead;
      const mb = mailboxes.value.find((m) => m.id === msg.mailboxId);
      if (mb) mb.unreadCount = Math.max(0, mb.unreadCount + (nextRead ? -1 : 1));
      if (activeMessage.value?.id === msg.id) activeMessage.value.isRead = nextRead;
      if (filterMode.value === "unread" && nextRead) {
        messages.value = messages.value.filter((item) => item.id !== msg.id);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    }
  }

  async function deleteMessageById(id: number) {
    const ok = await confirmDialog({
      title: t("plugin.mailbox.deleteMessageTitle"),
      description: t("plugin.mailbox.deleteMessageDesc"),
      confirmLabel: t("plugin.mailbox.deleteMessage"),
      cancelLabel: t("plugin.mailbox.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await mailboxApi.deleteMessage(id);
      toast.success(t("plugin.mailbox.deleted"));
      if (activeMessage.value?.id === id) activeMessage.value = null;
      await Promise.all([loadMailboxes(true), loadMessages(false)]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    }
  }

  function showActionError(err: unknown) {
    toast.error(err instanceof Error ? err.message : "Failed");
  }

  async function toggleActiveRead(isRead: boolean) {
    if (!activeMessage.value) return;
    const row = messages.value.find((m) => m.id === activeMessage.value!.id);
    if (row) {
      await toggleRowRead(row);
    } else {
      try {
        await mailboxApi.setMessageRead(activeMessage.value.id, isRead);
        activeMessage.value.isRead = isRead;
      } catch (err) {
        showActionError(err);
      }
    }
  }

  async function handleMarkAllRead() {
    if (!selectedMailboxId.value) return;
    try {
      await mailboxApi.markAllRead(selectedMailboxId.value);
      await Promise.all([loadMailboxes(true), loadMessages(false)]);
    } catch (err) {
      showActionError(err);
    }
  }

  async function copyAddress(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      toast.success(t("plugin.mailbox.copiedAddress", { address }));
    } catch {
      // Ignore clipboard errors
    }
  }

  function clearSearch() {
    searchQuery.value = "";
    selection.clearSelection();
    void loadMessages(false);
  }

  function openCreateDialog() {
    editingMailbox.value = null;
    formOpen.value = true;
  }

  function openEditDialog(mb: MailboxSummaryDTO) {
    editingMailbox.value = mb;
    formOpen.value = true;
  }

  async function onMailboxSaved(mb: MailboxSummaryDTO) {
    await loadMailboxes(true);
    selectedMailboxId.value = mb.id;
    void checkRoutingStatus();
  }

  async function toggleMailboxEnabled(mb: MailboxSummaryDTO) {
    try {
      await mailboxApi.updateMailbox(mb.id, { enabled: !mb.enabled });
      await loadMailboxes(true);
      void checkRoutingStatus();
    } catch (err) {
      showActionError(err);
    }
  }

  async function deleteMailbox(mb: MailboxSummaryDTO) {
    const ok = await confirmDialog({
      title: t("plugin.mailbox.deleteMailboxTitle"),
      description: t("plugin.mailbox.deleteMailboxDesc", { address: mb.address }),
      confirmLabel: t("plugin.mailbox.deleteMailbox"),
      cancelLabel: t("plugin.mailbox.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await mailboxApi.deleteMailbox(mb.id);
      toast.success(t("plugin.mailbox.deleted"));
      await loadMailboxes(false);
      void checkRoutingStatus();
    } catch (err) {
      showActionError(err);
    }
  }

  return {
    mailboxes,
    suggestedDomain,
    selectedMailboxId,
    messages,
    totalMessages,
    activeMessage,
    loadingMailboxes,
    loadingMessages,
    checkingRouting,
    routingStatus,
    bannerDismissed,
    searchQuery,
    filterMode,
    formOpen,
    editingMailbox,
    guideOpen,
    selectedMailbox,
    activeIndex,
    ...selection,
    checkRoutingStatus,
    loadMessages,
    selectMailbox,
    closeMessage,
    openMessage,
    toggleRowRead,
    deleteMessageById,
    toggleActiveRead,
    handleMarkAllRead,
    copyAddress,
    clearSearch,
    openCreateDialog,
    openEditDialog,
    onMailboxSaved,
    toggleMailboxEnabled,
    deleteMailbox,
  };
}
