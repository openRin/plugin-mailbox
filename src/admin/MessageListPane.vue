<script setup lang="ts">
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinRow,
  RinSegmented,
  RinSkeleton,
} from "@openrin/ui";
import {
  CheckCheck,
  Copy,
  Inbox,
  ListChecks,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-vue-next";
import { computed } from "vue";
import { formatSmartDate } from "./format.ts";
import type { MailboxMessageListItemDTO, MailboxSummaryDTO } from "../server/types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  selectedMailbox: MailboxSummaryDTO | null;
  messages: MailboxMessageListItemDTO[];
  totalMessages: number;
  activeMessageId: number | null;
  loading: boolean;
  searchQuery: string;
  filterMode: "all" | "unread";
  selectMode: boolean;
  selectedIds: number[];
  deletingBatch: boolean;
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
  toggleSelectMode: [];
  toggleSelectMessage: [id: number, shiftKey: boolean];
  toggleSelectAll: [];
  batchDelete: [];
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

const selectedSet = computed(() => new Set(props.selectedIds));
const allSelected = computed(
  () => props.messages.length > 0 && props.messages.every((m) => selectedSet.value.has(m.id)),
);
const someSelected = computed(() => props.selectedIds.length > 0 && !allSelected.value);
const selectedCountLabel = computed(() =>
  props.selectedIds.length > 0
    ? t("selectedCount", { count: props.selectedIds.length })
    : t("selectAll"),
);

function handleRowClick(id: number, event: MouseEvent) {
  if (props.selectMode) {
    emit("toggleSelectMessage", id, event.shiftKey);
    return;
  }
  emit("openMessage", id);
}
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
          v-if="props.messages.length > 0 || props.selectMode"
          type="button"
          size="sm"
          :variant="props.selectMode ? 'secondary' : 'ghost'"
          :title="t('batchSelect')"
          :aria-label="t('batchSelect')"
          @click="emit('toggleSelectMode')"
        >
          <ListChecks :size="14" />
        </RinButton>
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

    <div v-if="props.selectMode" class="mailbox-batch-strip">
      <RinCheckbox
        :model-value="allSelected"
        :indeterminate="someSelected"
        :label="selectedCountLabel"
        @update:model-value="emit('toggleSelectAll')"
      />
      <RinRow :gap="1" align="center">
        <RinButton
          type="button"
          size="sm"
          variant="danger"
          :disabled="props.selectedIds.length === 0 || props.deletingBatch"
          :loading="props.deletingBatch"
          @click="emit('batchDelete')"
        >
          <Trash2 :size="13" />
          <span>{{ t("batchDelete") }}</span>
        </RinButton>
        <RinButton type="button" size="sm" variant="ghost" @click="emit('toggleSelectMode')">
          {{ t("exitBatchSelect") }}
        </RinButton>
      </RinRow>
    </div>

    <div v-else class="mailbox-filter-strip">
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
        :data-active="!props.selectMode && msg.id === props.activeMessageId ? 'true' : undefined"
        :data-selecting="props.selectMode ? 'true' : undefined"
        :data-selected="props.selectMode && selectedSet.has(msg.id) ? 'true' : undefined"
        :data-unread="!msg.isRead ? 'true' : undefined"
        @click="handleRowClick(msg.id, $event)"
      >
        <div class="mailbox-message-row-inner">
          <div v-if="props.selectMode" class="mailbox-row-checkbox" @click.stop>
            <RinCheckbox
              :model-value="selectedSet.has(msg.id)"
              :aria-label="msg.subject || t('noSubject')"
              @select="(_v, ev) => emit('toggleSelectMessage', msg.id, ev.shiftKey)"
            />
          </div>

          <div class="mailbox-message-row-content">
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
