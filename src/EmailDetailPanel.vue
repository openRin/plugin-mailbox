<script setup lang="ts">
import { RinBadge, RinButton, RinColumn, RinRow } from "@openrin/ui";
import { ArrowLeft, ChevronLeft, ChevronRight, Mail, MailOpen, Paperclip, Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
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

const { t } = useMailboxI18n();
const viewMode = ref<"html" | "text" | "headers">("html");

watch(
  () => props.message.id,
  () => {
    viewMode.value = props.message.htmlBody ? "html" : "text";
  },
  { immediate: true },
);

const sandboxedSrcDoc = computed(() => {
  const body = props.message.htmlBody || "";
  return `<!doctype html><html><head><meta charset="utf-8" /><style>
    body { margin: 16px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #18181b; background: #ffffff; line-height: 1.6; word-break: break-word; }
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

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
</script>

<template>
  <div class="mailbox-detail-wrap">
    <div class="mailbox-toolbar">
      <RinRow :gap="2" align="center">
        <RinButton type="button" size="sm" variant="secondary" @click="emit('back')">
          <ArrowLeft :size="14" />
          <span>{{ t("backToList") }}</span>
        </RinButton>
        <RinButton type="button" size="sm" variant="ghost" :disabled="!props.hasPrev" @click="emit('prev')">
          <ChevronLeft :size="14" />
          <span>{{ t("prevMessage") }}</span>
        </RinButton>
        <RinButton type="button" size="sm" variant="ghost" :disabled="!props.hasNext" @click="emit('next')">
          <span>{{ t("nextMessage") }}</span>
          <ChevronRight :size="14" />
        </RinButton>
      </RinRow>

      <RinRow :gap="2" align="center">
        <RinButton
          type="button"
          size="sm"
          variant="secondary"
          @click="emit('toggleRead', !props.message.isRead)"
        >
          <Mail v-if="props.message.isRead" :size="14" />
          <MailOpen v-else :size="14" />
          <span>{{ props.message.isRead ? t("markUnread") : t("markRead") }}</span>
        </RinButton>
        <RinButton type="button" size="sm" variant="danger" @click="emit('delete')">
          <Trash2 :size="14" />
          <span>{{ t("deleteMessage") }}</span>
        </RinButton>
      </RinRow>
    </div>

    <div class="mailbox-detail-header">
      <h2 class="rin-text" data-size="lg" style="margin: 0">
        {{ props.message.subject || t("noSubject") }}
      </h2>

      <RinColumn :gap="1">
        <RinRow :gap="2" align="center" wrap>
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("from") }}:</span>
          <span class="rin-text" data-size="sm">
            {{
              props.message.fromName
                ? `${props.message.fromName} <${props.message.fromAddress}>`
                : props.message.fromAddress
            }}
          </span>
        </RinRow>
        <RinRow :gap="2" align="center" wrap>
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("to") }}:</span>
          <span class="rin-text" data-size="sm">{{ props.message.toAddress }}</span>
          <span class="rin-text" data-size="xs" data-tone="muted">· {{ props.message.receivedAt }}</span>
          <span class="rin-text" data-size="xs" data-tone="muted">· {{ formatBytes(props.message.rawSize) }}</span>
        </RinRow>
        <RinRow v-if="props.message.cc.length > 0" :gap="2" align="center" wrap>
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("cc") }}:</span>
          <span class="rin-text" data-size="xs">{{ props.message.cc.join(", ") }}</span>
        </RinRow>
        <RinRow v-if="props.message.replyTo" :gap="2" align="center" wrap>
          <span class="rin-text" data-size="xs" data-tone="muted">{{ t("replyTo") }}:</span>
          <span class="rin-text" data-size="xs">{{ props.message.replyTo }}</span>
        </RinRow>
      </RinColumn>

      <RinRow v-if="props.message.attachments.length > 0" :gap="2" align="center" wrap>
        <Paperclip :size="14" />
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("attachments") }}:</span>
        <RinBadge v-for="(att, idx) in props.message.attachments" :key="idx" tone="muted">
          {{ att.filename }} ({{ formatBytes(att.size) }})
        </RinBadge>
      </RinRow>

      <RinRow :gap="2" align="center">
        <RinButton
          v-if="props.message.htmlBody"
          type="button"
          size="sm"
          :variant="viewMode === 'html' ? 'primary' : 'secondary'"
          @click="viewMode = 'html'"
        >
          {{ t("viewHtml") }}
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          :variant="viewMode === 'text' ? 'primary' : 'secondary'"
          @click="viewMode = 'text'"
        >
          {{ t("viewText") }}
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          :variant="viewMode === 'headers' ? 'primary' : 'secondary'"
          @click="viewMode = 'headers'"
        >
          {{ t("viewHeaders") }}
        </RinButton>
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
