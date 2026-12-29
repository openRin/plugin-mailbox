<script setup lang="ts">
import { RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { Download, Paperclip } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import type { MailboxAttachmentDTO } from "../server/types.ts";
import { mailboxApi } from "./api.ts";
import { formatBytes } from "./format.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  messageId: number;
  attachments: MailboxAttachmentDTO[];
}>();

const { t } = useMailboxI18n();
const previewImage = ref<MailboxAttachmentDTO | null>(null);

watch(
  () => props.messageId,
  () => {
    previewImage.value = null;
  },
);

const imageAttachments = computed(() =>
  props.attachments.filter((att) => att.isImage && att.downloadable && att.id),
);

const fileAttachments = computed(() =>
  props.attachments.filter((att) => !(att.isImage && att.downloadable && att.id)),
);
</script>

<template>
  <div v-if="props.attachments.length > 0" class="mailbox-attachments-strip">
    <div v-if="imageAttachments.length > 0" class="mailbox-att-image-grid">
      <div v-for="att in imageAttachments" :key="att.id ?? att.filename" class="mailbox-att-image-card">
        <button
          type="button"
          class="mailbox-att-thumb-btn"
          :title="t('plugin.mailbox.previewImage')"
          :aria-label="`${t('plugin.mailbox.previewImage')}: ${att.filename}`"
          @click="previewImage = att"
        >
          <img
            :src="mailboxApi.getAttachmentUrl(props.messageId, att.id!, 'inline')"
            :alt="att.filename"
            loading="lazy"
            class="mailbox-att-thumb"
          />
        </button>
        <div class="mailbox-att-image-meta">
          <span class="mailbox-att-name">{{ att.filename }}</span>
          <a
            :href="mailboxApi.getAttachmentUrl(props.messageId, att.id!, 'download')"
            :download="att.filename"
            class="mailbox-att-dl-link"
            :title="t('plugin.mailbox.downloadAttachment')"
            :aria-label="`${t('plugin.mailbox.downloadAttachment')}: ${att.filename}`"
          >
            <Download :size="13" />
          </a>
        </div>
      </div>
    </div>

    <div v-if="fileAttachments.length > 0" class="mailbox-att-file-row">
      <template v-for="(att, idx) in fileAttachments" :key="att.id ?? idx">
        <a
          v-if="att.downloadable && att.id"
          :href="mailboxApi.getAttachmentUrl(props.messageId, att.id, 'download')"
          :download="att.filename"
          class="mailbox-att-chip"
          :title="t('plugin.mailbox.downloadAttachment')"
        >
          <Paperclip :size="13" />
          <span class="mailbox-att-name">{{ att.filename }}</span>
          <span class="mailbox-att-size">{{ formatBytes(att.size) }}</span>
          <Download :size="13" />
        </a>
        <span
          v-else
          class="mailbox-att-chip"
          data-disabled="true"
          :title="t('plugin.mailbox.attachmentUnavailable')"
        >
          <Paperclip :size="13" />
          <span class="mailbox-att-name">{{ att.filename }}</span>
          <span class="mailbox-att-size">{{ formatBytes(att.size) }}</span>
        </span>
      </template>
    </div>

    <RinDialog
      :open="previewImage !== null"
      :title="previewImage?.filename ?? ''"
      @update:open="!$event && (previewImage = null)"
    >
      <RinColumn v-if="previewImage && previewImage.id" :gap="3">
        <div class="mailbox-lightbox-frame">
          <img
            :src="mailboxApi.getAttachmentUrl(props.messageId, previewImage.id, 'inline')"
            :alt="previewImage.filename"
            class="mailbox-lightbox-img"
          />
        </div>
        <RinRow justify="between" align="center">
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ previewImage.contentType }} · {{ formatBytes(previewImage.size) }}
          </span>
          <a
            :href="mailboxApi.getAttachmentUrl(props.messageId, previewImage.id, 'download')"
            :download="previewImage.filename"
            class="mailbox-lightbox-dl"
          >
            <Download :size="14" />
            <span>{{ t("plugin.mailbox.downloadAttachment") }}</span>
          </a>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </div>
</template>
