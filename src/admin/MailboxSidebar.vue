<script setup lang="ts">
import {
  RinBadge,
  RinButton,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { BookOpen, Copy, MoreVertical, Palette, Pencil, Plus, Trash2 } from "lucide-vue-next";
import { computed } from "vue";
import type { MailboxRoutingStatusDTO, MailboxSummaryDTO } from "../server/types.ts";
import { getMailboxInitial, resolveMailboxIcon } from "./mailbox-icons.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  mailboxes: MailboxSummaryDTO[];
  selectedMailboxId: number | null;
  routingStatus: MailboxRoutingStatusDTO | null;
  checkingRouting: boolean;
}>();

const emit = defineEmits<{
  select: [id: number];
  create: [];
  edit: [mailbox: MailboxSummaryDTO];
  toggleEnabled: [mailbox: MailboxSummaryDTO];
  copy: [address: string];
  delete: [mailbox: MailboxSummaryDTO];
  openGuide: [];
}>();

const { t } = useMailboxI18n();

const hasAnyCustomIcon = computed(() => props.mailboxes.some((m) => Boolean(m.icon)));

const statusSummary = computed(() => {
  if (props.checkingRouting && !props.routingStatus) {
    return { tone: "muted", label: t("plugin.mailbox.statusChecking") };
  }
  const s = props.routingStatus?.state;
  if (s === "connected") return { tone: "success", label: t("plugin.mailbox.statusConnected") };
  if (s === "mx_missing") return { tone: "danger", label: t("plugin.mailbox.statusMxMissing") };
  if (s === "no_worker_rule")
    return { tone: "danger", label: t("plugin.mailbox.statusNoWorkerRule") };
  if (s === "no_enabled_mailbox")
    return { tone: "warning", label: t("plugin.mailbox.statusNoEnabledMailbox") };
  if (s === "check_failed")
    return { tone: "warning", label: t("plugin.mailbox.statusCheckFailed") };
  return { tone: "warning", label: t("plugin.mailbox.statusUnverified") };
});

function getMailboxMenuItems(mb: MailboxSummaryDTO): RinDropdownMenuItem[] {
  return [
    {
      id: "copy",
      label: t("plugin.mailbox.copyAddress"),
      icon: Copy,
      onSelect: () => emit("copy", mb.address),
    },
    {
      id: "edit",
      label: t("plugin.mailbox.editMailbox"),
      icon: Pencil,
      onSelect: () => emit("edit", mb),
    },
    {
      id: "style",
      label: t("plugin.mailbox.customizeStyle"),
      icon: Palette,
      onSelect: () => emit("edit", mb),
    },
    {
      id: "toggle",
      label: mb.enabled ? t("plugin.mailbox.disableMailbox") : t("plugin.mailbox.enableMailbox"),
      onSelect: () => emit("toggleEnabled", mb),
    },
    {
      id: "delete",
      label: t("plugin.mailbox.deleteMailbox"),
      icon: Trash2,
      tone: "danger",
      onSelect: () => emit("delete", mb),
    },
  ];
}
</script>

<template>
  <aside class="mailbox-pane-left">
    <div class="mailbox-pane-header">
      <RinRow :gap="2" align="center">
        <span class="rin-text" data-size="xs" data-weight="semibold" data-tone="muted">
          {{ t("plugin.mailbox.mailboxesHeading") }}
        </span>
        <span
          v-if="props.mailboxes.length > 0"
          class="rin-text mailbox-sidebar-count"
          data-size="xs"
          data-tone="muted"
        >
          {{ props.mailboxes.length }}
        </span>
      </RinRow>
      <RinRow :gap="1" align="center">
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          class="mailbox-mobile-guide-btn"
          :title="t('plugin.mailbox.setupGuide')"
          :aria-label="t('plugin.mailbox.setupGuide')"
          @click="emit('openGuide')"
        >
          <BookOpen :size="14" />
        </RinButton>
        <RinButton
          type="button"
          size="sm"
          variant="ghost"
          :title="t('plugin.mailbox.newMailbox')"
          :aria-label="t('plugin.mailbox.newMailbox')"
          @click="emit('create')"
        >
          <Plus :size="14" />
        </RinButton>
      </RinRow>
    </div>

    <div class="mailbox-sidebar-list">
      <div
        v-for="mb in props.mailboxes"
        :key="mb.id"
        class="mailbox-account-item"
        :data-active="mb.id === props.selectedMailboxId ? 'true' : undefined"
      >
        <button
          type="button"
          class="mailbox-account-btn"
          :aria-current="mb.id === props.selectedMailboxId ? 'true' : undefined"
          @click="emit('select', mb.id)"
        >
          <span
            v-if="hasAnyCustomIcon"
            class="mailbox-account-icon"
            :data-empty="!mb.icon ? 'true' : undefined"
            :data-color="mb.icon ? mb.color || 'neutral' : undefined"
          >
            <component :is="resolveMailboxIcon(mb.icon)" v-if="resolveMailboxIcon(mb.icon)" :size="14" />
            <span v-else-if="mb.icon === 'letter'" class="mailbox-account-initial">
              {{ getMailboxInitial(mb.address, mb.label) }}
            </span>
            <span v-else class="mailbox-account-placeholder-dot" />
          </span>

          <div class="mailbox-account-main">
            <span class="mailbox-account-addr">{{ mb.address }}</span>
            <span class="mailbox-account-sub">
              {{ mb.label || t("plugin.mailbox.messageCount", { count: mb.totalCount }) }}
            </span>
          </div>

          <RinBadge v-if="!mb.enabled" tone="warning">{{ t("plugin.mailbox.paused") }}</RinBadge>
          <RinBadge v-else-if="mb.unreadCount > 0" tone="accent">{{ mb.unreadCount > 99 ? "99+" : mb.unreadCount }}</RinBadge>
        </button>

        <div class="mailbox-account-more">
          <RinDropdownMenu :items="getMailboxMenuItems(mb)" align="end">
            <template #trigger>
              <RinButton
                type="button"
                size="sm"
                variant="ghost"
                :aria-label="mb.address"
              >
                <MoreVertical :size="14" />
              </RinButton>
            </template>
          </RinDropdownMenu>
        </div>
      </div>
    </div>

    <div class="mailbox-sidebar-footer">
      <button type="button" class="mailbox-routing-trigger" @click="emit('openGuide')">
        <RinRow :gap="2" align="center" style="min-width: 0">
          <span class="mailbox-routing-dot" :data-tone="statusSummary.tone" />
          <span class="mailbox-routing-label">{{ statusSummary.label }}</span>
        </RinRow>
        <BookOpen :size="13" />
      </button>
    </div>
  </aside>
</template>
