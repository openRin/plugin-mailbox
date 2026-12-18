<script setup lang="ts">
import { confirmDialog, RinButton, RinColumn, RinRow, RinSkeleton, toast } from "@openrin/ui";
import { BookOpen, Mail, Plus } from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { mailboxApi } from "./api.ts";
import EmailDetailPanel from "./EmailDetailPanel.vue";
import MailboxFormDialog from "./MailboxFormDialog.vue";
import MailboxSetupDialog from "./MailboxSetupDialog.vue";
import MailboxSidebar from "./MailboxSidebar.vue";
import MailboxStatusBanner from "./MailboxStatusBanner.vue";
import MessageListPane from "./MessageListPane.vue";
import type {
  MailboxMessageDetailDTO,
  MailboxMessageListItemDTO,
  MailboxRoutingStatusDTO,
  MailboxSummaryDTO,
} from "../server/types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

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
const selectMode = ref(false);
const selectedIds = ref<number[]>([]);
const lastSelectedId = ref<number | null>(null);
const deletingBatch = ref(false);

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

async function loadMessages(append = false) {
  if (!selectedMailboxId.value) {
    messages.value = [];
    totalMessages.value = 0;
    return;
  }
  loadingMessages.value = true;
  try {
    const res = await mailboxApi.listMessages(selectedMailboxId.value, {
      q: searchQuery.value,
      unreadOnly: filterMode.value === "unread",
      limit: 30,
      offset: append ? messages.value.length : 0,
    });
    messages.value = append ? [...messages.value, ...res.items] : res.items;
    totalMessages.value = res.total;
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
  } finally {
    loadingMessages.value = false;
  }
}

function clearSelection() {
  selectMode.value = false;
  selectedIds.value = [];
  lastSelectedId.value = null;
}

watch(selectedMailboxId, () => {
  activeMessage.value = null;
  clearSelection();
  void loadMessages(false);
});

watch(filterMode, () => {
  clearSelection();
  void loadMessages(false);
});

onMounted(async () => {
  await loadMailboxes(true);
  void checkRoutingStatus();
});

function selectMailbox(id: number) {
  if (selectedMailboxId.value === id) {
    activeMessage.value = null;
    return;
  }
  selectedMailboxId.value = id;
}

async function openMessage(id: number) {
  try {
    const res = await mailboxApi.getMessage(id, true);
    activeMessage.value = res.item;
    const target = messages.value.find((m) => m.id === id);
    if (target && !target.isRead) {
      target.isRead = true;
      const mb = mailboxes.value.find((m) => m.id === target.mailboxId);
      if (mb && mb.unreadCount > 0) mb.unreadCount -= 1;
    }
  } catch (err) {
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
    title: t("deleteMessageTitle"),
    description: t("deleteMessageDesc"),
    confirmLabel: t("deleteMessage"),
    cancelLabel: t("cancel"),
    tone: "danger",
  });
  if (!ok) return;
  try {
    await mailboxApi.deleteMessage(id);
    toast.success(t("deleted"));
    if (activeMessage.value?.id === id) activeMessage.value = null;
    await Promise.all([loadMailboxes(true), loadMessages(false)]);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
  }
}

async function toggleActiveRead(isRead: boolean) {
  if (!activeMessage.value) return;
  const row = messages.value.find((m) => m.id === activeMessage.value!.id);
  if (row) {
    await toggleRowRead(row);
  } else {
    await mailboxApi.setMessageRead(activeMessage.value.id, isRead);
    activeMessage.value.isRead = isRead;
  }
}

async function handleMarkAllRead() {
  if (!selectedMailboxId.value) return;
  await mailboxApi.markAllRead(selectedMailboxId.value);
  await Promise.all([loadMailboxes(true), loadMessages(false)]);
}

async function copyAddress(address: string) {
  try {
    await navigator.clipboard.writeText(address);
    toast.success(t("copiedAddress", { address }));
  } catch {
    // Ignore clipboard errors
  }
}

function clearSearch() {
  searchQuery.value = "";
  clearSelection();
  void loadMessages(false);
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
    await Promise.all([loadMailboxes(true), loadMessages(false)]);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
  } finally {
    deletingBatch.value = false;
  }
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
  await mailboxApi.updateMailbox(mb.id, { enabled: !mb.enabled });
  await loadMailboxes(true);
  void checkRoutingStatus();
}

