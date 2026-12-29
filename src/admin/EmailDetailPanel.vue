<script setup lang="ts">
import { RinButton, RinColumn, RinRow, RinSegmented } from "@openrin/ui";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  Mail,
  MailOpen,
  Trash2,
} from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import type { MailboxMessageDetailDTO, MailboxSummaryDTO } from "../server/types.ts";
import { mailboxApi } from "./api.ts";
import EmailAttachmentsBar from "./EmailAttachmentsBar.vue";
import { formatBytes, formatFullDateTime, getSenderInitial } from "./format.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  message: MailboxMessageDetailDTO | null;
  selectedMailbox: MailboxSummaryDTO | null;
  hasMessages: boolean;
  hasPrev: boolean;
  hasNext: boolean;
}>();

const emit = defineEmits<{
  back: [];
  prev: [];
  next: [];
  toggleRead: [isRead: boolean];
  delete: [];
  copyAddress: [address: string];
}>();

const { locale, t } = useMailboxI18n();
const viewMode = ref<"html" | "text" | "headers">("html");
const cidDataUrls = ref<Record<string, string>>({});
let cidLoadSeq = 0;

async function resolveInlineCidImages(msg: MailboxMessageDetailDTO | null) {
  const seq = ++cidLoadSeq;
  cidDataUrls.value = {};
  if (!msg?.htmlBody || !msg.attachments.length) return;

  const cidAttachments = msg.attachments.filter(
    (att) =>
      att.contentId &&
      att.downloadable &&
      att.id &&
      att.isImage &&
      msg.htmlBody.includes(`cid:${att.contentId}`),
  );
  if (cidAttachments.length === 0) return;

  const resolved: Record<string, string> = {};
  await Promise.all(
    cidAttachments.map(async (att) => {
      if (!att.id || !att.contentId) return;
      const url = await mailboxApi.fetchAttachmentDataUrl(msg.id, att.id, att.contentType);
      if (url) resolved[att.contentId] = url;
    }),
  );
  if (seq === cidLoadSeq) {
    cidDataUrls.value = resolved;
  }
}

watch(
  () => props.message?.id,
  () => {
    viewMode.value = props.message?.htmlBody ? "html" : "text";
    void resolveInlineCidImages(props.message);
  },
  { immediate: true },
);

const viewOptions = computed(() => {
  const opts: Array<{ value: string; label: string }> = [];
  if (props.message?.htmlBody) opts.push({ value: "html", label: t("plugin.mailbox.viewHtml") });
  opts.push({ value: "text", label: t("plugin.mailbox.viewText") });
  opts.push({ value: "headers", label: t("plugin.mailbox.viewHeaders") });
  return opts;
});

const sandboxedSrcDoc = computed(() => {
  let body = props.message?.htmlBody || "";
  for (const [cid, dataUrl] of Object.entries(cidDataUrls.value)) {
    body = body.split(`cid:${cid}`).join(dataUrl);
  }
  return `<!doctype html><html><head><meta charset="utf-8" /><style>
    body { margin: 20px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #18181b; background: #ffffff; line-height: 1.65; word-break: break-word; }
    img { max-width: 100%; height: auto; }
    pre { overflow-x: auto; }
    a { color: #2563eb; }
  </style></head><body>${body}</body></html>`;
});

const formattedHeaders = computed(() =>
  props.message
    ? Object.entries(props.message.headers)
        .map(([k, v]) => `${k}: ${v}`)
        .join("\n")
    : "",
);
</script>

