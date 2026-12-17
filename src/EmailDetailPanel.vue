<script setup lang="ts">
import { RinBadge, RinButton, RinColumn, RinRow, RinSegmented } from "@openrin/ui";
import { ArrowLeft, ChevronLeft, ChevronRight, Mail, MailOpen, Paperclip, Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { formatBytes, formatFullDateTime, getSenderInitial } from "./format.ts";
import type { MailboxMessageDetailDTO } from "./types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  message: MailboxMessageDetailDTO;
  hasPrev: boolean;
  hasNext: boolean;
}>();

const emit = defineEmits<{
  back: [];
  prev: [];
  next: [];
  toggleRead: [isRead: boolean];
  delete: [];
}>();

const { locale, t } = useMailboxI18n();
const viewMode = ref<"html" | "text" | "headers">("html");

watch(
  () => props.message.id,
  () => {
    viewMode.value = props.message.htmlBody ? "html" : "text";
  },
  { immediate: true },
);

const viewOptions = computed(() => {
  const opts: Array<{ value: string; label: string }> = [];
  if (props.message.htmlBody) opts.push({ value: "html", label: t("viewHtml") });
  opts.push({ value: "text", label: t("viewText") });
  opts.push({ value: "headers", label: t("viewHeaders") });
  return opts;
});

const sandboxedSrcDoc = computed(() => {
  const body = props.message.htmlBody || "";
  return `<!doctype html><html><head><meta charset="utf-8" /><style>
    body { margin: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #18181b; background: #ffffff; line-height: 1.65; word-break: break-word; }
    img { max-width: 100%; height: auto; }
    pre { overflow-x: auto; }
    a { color: #2563eb; }
  </style></head><body>${body}</body></html>`;
});

const formattedHeaders = computed(() =>
  Object.entries(props.message.headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n"),
);
</script>

<template>
  <div class="mailbox-detail-wrap">
    <div class="mailbox-pane-header">
      <RinRow :gap="1" align="center">
        <RinButton type="button" size="sm" variant="ghost" @click="emit('back')">
          <ArrowLeft :size="14" />
          <span>{{ t("backToList") }}</span>
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          :disabled="!props.hasPrev"
          :title="t('prevMessage')"
          @click="emit('prev')"
        >
          <ChevronLeft :size="14" />
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          :disabled="!props.hasNext"
          :title="t('nextMessage')"
          @click="emit('next')"
        >
          <ChevronRight :size="14" />
        </RinButton>
      </RinRow>

      <RinRow :gap="2" align="center" wrap>
        <RinSegmented
          :model-value="viewMode"
          :options="viewOptions"
          @update:model-value="viewMode = $event as 'html' | 'text' | 'headers'"
        />
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          :title="props.message.isRead ? t('markUnread') : t('markRead')"
          @click="emit('toggleRead', !props.message.isRead)"
        >
          <Mail v-if="props.message.isRead" :size="14" />
          <MailOpen v-else :size="14" />
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          :title="t('deleteMessage')"
          @click="emit('delete')"
        >
          <Trash2 :size="14" />
        </RinButton>
      </RinRow>
    </div>

    <div class="mailbox-detail-header">
      <h2 class="rin-text" data-size="md" data-weight="semibold" style="margin: 0">
        {{ props.message.subject || t("noSubject") }}
      </h2>

      <RinRow justify="between" align="center" wrap :gap="3">
        <RinRow :gap="2" align="center" style="min-width: 0">
          <span class="mailbox-avatar" :data-unread="!props.message.isRead">
            {{ getSenderInitial(props.message.fromName, props.message.fromAddress) }}
          </span>
          <RinColumn :gap="0" style="min-width: 0">
            <RinRow :gap="1" align="center" wrap>
              <span class="rin-text" data-size="sm" data-weight="semibold">
                {{ props.message.fromName || props.message.fromAddress }}
              </span>
              <span v-if="props.message.fromName" class="rin-text" data-size="xs" data-tone="muted">
                &lt;{{ props.message.fromAddress }}&gt;
              </span>
            </RinRow>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("to") }}: {{ props.message.toAddress }}
            </span>
          </RinColumn>
        </RinRow>

        <RinRow :gap="2" align="center">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ formatFullDateTime(props.message.receivedAt, locale) }}
          </span>
          <RinBadge tone="muted">{{ formatBytes(props.message.rawSize) }}</RinBadge>
        </RinRow>
      </RinRow>

      <RinRow
        v-if="props.message.cc.length > 0 || props.message.replyTo"
        :gap="3"
        align="center"
        wrap
      >
        <span v-if="props.message.cc.length > 0" class="rin-text" data-size="xs" data-tone="muted">
          {{ t("cc") }}: {{ props.message.cc.join(", ") }}
        </span>
        <span v-if="props.message.replyTo" class="rin-text" data-size="xs" data-tone="muted">
          {{ t("replyTo") }}: {{ props.message.replyTo }}
        </span>
      </RinRow>

      <RinRow v-if="props.message.attachments.length > 0" :gap="2" align="center" wrap>
        <Paperclip :size="13" />
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("attachments") }}:</span>
        <RinBadge v-for="(att, idx) in props.message.attachments" :key="idx" tone="muted">
          {{ att.filename }} · {{ formatBytes(att.size) }}
        </RinBadge>
      </RinRow>
    </div>

    <div class="mailbox-detail-body">
      <iframe
        v-if="viewMode === 'html' && props.message.htmlBody"
        class="mailbox-html-frame"
        sandbox=""
        :srcdoc="sandboxedSrcDoc"
        :title="props.message.subject || t('noSubject')"
      />
      <pre v-else-if="viewMode === 'text'" class="mailbox-plain-pre">{{
        props.message.textBody || t("emptyBody")
      }}</pre>
      <pre v-else class="mailbox-plain-pre">{{ formattedHeaders || t("emptyBody") }}</pre>
    </div>
  </div>
</template>
