<script setup lang="ts">
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinCard,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinRow,
  RinSegmented,
  RinSkeleton,
  toast,
} from "@openrin/ui";
import {
  BookOpen,
  CheckCheck,
  Copy,
  Inbox,
  Mail,
  MailOpen,
  MoreVertical,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { mailboxApi } from "./api.ts";
import EmailDetailPanel from "./EmailDetailPanel.vue";
import { formatSmartDate, getSenderInitial } from "./format.ts";
import MailboxFormDialog from "./MailboxFormDialog.vue";
import MailboxSetupDialog from "./MailboxSetupDialog.vue";
import type {
  MailboxMessageDetailDTO,
  MailboxMessageListItemDTO,
  MailboxSummaryDTO,
} from "./types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const { locale, t } = useMailboxI18n();

const mailboxes = ref<MailboxSummaryDTO[]>([]);
const suggestedDomain = ref<string | null>(null);
const selectedMailboxId = ref<number | null>(null);
const messages = ref<MailboxMessageListItemDTO[]>([]);
const totalMessages = ref(0);
const activeMessage = ref<MailboxMessageDetailDTO | null>(null);

const loadingMailboxes = ref(true);
const loadingMessages = ref(false);
const searchQuery = ref("");
const filterMode = ref<"all" | "unread">("all");

const formOpen = ref(false);
const editingMailbox = ref<MailboxSummaryDTO | null>(null);
const guideOpen = ref(false);

const selectedMailbox = computed(
  () => mailboxes.value.find((m) => m.id === selectedMailboxId.value) ?? null,
);
const totalUnread = computed(() => mailboxes.value.reduce((acc, m) => acc + m.unreadCount, 0));
const activeIndex = computed(() =>
  activeMessage.value ? messages.value.findIndex((m) => m.id === activeMessage.value!.id) : -1,
);

const filterOptions = computed(() => [
  { value: "all", label: t("allMessages") },
  {
    value: "unread",
    label: t("unreadOnly"),
    ...(selectedMailbox.value ? { count: selectedMailbox.value.unreadCount } : {}),
  },
]);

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

watch(selectedMailboxId, () => {
  activeMessage.value = null;
  void loadMessages(false);
});

watch(filterMode, () => {
  void loadMessages(false);
});

onMounted(async () => {
  await loadMailboxes(true);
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
    // Ignore clipboard fallback errors
  }
}

function clearSearch() {
  searchQuery.value = "";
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
}

function getMailboxMenuItems(mb: MailboxSummaryDTO): RinDropdownMenuItem[] {
  return [
    { id: "copy", label: t("copyAddress"), icon: Copy, onSelect: () => copyAddress(mb.address) },
    { id: "edit", label: t("editMailbox"), icon: Pencil, onSelect: () => openEditDialog(mb) },
    {
      id: "toggle",
      label: mb.enabled ? t("disableMailbox") : t("enableMailbox"),
      onSelect: async () => {
        await mailboxApi.updateMailbox(mb.id, { enabled: !mb.enabled });
        await loadMailboxes(true);
      },
    },
    {
      id: "delete",
      label: t("deleteMailbox"),
      icon: Trash2,
      tone: "danger",
      onSelect: async () => {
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
      },
    },
  ];
}
</script>

<template>
  <RinColumn :gap="4">
    <RinRow justify="between" align="center" wrap :gap="3">
      <RinRow :gap="2" align="center" wrap>
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("subtitle") }}</span>
        <RinBadge v-if="totalUnread > 0" tone="accent">
          {{ t("unreadCount", { count: totalUnread }) }}
        </RinBadge>
      </RinRow>

      <RinRow :gap="2" align="center">
        <RinButton type="button" size="sm" variant="secondary" @click="guideOpen = true">
          <BookOpen :size="14" />
          <span>{{ t("setupGuide") }}</span>
        </RinButton>
        <RinButton type="button" size="sm" variant="primary" @click="openCreateDialog">
          <Plus :size="14" />
          <span>{{ t("newMailbox") }}</span>
        </RinButton>
      </RinRow>
    </RinRow>

    <RinCard v-if="loadingMailboxes" variant="elevated" padding="md">
      <RinColumn :gap="3">
        <RinSkeleton width="32%" height="1.25rem" />
        <RinSkeleton width="100%" height="3.25rem" />
        <RinSkeleton width="100%" height="3.25rem" />
      </RinColumn>
    </RinCard>

    <RinCard v-else-if="mailboxes.length === 0" variant="elevated" padding="lg">
      <RinEmptyState
        :icon="Mail"
        :title="t('emptyMailboxesTitle')"
        :description="t('emptyMailboxesDesc')"
      >
        <template #action>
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
        </template>
      </RinEmptyState>
    </RinCard>

    <RinCard v-else variant="elevated" padding="none" class="mailbox-shell">
      <div class="mailbox-workspace">
        <aside class="mailbox-pane-left">
          <div class="mailbox-pane-header">
            <RinRow :gap="2" align="center">
              <span class="rin-text" data-size="xs" data-weight="semibold" data-tone="muted">
                {{ t("mailboxesHeading") }}
              </span>
              <RinBadge tone="muted">{{ mailboxes.length }}</RinBadge>
            </RinRow>
            <RinButton
              type="button"
              size="sm"
              variant="ghost"
              :title="t('newMailbox')"
              @click="openCreateDialog"
            >
              <Plus :size="14" />
            </RinButton>
          </div>

          <div class="mailbox-sidebar-list">
            <div
              v-for="mb in mailboxes"
              :key="mb.id"
              class="mailbox-account-item"
              :data-active="mb.id === selectedMailboxId"
              @click="selectMailbox(mb.id)"
            >
              <span class="mailbox-account-icon">
                <Mail :size="14" />
              </span>
              <div class="mailbox-account-main">
                <span class="mailbox-account-addr">{{ mb.address }}</span>
                <span class="mailbox-account-sub">
                  {{ mb.label || t("mailboxCount", { count: mb.totalCount }) }}
                </span>
              </div>

              <RinBadge v-if="!mb.enabled" tone="warning">{{ t("paused") }}</RinBadge>
              <RinBadge v-else-if="mb.unreadCount > 0" tone="accent">{{ mb.unreadCount }}</RinBadge>

              <div class="mailbox-account-more" @click.stop>
                <RinDropdownMenu :items="getMailboxMenuItems(mb)" align="end">
                  <template #trigger>
                    <RinButton type="button" size="sm" variant="ghost">
                      <MoreVertical :size="14" />
                    </RinButton>
                  </template>
                </RinDropdownMenu>
              </div>
            </div>
          </div>
        </aside>

        <section class="mailbox-pane-right">
          <EmailDetailPanel
            v-if="activeMessage"
            :message="activeMessage"
            :has-prev="activeIndex > 0"
            :has-next="activeIndex >= 0 && activeIndex < messages.length - 1"
            @back="activeMessage = null"
            @prev="openMessage(messages[activeIndex - 1]!.id)"
            @next="openMessage(messages[activeIndex + 1]!.id)"
            @toggle-read="toggleActiveRead"
            @delete="deleteMessageById(activeMessage.id)"
          />

          <template v-else>
            <div class="mailbox-pane-header">
              <RinRow v-if="selectedMailbox" :gap="2" align="center" style="min-width: 0">
                <button
                  type="button"
                  class="mailbox-copy-pill"
                  :title="t('copyAddress')"
                  @click="copyAddress(selectedMailbox.address)"
                >
                  <span class="mailbox-copy-text">{{ selectedMailbox.address }}</span>
                  <Copy :size="12" />
                </button>
                <RinBadge v-if="!selectedMailbox.enabled" tone="warning">{{ t("paused") }}</RinBadge>
              </RinRow>

              <RinRow :gap="2" align="center" style="flex-shrink: 0">
                <RinSegmented
                  :model-value="filterMode"
                  :options="filterOptions"
                  @update:model-value="filterMode = $event as 'all' | 'unread'"
                />
                <RinButton
                  v-if="selectedMailbox && selectedMailbox.unreadCount > 0"
                  type="button"
                  size="sm"
                  variant="ghost"
                  :title="t('markAllRead')"
                  @click="handleMarkAllRead"
                >
                  <CheckCheck :size="14" />
                </RinButton>
                <RinButton
                  type="button"
                  size="sm"
                  variant="ghost"
                  :disabled="loadingMessages"
                  :title="t('refresh')"
                  @click="loadMessages(false)"
                >
                  <RefreshCw :size="14" />
                </RinButton>
              </RinRow>
            </div>

            <div class="mailbox-search-strip">
              <Search :size="14" />
              <input
                v-model="searchQuery"
                type="search"
                class="mailbox-search-input"
                :placeholder="t('searchPlaceholder')"
                @keyup.enter="loadMessages(false)"
              />
              <RinButton
                v-if="searchQuery"
                type="button"
                size="sm"
                variant="ghost"
                :title="t('clearSearch')"
                @click="clearSearch"
              >
                <X :size="13" />
              </RinButton>
            </div>

            <div v-if="loadingMessages && messages.length === 0" style="padding: 1rem">
              <RinColumn :gap="2">
                <RinSkeleton width="100%" height="3rem" />
                <RinSkeleton width="100%" height="3rem" />
                <RinSkeleton width="100%" height="3rem" />
              </RinColumn>
            </div>

            <div v-else-if="messages.length === 0" class="mailbox-empty-pane">
              <RinEmptyState
                :icon="Inbox"
                :title="t('emptyMessagesTitle')"
                :description="t('emptyMessagesDesc', { address: selectedMailbox?.address ?? '' })"
              >
                <template v-if="selectedMailbox" #action>
                  <RinButton
                    type="button"
                    size="sm"
                    variant="secondary"
                    @click="copyAddress(selectedMailbox.address)"
                  >
                    <Copy :size="14" />
                    <span>{{ t("copyAddress") }}</span>
                  </RinButton>
                </template>
              </RinEmptyState>
            </div>

            <div v-else class="mailbox-message-list">
              <div
                v-for="msg in messages"
                :key="msg.id"
                class="mailbox-message-row"
                @click="openMessage(msg.id)"
              >
                <span class="mailbox-unread-dot" :data-unread="!msg.isRead" />
                <span class="mailbox-avatar" :data-unread="!msg.isRead">
                  {{ getSenderInitial(msg.fromName, msg.fromAddress) }}
                </span>

                <div class="mailbox-message-main">
                  <div class="mailbox-message-line">
                    <span class="mailbox-sender-name" :data-unread="!msg.isRead">
                      {{ msg.fromName || msg.fromAddress }}
                    </span>
                    <span v-if="msg.fromName" class="mailbox-sender-addr">
                      &lt;{{ msg.fromAddress }}&gt;
                    </span>
                  </div>
                  <div class="mailbox-message-line">
                    <span class="mailbox-subject" :data-unread="!msg.isRead">
                      {{ msg.subject || t("noSubject") }}
                    </span>
                    <span v-if="msg.snippet" class="mailbox-snippet">— {{ msg.snippet }}</span>
                  </div>
                </div>

                <div class="mailbox-row-meta">
                  <Paperclip v-if="msg.hasAttachments" :size="13" />
                  <span class="mailbox-row-time">
                    {{ formatSmartDate(msg.receivedAt, locale) }}
                  </span>
                  <div class="mailbox-row-actions" @click.stop>
                    <RinButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      :title="msg.isRead ? t('markUnread') : t('markRead')"
                      @click="toggleRowRead(msg)"
                    >
                      <Mail v-if="msg.isRead" :size="14" />
                      <MailOpen v-else :size="14" />
                    </RinButton>
                    <RinButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      :title="t('deleteMessage')"
                      @click="deleteMessageById(msg.id)"
                    >
                      <Trash2 :size="14" />
                    </RinButton>
                  </div>
                </div>
              </div>

              <RinRow v-if="messages.length < totalMessages" justify="center" style="padding: 0.75rem">
                <RinButton
                  type="button"
                  size="sm"
                  variant="secondary"
                  :disabled="loadingMessages"
                  @click="loadMessages(true)"
                >
                  {{ t("loadMore") }}
                </RinButton>
              </RinRow>
            </div>
          </template>
        </section>
      </div>
    </RinCard>

    <MailboxFormDialog
      v-model:open="formOpen"
      :editing="editingMailbox"
      :suggested-domain="suggestedDomain"
      @saved="onMailboxSaved"
    />

    <MailboxSetupDialog v-model:open="guideOpen" />
  </RinColumn>
</template>
