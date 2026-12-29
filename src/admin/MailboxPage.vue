<script setup lang="ts">
import "./mailbox.less";
import { RinButton, RinColumn, RinRow, RinSkeleton } from "@openrin/ui";
import { BookOpen, Mail, Plus } from "lucide-vue-next";
import EmailDetailPanel from "./EmailDetailPanel.vue";
import MailboxFormDialog from "./MailboxFormDialog.vue";
import MailboxSetupDialog from "./MailboxSetupDialog.vue";
import MailboxSidebar from "./MailboxSidebar.vue";
import MailboxStatusBanner from "./MailboxStatusBanner.vue";
import MessageListPane from "./MessageListPane.vue";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";
import { useMailboxPage } from "./use-mailbox-page.ts";

const { t } = useMailboxI18n();
const {
  mailboxes,
  suggestedDomain,
  selectedMailboxId,
  messages,
  totalMessages,
  activeMessage,
  loadingMailboxes,
  loadingMessages,
  checkingRouting,
  routingStatus,
  bannerDismissed,
  searchQuery,
  filterMode,
  formOpen,
  editingMailbox,
  guideOpen,
  selectedMailbox,
  activeIndex,
  selectMode,
  selectedIds,
  deletingBatch,
  checkRoutingStatus,
  loadMessages,
  selectMailbox,
  closeMessage,
  openMessage,
  toggleRowRead,
  deleteMessageById,
  toggleActiveRead,
  handleMarkAllRead,
  copyAddress,
  clearSearch,
  toggleSelectMode,
  toggleSelectMessage,
  toggleSelectAll,
  batchDeleteSelected,
  openCreateDialog,
  openEditDialog,
  onMailboxSaved,
  toggleMailboxEnabled,
  deleteMailbox,
} = useMailboxPage();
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
          {{ t("plugin.mailbox.emptyMailboxesTitle") }}
        </h2>
        <p class="rin-text" data-size="xs" data-tone="muted">
          {{ t("plugin.mailbox.emptyMailboxesDesc") }}
        </p>
        <RinRow :gap="2" align="center" wrap justify="center">
          <RinButton type="button" size="sm" variant="primary" @click="openCreateDialog">
            <Plus :size="14" />
            <span>{{ t("plugin.mailbox.createFirstMailbox") }}</span>
          </RinButton>
          <RinButton type="button" size="sm" variant="secondary" @click="guideOpen = true">
            <BookOpen :size="14" />
            <span>{{ t("plugin.mailbox.setupGuide") }}</span>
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
        @back="closeMessage"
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
