<script setup lang="ts">
import { RinBadge, RinButton, RinColumn, RinRow, RinSegmented, RinSkeleton } from "@openrin/ui";
import { CheckCheck, Copy, Inbox, Mail, MailOpen, Paperclip, RefreshCw, Search, Trash2, X } from "lucide-vue-next";
import { computed } from "vue";
import { formatSmartDate } from "./format.ts";
import type { MailboxMessageListItemDTO, MailboxSummaryDTO } from "./types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  selectedMailbox: MailboxSummaryDTO | null;
  messages: MailboxMessageListItemDTO[];
  totalMessages: number;
  activeMessageId: number | null;
  loading: boolean;
  searchQuery: string;
  filterMode: "all" | "unread";
}>();

const emit = defineEmits<{
  "update:searchQuery": [value: string];
  "update:filterMode": [value: "all" | "unread"];
  search: [];
  clearSearch: [];
  refresh: [];
  markAllRead: [];
  copyAddress: [address: string];
  openMessage: [id: number];
  toggleRead: [message: MailboxMessageListItemDTO];
  deleteMessage: [id: number];
  loadMore: [];
}>();

const { locale, t } = useMailboxI18n();

const filterOptions = computed(() => [
  { value: "all", label: t("allMessages") },
  {
    value: "unread",
    label: t("unreadOnly"),
    ...(props.selectedMailbox ? { count: props.selectedMailbox.unreadCount } : {}),
  },
]);
</script>

<template>
  <section class="mailbox-pane-list">
    <div class="mailbox-pane-header">
      <RinRow v-if="props.selectedMailbox" :gap="2" align="center" style="min-width: 0">
        <button
          type="button"
          class="mailbox-copy-pill"
          :title="t('copyAddress')"
          @click="emit('copyAddress', props.selectedMailbox.address)"
        >
          <span class="mailbox-copy-text">{{ props.selectedMailbox.address }}</span>
          <Copy :size="12" />
        </button>
        <RinBadge v-if="!props.selectedMailbox.enabled" tone="warning">{{ t("paused") }}</RinBadge>
      </RinRow>

      <RinRow :gap="1" align="center" style="flex-shrink: 0">
        <RinButton
          v-if="props.selectedMailbox && props.selectedMailbox.unreadCount > 0"
          type="button"
          size="sm"
          variant="ghost"
          :title="t('markAllRead')"
          @click="emit('markAllRead')"
        >
          <CheckCheck :size="14" />
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          :disabled="props.loading"
          :title="t('refresh')"
          @click="emit('refresh')"
        >
          <RefreshCw :size="14" :class="props.loading ? 'mailbox-spin' : undefined" />
        </RinButton>
      </RinRow>
    </div>

    <div class="mailbox-search-strip">
      <Search :size="14" />
      <input
        :value="props.searchQuery"
        type="search"
        class="mailbox-search-input"
        :placeholder="t('searchPlaceholder')"
        @input="emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
        @keyup.enter="emit('search')"
      />
      <RinButton
        v-if="props.searchQuery"
        type="button"
        size="sm"
        variant="ghost"
        :title="t('clearSearch')"
        @click="emit('clearSearch')"
      >
        <X :size="13" />
      </RinButton>
    </div>

    <div class="mailbox-filter-strip">
      <RinSegmented
        :model-value="props.filterMode"
        :options="filterOptions"
        @update:model-value="emit('update:filterMode', $event as 'all' | 'unread')"
      />
      <span class="rin-text" data-size="xs" data-tone="muted">
        {{ t("messageCount", { count: props.totalMessages }) }}
      </span>
    </div>

    <div v-if="props.loading && props.messages.length === 0" class="mailbox-list-skeleton">
      <RinColumn :gap="2">
        <RinSkeleton width="100%" height="4rem" />
        <RinSkeleton width="100%" height="4rem" />
        <RinSkeleton width="100%" height="4rem" />
      </RinColumn>
    </div>

    <div v-else-if="props.messages.length === 0" class="mailbox-empty-pane">
      <div class="mailbox-flat-empty">
        <Inbox :size="24" class="mailbox-flat-empty-icon" />
        <p class="rin-text" data-size="sm" data-weight="semibold">{{ t("emptyMessagesTitle") }}</p>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{ t("emptyMessagesDesc", { address: props.selectedMailbox?.address ?? "" }) }}
        </p>
        <RinButton
          v-if="props.selectedMailbox"
          type="button"
          size="sm"
          variant="secondary"
          @click="emit('copyAddress', props.selectedMailbox.address)"
        >
          <Copy :size="14" />
          <span>{{ t("copyAddress") }}</span>
        </RinButton>
      </div>
    </div>

    <div v-else class="mailbox-message-list">
      <div
        v-for="msg in props.messages"
        :key="msg.id"
        class="mailbox-message-row"
        :data-active="msg.id === props.activeMessageId ? 'true' : undefined"
        :data-unread="!msg.isRead ? 'true' : undefined"
        @click="emit('openMessage', msg.id)"
      >
        <div class="mailbox-message-top">
          <div class="mailbox-message-sender-wrap">
            <span class="mailbox-unread-dot" :data-unread="!msg.isRead" />
            <span class="mailbox-sender-name" :data-unread="!msg.isRead">
              {{ msg.fromName || msg.fromAddress }}
            </span>
          </div>

          <div class="mailbox-row-meta">
            <span class="mailbox-row-meta-idle">
              <Paperclip v-if="msg.hasAttachments" :size="12" />
              <span class="mailbox-row-time">{{ formatSmartDate(msg.receivedAt, locale) }}</span>
            </span>
            <div class="mailbox-row-actions" @click.stop>
              <RinButton
                type="button"
                size="sm"
                variant="ghost"
                class="mailbox-row-action-btn"
                :title="msg.isRead ? t('markUnread') : t('markRead')"
                @click="emit('toggleRead', msg)"
              >
                <Mail v-if="msg.isRead" :size="13" />
                <MailOpen v-else :size="13" />
              </RinButton>
              <RinButton
                type="button"
                size="sm"
                variant="ghost"
                class="mailbox-row-action-btn"
                :title="t('deleteMessage')"
                @click="emit('deleteMessage', msg.id)"
              >
                <Trash2 :size="13" />
              </RinButton>
            </div>
          </div>
        </div>

        <div class="mailbox-message-subject-line" :data-unread="!msg.isRead">
          {{ msg.subject || t("noSubject") }}
        </div>
        <div v-if="msg.snippet" class="mailbox-message-snippet-line">
          {{ msg.snippet }}
        </div>
      </div>

      <RinRow v-if="props.messages.length < props.totalMessages" justify="center" style="padding: 0.75rem">
        <RinButton
          type="button"
          size="sm"
          variant="secondary"
          :disabled="props.loading"
          @click="emit('loadMore')"
        >
          {{ t("loadMore") }}
        </RinButton>
      </RinRow>
    </div>
  </section>
</template>
