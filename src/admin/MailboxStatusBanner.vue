<script setup lang="ts">
import { RinButton, RinRow } from "@openrin/ui";
import { AlertTriangle, Copy, RefreshCw, ShieldAlert, X } from "lucide-vue-next";
import { computed } from "vue";
import type { MailboxRoutingStatusDTO } from "../server/types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  status: MailboxRoutingStatusDTO | null;
  checking: boolean;
  dismissed: boolean;
  testAddress?: string | null;
}>();

const emit = defineEmits<{
  recheck: [];
  openDiagnostics: [];
  copyAddress: [address: string];
  dismiss: [];
}>();

const { t } = useMailboxI18n();

const visible = computed(() => {
  if (!props.status) return false;
  if (props.status.state === "connected") return false;
  if (
    props.dismissed &&
    (props.status.state === "unverified" || props.status.state === "check_failed")
  ) {
    return false;
  }
  return true;
});

const tone = computed<"danger" | "warning">(() => {
  const s = props.status?.state;
  return s === "mx_missing" || s === "no_worker_rule" ? "danger" : "warning";
});

const domainList = computed(
  () => (props.status?.domains ?? []).map((d) => d.domain).join(", ") || "your domain",
);

const bannerText = computed(() => {
  const s = props.status?.state;
  if (s === "mx_missing") {
    return {
      title: t("plugin.mailbox.bannerMxMissingTitle"),
      desc: t("plugin.mailbox.bannerMxMissingDesc", { domains: domainList.value }),
    };
  }
  if (s === "no_worker_rule") {
    return {
      title: t("plugin.mailbox.bannerNoWorkerRuleTitle"),
      desc: t("plugin.mailbox.bannerNoWorkerRuleDesc", { domains: domainList.value }),
    };
  }
  if (s === "no_enabled_mailbox") {
    return {
      title: t("plugin.mailbox.bannerNoEnabledTitle"),
      desc: t("plugin.mailbox.bannerNoEnabledDesc"),
    };
  }
  if (s === "check_failed") {
    return {
      title: t("plugin.mailbox.bannerCheckFailedTitle"),
      desc: t("plugin.mailbox.bannerCheckFailedDesc"),
    };
  }
  return {
    title: t("plugin.mailbox.bannerUnverifiedTitle"),
    desc: t("plugin.mailbox.bannerUnverifiedDesc"),
  };
});

const canDismiss = computed(
  () => props.status?.state === "unverified" || props.status?.state === "check_failed",
);
</script>

<template>
  <div v-if="visible" class="mailbox-status-banner" :data-tone="tone" role="status">
    <div class="mailbox-status-banner-main">
      <span class="mailbox-status-banner-icon" aria-hidden="true">
        <ShieldAlert v-if="tone === 'danger'" :size="15" />
        <AlertTriangle v-else :size="15" />
      </span>
      <div class="mailbox-status-banner-copy">
        <span class="mailbox-status-banner-title">{{ bannerText.title }}</span>
        <span class="mailbox-status-banner-desc">{{ bannerText.desc }}</span>
      </div>
    </div>

    <RinRow :gap="1" align="center" wrap class="mailbox-status-banner-actions">
      <RinButton type="button" size="sm" variant="secondary" @click="emit('openDiagnostics')">
        {{ t("plugin.mailbox.viewDiagnostics") }}
      </RinButton>
      <RinButton
        v-if="props.testAddress"
        type="button"
        size="sm"
        variant="ghost"
        @click="emit('copyAddress', props.testAddress)"
      >
        <Copy :size="13" />
        <span>{{ t("plugin.mailbox.copyTestAddress") }}</span>
      </RinButton>
      <RinButton
        type="button"
        size="sm"
        variant="ghost"
        :disabled="props.checking"
        @click="emit('recheck')"
      >
        <RefreshCw :size="13" :class="props.checking ? 'mailbox-spin' : undefined" />
        <span>{{ props.checking ? t("plugin.mailbox.statusChecking") : t("plugin.mailbox.recheckRouting") }}</span>
      </RinButton>
      <RinButton
        v-if="canDismiss"
        type="button"
        size="sm"
        variant="ghost"
        :aria-label="t('plugin.mailbox.close')"
        @click="emit('dismiss')"
      >
        <X :size="13" />
      </RinButton>
    </RinRow>
  </div>
</template>
