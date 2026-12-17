<script setup lang="ts">
import {
  confirmDialog,
  RinBadge,
  RinButton,
  RinColumn,
  RinDialog,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinEmptyState,
  RinInput,
  RinRow,
  toast,
} from "@openrin/ui";
import {
  BookOpen,
  CheckCheck,
  Copy,
  Inbox,
  Mail,
  MoreVertical,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-vue-next";
import { computed, onMounted, ref, watch } from "vue";
import { mailboxApi } from "./api.ts";
import EmailDetailPanel from "./EmailDetailPanel.vue";
import MailboxFormDialog from "./MailboxFormDialog.vue";
import type {
  MailboxMessageDetailDTO,
  MailboxMessageListItemDTO,
  MailboxSummaryDTO,
} from "./types.ts";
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
const searchQuery = ref("");
const unreadOnly = ref(false);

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
      unreadOnly: unreadOnly.value,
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

watch(unreadOnly, () => {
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

async function toggleActiveRead(isRead: boolean) {
  if (!activeMessage.value) return;
  try {
    await mailboxApi.setMessageRead(activeMessage.value.id, isRead);
    const prev = activeMessage.value.isRead;
    activeMessage.value.isRead = isRead;
    const row = messages.value.find((m) => m.id === activeMessage.value!.id);
    if (row) row.isRead = isRead;
    const mb = mailboxes.value.find((m) => m.id === activeMessage.value!.mailboxId);
    if (mb && prev !== isRead) {
      mb.unreadCount = Math.max(0, mb.unreadCount + (isRead ? -1 : 1));
    }
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
  }
}

async function deleteActiveMessage() {
  if (!activeMessage.value) return;
  const ok = await confirmDialog({
    title: t("deleteMessageTitle"),
    description: t("deleteMessageDesc"),
    confirmLabel: t("deleteMessage"),
    cancelLabel: t("cancel"),
    tone: "danger",
  });
  if (!ok) return;
  try {
    await mailboxApi.deleteMessage(activeMessage.value.id);
    toast.success(t("deleted"));
    activeMessage.value = null;
    await Promise.all([loadMailboxes(true), loadMessages(false)]);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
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
    {
      id: "copy",
      label: t("copyAddress"),
      icon: Copy,
      onSelect: () => copyAddress(mb.address),
    },
    {
      id: "edit",
      label: t("editMailbox"),
      icon: Pencil,
      onSelect: () => openEditDialog(mb),
    },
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
      <RinColumn :gap="1">
        <RinRow :gap="2" align="center">
          <h1 class="rin-text" data-size="xl" style="margin: 0">{{ t("title") }}</h1>
          <RinBadge v-if="totalUnread > 0" tone="accent">
            {{ t("unreadCount", { count: totalUnread }) }}
          </RinBadge>
        </RinRow>
        <p class="rin-text" data-size="sm" data-tone="muted" style="margin: 0">
          {{ t("subtitle") }}
        </p>
      </RinColumn>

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

    <RinEmptyState
      v-if="!loadingMailboxes && mailboxes.length === 0"
      :icon="Mail"
      :title="t('emptyMailboxesTitle')"
      :description="t('emptyMailboxesDesc')"
    >
      <template #action>
        <RinButton type="button" variant="primary" @click="openCreateDialog">
          <Plus :size="14" />
          <span>{{ t("createFirstMailbox") }}</span>
        </RinButton>
      </template>
    </RinEmptyState>

    <div v-else-if="mailboxes.length > 0" class="mailbox-workspace">
      <aside class="mailbox-sidebar">
        <div class="mailbox-sidebar-header">
          <span class="rin-text" data-size="sm">{{ t("mailboxesHeading") }}</span>
          <RinBadge tone="muted">{{ mailboxes.length }}</RinBadge>
        </div>

        <div class="mailbox-sidebar-list">
          <div
            v-for="mb in mailboxes"
            :key="mb.id"
            class="mailbox-account-item"
            :data-active="mb.id === selectedMailboxId"
            @click="selectMailbox(mb.id)"
          >
            <div class="mailbox-account-main">
              <span class="mailbox-account-addr">{{ mb.address }}</span>
              <span class="mailbox-account-sub">
                {{ mb.label || (mb.enabled ? `${mb.totalCount}` : t("paused")) }}
              </span>
            </div>

            <RinBadge v-if="!mb.enabled" tone="warning">{{ t("paused") }}</RinBadge>
            <RinBadge v-else-if="mb.unreadCount > 0" tone="accent">{{ mb.unreadCount }}</RinBadge>

            <div @click.stop>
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

      <section class="mailbox-content">
        <EmailDetailPanel
          v-if="activeMessage"
          :message="activeMessage"
          :has-prev="activeIndex > 0"
          :has-next="activeIndex >= 0 && activeIndex < messages.length - 1"
          @back="activeMessage = null"
          @prev="openMessage(messages[activeIndex - 1]!.id)"
          @next="openMessage(messages[activeIndex + 1]!.id)"
          @toggle-read="toggleActiveRead"
          @delete="deleteActiveMessage"
        />

        <template v-else>
          <div v-if="selectedMailbox" class="mailbox-context-bar">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-text" data-size="sm" style="font-weight: 600">
                {{ selectedMailbox.address }}
              </span>
              <span v-if="selectedMailbox.label" class="rin-text" data-size="xs" data-tone="muted">
                · {{ selectedMailbox.label }}
              </span>
              <RinBadge v-if="!selectedMailbox.enabled" tone="warning">{{ t("paused") }}</RinBadge>
            </RinRow>
            <RinButton
              type="button"
              size="sm"
              variant="ghost"
              @click="copyAddress(selectedMailbox.address)"
            >
              <Copy :size="13" />
              <span>{{ t("copyAddress") }}</span>
            </RinButton>
          </div>

          <div class="mailbox-toolbar">
            <div class="mailbox-search-box">
              <RinInput
                v-model="searchQuery"
                :placeholder="t('searchPlaceholder')"
                @keyup.enter="loadMessages(false)"
              />
            </div>

            <RinRow :gap="2" align="center" wrap>
              <RinButton
                type="button"
                size="sm"
                :variant="unreadOnly ? 'primary' : 'secondary'"
                @click="unreadOnly = !unreadOnly"
              >
                {{ t("unreadOnly") }}
              </RinButton>
              <RinButton
                v-if="selectedMailbox && selectedMailbox.unreadCount > 0"
                type="button"
                size="sm"
                variant="secondary"
                @click="handleMarkAllRead"
              >
                <CheckCheck :size="14" />
                <span>{{ t("markAllRead") }}</span>
              </RinButton>
              <RinButton
                type="button"
                size="sm"
                variant="secondary"
                :disabled="loadingMessages"
                @click="loadMessages(false)"
              >
                <RefreshCw :size="14" />
                <span>{{ t("refresh") }}</span>
              </RinButton>
            </RinRow>
          </div>

          <RinEmptyState
            v-if="!loadingMessages && messages.length === 0"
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

          <div v-else class="mailbox-message-list">
            <div
              v-for="msg in messages"
              :key="msg.id"
              class="mailbox-message-row"
              @click="openMessage(msg.id)"
            >
              <span class="mailbox-unread-dot" :data-unread="!msg.isRead" />

              <div class="mailbox-message-main">
                <RinRow :gap="2" align="center" wrap>
                  <span class="rin-text" data-size="xs" data-tone="muted">
                    {{ msg.fromName ? `${msg.fromName} <${msg.fromAddress}>` : msg.fromAddress }}
                  </span>
                </RinRow>
                <div class="mailbox-message-subject" :data-unread="!msg.isRead">
                  {{ msg.subject || t("noSubject") }}
                </div>
                <div v-if="msg.snippet" class="mailbox-message-snippet">
                  {{ msg.snippet }}
                </div>
              </div>

              <RinRow :gap="2" align="center">
                <Paperclip v-if="msg.hasAttachments" :size="13" />
                <span class="rin-text" data-size="xs" data-tone="muted">
                  {{ msg.receivedAt.slice(0, 16).replace("T", " ") }}
                </span>
              </RinRow>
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

    <MailboxFormDialog
      v-model:open="formOpen"
      :editing="editingMailbox"
      :suggested-domain="suggestedDomain"
      @saved="onMailboxSaved"
    />

    <RinDialog v-model:open="guideOpen" :title="t('setupTitle')">
      <RinColumn :gap="2">
        <p class="rin-text" data-size="sm" style="margin: 0">{{ t("setupStep1") }}</p>
        <p class="rin-text" data-size="sm" style="margin: 0">{{ t("setupStep2") }}</p>
        <p class="rin-text" data-size="sm" style="margin: 0">{{ t("setupStep3") }}</p>
      </RinColumn>
    </RinDialog>
  </RinColumn>
</template>
