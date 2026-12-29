<script setup lang="ts">
import { RinButton, RinCheckbox } from "@openrin/ui";
import { Mail, MailOpen, Paperclip, Trash2 } from "lucide-vue-next";
import type { MailboxMessageListItemDTO } from "../server/types.ts";
import { formatSmartDate } from "./format.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  message: MailboxMessageListItemDTO;
  active: boolean;
  selectMode: boolean;
  selected: boolean;
  locale: string;
}>();

const emit = defineEmits<{
  open: [id: number];
  toggleSelect: [id: number, shiftKey: boolean];
  toggleRead: [message: MailboxMessageListItemDTO];
  delete: [id: number];
}>();

const { t } = useMailboxI18n();

function handleRowClick(event: MouseEvent) {
  if (props.selectMode) {
    emit("toggleSelect", props.message.id, event.shiftKey);
    return;
  }
  emit("open", props.message.id);
}

function handleRowKeydown(event: KeyboardEvent) {
  if (event.target !== event.currentTarget) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  if (props.selectMode) {
    emit("toggleSelect", props.message.id, event.shiftKey);
    return;
  }
  emit("open", props.message.id);
}
</script>

<template>
  <div
    class="mailbox-message-row"
    role="button"
    tabindex="0"
    :aria-current="!props.selectMode && props.active ? 'true' : undefined"
    :aria-pressed="props.selectMode ? props.selected : undefined"
    :data-active="!props.selectMode && props.active ? 'true' : undefined"
    :data-selecting="props.selectMode ? 'true' : undefined"
    :data-selected="props.selectMode && props.selected ? 'true' : undefined"
    :data-unread="!props.message.isRead ? 'true' : undefined"
    @click="handleRowClick($event)"
    @keydown="handleRowKeydown($event)"
  >
    <div class="mailbox-message-row-inner">
      <div v-if="props.selectMode" class="mailbox-row-checkbox" @click.stop>
        <RinCheckbox
          :model-value="props.selected"
          :aria-label="props.message.subject || t('plugin.mailbox.noSubject')"
          @select="(_v, ev) => emit('toggleSelect', props.message.id, ev.shiftKey)"
        />
      </div>

      <div class="mailbox-message-row-content">
        <div class="mailbox-message-top">
          <div class="mailbox-message-sender-wrap">
            <span class="mailbox-unread-dot" :data-unread="!props.message.isRead" />
            <span class="mailbox-sender-name" :data-unread="!props.message.isRead">
              {{ props.message.fromName || props.message.fromAddress }}
            </span>
          </div>

          <div class="mailbox-row-meta">
            <span class="mailbox-row-meta-idle">
              <Paperclip v-if="props.message.hasAttachments" :size="12" />
              <span class="mailbox-row-time">{{ formatSmartDate(props.message.receivedAt, props.locale) }}</span>
            </span>
            <div class="mailbox-row-actions" @click.stop>
              <RinButton
                type="button"
                size="sm"
                variant="ghost"
                class="mailbox-row-action-btn"
                :title="props.message.isRead ? t('plugin.mailbox.markUnread') : t('plugin.mailbox.markRead')"
                :aria-label="props.message.isRead ? t('plugin.mailbox.markUnread') : t('plugin.mailbox.markRead')"
                @click="emit('toggleRead', props.message)"
              >
                <Mail v-if="props.message.isRead" :size="13" />
                <MailOpen v-else :size="13" />
              </RinButton>
              <RinButton
                type="button"
                size="sm"
                variant="ghost"
                class="mailbox-row-action-btn"
                :title="t('plugin.mailbox.deleteMessage')"
                :aria-label="t('plugin.mailbox.deleteMessage')"
                @click="emit('delete', props.message.id)"
              >
                <Trash2 :size="13" />
              </RinButton>
            </div>
          </div>
        </div>

        <div class="mailbox-message-subject-line" :data-unread="!props.message.isRead">
          {{ props.message.subject || t("plugin.mailbox.noSubject") }}
        </div>
        <div v-if="props.message.snippet" class="mailbox-message-snippet-line">
          {{ props.message.snippet }}
        </div>
      </div>
    </div>
  </div>
</template>