<template>
  <section class="mailbox-pane-detail">
    <div v-if="!props.message" class="mailbox-empty-pane">
      <div class="mailbox-flat-empty">
        <MailOpen :size="26" class="mailbox-flat-empty-icon" />
        <p class="rin-text" data-size="sm" data-weight="semibold">
          {{ props.hasMessages ? t("plugin.mailbox.selectMessageTitle") : t("plugin.mailbox.emptyMessagesTitle") }}
        </p>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{
            props.hasMessages
              ? t("plugin.mailbox.selectMessageDesc")
              : t("plugin.mailbox.emptyMessagesDesc", { address: props.selectedMailbox?.address ?? "" })
          }}
        </p>
        <RinButton
          v-if="!props.hasMessages && props.selectedMailbox"
          type="button"
          size="sm"
          variant="secondary"
          @click="emit('copyAddress', props.selectedMailbox.address)"
        >
          <Copy :size="14" />
          <span>{{ t("plugin.mailbox.copyAddress") }}</span>
        </RinButton>
      </div>
    </div>

    <div v-else class="mailbox-detail-wrap">
      <div class="mailbox-pane-header">
        <RinRow :gap="1" align="center" style="flex-shrink: 0">
          <RinButton
            type="button"
            size="sm"
            variant="ghost"
            class="mailbox-detail-back"
            @click="emit('back')"
          >
            <ArrowLeft :size="14" />
            <span>{{ t("plugin.mailbox.backToList") }}</span>
          </RinButton>
          <RinButton
            type="button"
            size="sm"
            variant="ghost"
            :disabled="!props.hasPrev"
            :title="t('plugin.mailbox.prevMessage')"
            :aria-label="t('plugin.mailbox.prevMessage')"
            @click="emit('prev')"
          >
            <ChevronLeft :size="14" />
          </RinButton>
          <RinButton
            type="button"
            size="sm"
            variant="ghost"
            :disabled="!props.hasNext"
            :title="t('plugin.mailbox.nextMessage')"
            :aria-label="t('plugin.mailbox.nextMessage')"
            @click="emit('next')"
          >
            <ChevronRight :size="14" />
          </RinButton>
        </RinRow>

        <RinRow :gap="2" align="center" wrap style="min-width: 0">
          <RinSegmented
            :model-value="viewMode"
            :options="viewOptions"
            @update:model-value="viewMode = $event as 'html' | 'text' | 'headers'"
          />
          <RinButton
            type="button"
            size="sm"
            variant="ghost"
            :title="props.message.isRead ? t('plugin.mailbox.markUnread') : t('plugin.mailbox.markRead')"
            :aria-label="props.message.isRead ? t('plugin.mailbox.markUnread') : t('plugin.mailbox.markRead')"
            @click="emit('toggleRead', !props.message.isRead)"
          >
            <Mail v-if="props.message.isRead" :size="14" />
            <MailOpen v-else :size="14" />
          </RinButton>
          <RinButton
            type="button"
            size="sm"
            variant="ghost"
            :title="t('plugin.mailbox.deleteMessage')"
            :aria-label="t('plugin.mailbox.deleteMessage')"
            @click="emit('delete')"
          >
            <Trash2 :size="14" />
          </RinButton>
        </RinRow>
      </div>

      <div class="mailbox-detail-header">
        <h2 class="rin-text" data-size="md" data-weight="semibold" style="margin: 0">
          {{ props.message.subject || t("plugin.mailbox.noSubject") }}
        </h2>

        <RinRow justify="between" align="center" wrap :gap="3">
          <RinRow :gap="2" align="center" style="min-width: 0">
            <span class="mailbox-avatar" :data-unread="!props.message.isRead">
              {{ getSenderInitial(props.message.fromName, props.message.fromAddress) }}
            </span>
            <RinColumn :gap="0" style="min-width: 0">
              <div class="mailbox-detail-sender-row">
                <span class="rin-text mailbox-detail-sender-name" data-size="sm" data-weight="semibold">
                  {{ props.message.fromName || props.message.fromAddress }}
                </span>
                <span
                  v-if="props.message.fromName"
                  class="rin-text mailbox-detail-sender-addr"
                  data-size="xs"
                  data-tone="muted"
                >
                  &lt;{{ props.message.fromAddress }}&gt;
                </span>
              </div>
              <span class="rin-text" data-size="xs" data-tone="muted">
                {{ t("plugin.mailbox.to") }}: {{ props.message.toAddress }}
              </span>
            </RinColumn>
          </RinRow>

          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ formatFullDateTime(props.message.receivedAt, locale) }} · {{ formatBytes(props.message.rawSize) }}
          </span>
        </RinRow>

        <RinRow
          v-if="props.message.cc.length > 0 || props.message.replyTo"
          :gap="3"
          align="center"
          wrap
        >
          <span v-if="props.message.cc.length > 0" class="rin-text" data-size="xs" data-tone="muted">
            {{ t("plugin.mailbox.cc") }}: {{ props.message.cc.join(", ") }}
          </span>
          <span v-if="props.message.replyTo" class="rin-text" data-size="xs" data-tone="muted">
            {{ t("plugin.mailbox.replyTo") }}: {{ props.message.replyTo }}
          </span>
        </RinRow>

        <EmailAttachmentsBar
          :message-id="props.message.id"
          :attachments="props.message.attachments"
        />
      </div>

      <div
        class="mailbox-detail-body"
        :data-mode="viewMode === 'html' && props.message.htmlBody ? 'html' : viewMode"
      >
        <iframe
          v-if="viewMode === 'html' && props.message.htmlBody"
          class="mailbox-html-frame"
          sandbox=""
          :srcdoc="sandboxedSrcDoc"
          :title="props.message.subject || t('plugin.mailbox.noSubject')"
        />
        <pre v-else-if="viewMode === 'text'" class="mailbox-plain-pre">{{
          props.message.textBody || t("plugin.mailbox.emptyBody")
        }}</pre>
        <pre v-else class="mailbox-plain-pre">{{ formattedHeaders || t("plugin.mailbox.emptyBody") }}</pre>
      </div>
    </div>
  </section>
</template>