async function deleteMailbox(mb: MailboxSummaryDTO) {
  const ok = await confirmDialog({
    title: t("deleteMailboxTitle"),
    description: t("deleteMailboxDesc", { address: mb.address }),
    confirmLabel: t("deleteMailbox"),
    cancelLabel: t("cancel"),
    tone: "danger",
  });
  if (!ok) return;
  await mailboxApi.deleteMailbox(mb.id);
  toast.success(t("deleted"));
  await loadMailboxes(false);
  void checkRoutingStatus();
}
</script>

<template>
  <div class="mailbox-page">
    <MailboxStatusBanner
      :status="routingStatus"
      :checking="checkingRouting"
      :dismissed="bannerDismissed"
      :test-address="selectedMailbox?.address ?? mailboxes[0]?.address ?? null"
      @recheck="checkRoutingStatus"
      @open-diagnostics="guideOpen = true"
      @copy-address="copyAddress"
      @dismiss="bannerDismissed = true"
    />

    <div v-if="loadingMailboxes" class="mailbox-loading-wrap">
      <RinColumn :gap="3" style="width: 100%; max-width: 32rem">
        <RinSkeleton width="36%" height="1.25rem" />
        <RinSkeleton width="100%" height="3.25rem" />
        <RinSkeleton width="100%" height="3.25rem" />
      </RinColumn>
    </div>

    <div v-else-if="mailboxes.length === 0" class="mailbox-empty-pane">
      <div class="mailbox-flat-empty">
        <Mail :size="28" class="mailbox-flat-empty-icon" />
        <h2 class="rin-text" data-size="md" data-weight="semibold" style="margin: 0">
          {{ t("emptyMailboxesTitle") }}
        </h2>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{ t("emptyMailboxesDesc") }}
        </p>
        <RinRow :gap="2" align="center" wrap justify="center">
          <RinButton type="button" size="sm" variant="primary" @click="openCreateDialog">
            <Plus :size="14" />
            <span>{{ t("createFirstMailbox") }}</span>
          </RinButton>
          <RinButton type="button" size="sm" variant="secondary" @click="guideOpen = true">
            <BookOpen :size="14" />
            <span>{{ t("setupGuide") }}</span>
          </RinButton>
        </RinRow>
      </div>
    </div>

    <div
      v-else
      class="mailbox-workspace"
      :data-has-active="activeMessage ? 'true' : undefined"
    >
      <MailboxSidebar
        :mailboxes="mailboxes"
        :selected-mailbox-id="selectedMailboxId"
        :routing-status="routingStatus"
        :checking-routing="checkingRouting"
        @select="selectMailbox"
        @create="openCreateDialog"
        @edit="openEditDialog"
        @toggle-enabled="toggleMailboxEnabled"
        @copy="copyAddress"
        @delete="deleteMailbox"
        @open-guide="guideOpen = true"
      />

      <MessageListPane
        v-model:search-query="searchQuery"
        v-model:filter-mode="filterMode"
        :selected-mailbox="selectedMailbox"
        :messages="messages"
        :total-messages="totalMessages"
        :active-message-id="activeMessage?.id ?? null"
        :loading="loadingMessages"
        :select-mode="selectMode"
        :selected-ids="selectedIds"
        :deleting-batch="deletingBatch"
        @search="loadMessages(false)"
        @clear-search="clearSearch"
        @refresh="loadMessages(false)"
        @mark-all-read="handleMarkAllRead"
        @copy-address="copyAddress"
        @open-message="openMessage"
        @toggle-read="toggleRowRead"
        @delete-message="deleteMessageById"
        @load-more="loadMessages(true)"
        @toggle-select-mode="toggleSelectMode"
        @toggle-select-message="toggleSelectMessage"
        @toggle-select-all="toggleSelectAll"
        @batch-delete="batchDeleteSelected"
      />

      <EmailDetailPanel
        :message="activeMessage"
        :selected-mailbox="selectedMailbox"
        :has-messages="messages.length > 0"
        :has-prev="activeIndex > 0"
        :has-next="activeIndex >= 0 && activeIndex < messages.length - 1"
        @back="activeMessage = null"
        @prev="openMessage(messages[activeIndex - 1]!.id)"
        @next="openMessage(messages[activeIndex + 1]!.id)"
        @toggle-read="toggleActiveRead"
        @delete="activeMessage && deleteMessageById(activeMessage.id)"
        @copy-address="copyAddress"
      />
    </div>

    <MailboxFormDialog
      v-model:open="formOpen"
      :editing="editingMailbox"
      :suggested-domain="suggestedDomain"
      @saved="onMailboxSaved"
    />

    <MailboxSetupDialog
      v-model:open="guideOpen"
      :routing-status="routingStatus"
      :checking-routing="checkingRouting"
      @recheck="checkRoutingStatus"
    />
  </div>
</template>
