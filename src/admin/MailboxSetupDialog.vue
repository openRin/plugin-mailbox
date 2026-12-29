<script setup lang="ts">
import { RinButton, RinCode, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { AlertTriangle, CheckCircle2, Info, RefreshCw, XCircle } from "lucide-vue-next";
import { computed } from "vue";
import type { MailboxRoutingStatusDTO } from "../server/types.ts";
import { formatFullDateTime } from "./format.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  open: boolean;
  routingStatus: MailboxRoutingStatusDTO | null;
  checkingRouting: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  recheck: [];
}>();

const { locale, t } = useMailboxI18n();

const hasMissingMx = computed(() =>
  (props.routingStatus?.domains ?? []).some((d) => d.mxStatus === "missing"),
);
const hasMxError = computed(() =>
  (props.routingStatus?.domains ?? []).some((d) => d.mxStatus === "error"),
);
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('plugin.mailbox.setupTitle')"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="3">
      <div v-if="props.routingStatus" class="mailbox-diag-panel">
        <RinRow justify="between" align="center" :gap="2">
          <span class="rin-text" data-size="xs" data-weight="semibold">{{ t("plugin.mailbox.diagTitle") }}</span>
          <RinButton
            type="button"
            size="sm"
            variant="ghost"
            :disabled="props.checkingRouting"
            @click="emit('recheck')"
          >
            <RefreshCw :size="13" :class="props.checkingRouting ? 'mailbox-spin' : undefined" />
            <span>{{ props.checkingRouting ? t("plugin.mailbox.statusChecking") : t("plugin.mailbox.recheckRouting") }}</span>
          </RinButton>
        </RinRow>

        <div class="mailbox-diag-list">
          <div class="mailbox-diag-item">
            <span class="mailbox-diag-icon" :data-tone="hasMissingMx ? 'danger' : hasMxError ? 'warning' : 'success'">
              <XCircle v-if="hasMissingMx" :size="15" />
              <AlertTriangle v-else-if="hasMxError" :size="15" />
              <CheckCircle2 v-else :size="15" />
            </span>
            <div class="mailbox-diag-body">
              <div class="mailbox-diag-label">{{ t("plugin.mailbox.diagMxCheck") }}</div>
              <div
                v-for="dom in props.routingStatus.domains"
                :key="dom.domain"
                class="mailbox-diag-sub"
              >
                <code>{{ dom.domain }}</code> —
                <template v-if="dom.mxStatus === 'ok'">
                  {{ t("plugin.mailbox.diagMxOk") }} ({{ dom.mxRecords.join(", ") }})
                </template>
                <template v-else-if="dom.mxStatus === 'missing'">
                  {{ t("plugin.mailbox.diagMxMissing") }}
                  <span v-if="dom.mxRecords.length">({{ dom.mxRecords.join(", ") }})</span>
                </template>
                <template v-else>
                  {{ t("plugin.mailbox.diagMxError") }}<span v-if="dom.error"> ({{ dom.error }})</span>
                </template>
              </div>
            </div>
          </div>

          <div class="mailbox-diag-item">
            <span
              class="mailbox-diag-icon"
              :data-tone="
                props.routingStatus.state === 'no_worker_rule'
                  ? 'danger'
                  : props.routingStatus.telemetry.hasReceivedAny
                    ? 'success'
                    : 'warning'
              "
            >
              <XCircle v-if="props.routingStatus.state === 'no_worker_rule'" :size="15" />
              <CheckCircle2 v-else-if="props.routingStatus.telemetry.hasReceivedAny" :size="15" />
              <AlertTriangle v-else :size="15" />
            </span>
            <div class="mailbox-diag-body">
              <div class="mailbox-diag-label">{{ t("plugin.mailbox.diagWorkerCheck") }}</div>
              <div class="mailbox-diag-sub">
                <template v-if="props.routingStatus.telemetry.hasReceivedAny">
                  {{
                    t("plugin.mailbox.diagWorkerConnected", {
                      count: props.routingStatus.telemetry.totalInboundCount,
                    })
                  }}
                </template>
                <template v-else>
                  {{ t("plugin.mailbox.diagWorkerUnverified") }}
                </template>
              </div>
              <div v-if="props.routingStatus.workerTargets.length > 0" class="mailbox-diag-sub">
                {{
                  t("plugin.mailbox.diagWorkerTargets", {
                    targets: props.routingStatus.workerTargets.join(", "),
                  })
                }}
              </div>
              <div
                v-if="
                  props.routingStatus.telemetry.lastInboundAt &&
                  props.routingStatus.telemetry.lastInboundStatus
                "
                class="mailbox-diag-sub"
              >
                <template v-if="props.routingStatus.telemetry.lastInboundStatus !== 'accepted'">
                  {{
                    t("plugin.mailbox.diagLastRejected", {
                      to: props.routingStatus.telemetry.lastInboundTo,
                      status: props.routingStatus.telemetry.lastInboundStatus,
                    })
                  }}
                </template>
                <template v-else>
                  {{
                    t("plugin.mailbox.lastReceivedAt", {
                      time: formatFullDateTime(props.routingStatus.telemetry.lastInboundAt, locale),
                    })
                  }}
                </template>
              </div>
            </div>
          </div>

          <div class="mailbox-diag-item">
            <span
              class="mailbox-diag-icon"
              :data-tone="props.routingStatus.enabledMailboxCount > 0 ? 'success' : 'danger'"
            >
              <CheckCircle2 v-if="props.routingStatus.enabledMailboxCount > 0" :size="15" />
              <XCircle v-else :size="15" />
            </span>
            <div class="mailbox-diag-body">
              <div class="mailbox-diag-label">{{ t("plugin.mailbox.diagMailboxCheck") }}</div>
              <div class="mailbox-diag-sub">
                {{
                  props.routingStatus.enabledMailboxCount > 0
                    ? t("plugin.mailbox.diagMailboxOk", {
                        enabled: props.routingStatus.enabledMailboxCount,
                        total: props.routingStatus.totalMailboxCount,
                      })
                    : t("plugin.mailbox.diagMailboxNone")
                }}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="mailbox-flat-tip">
        <Info :size="15" />
        <span class="rin-text" data-size="xs" data-tone="muted">{{ t("plugin.mailbox.setupTip") }}</span>
      </div>

      <div class="mailbox-setup-steps">
        <div class="mailbox-setup-step">
          <span class="mailbox-setup-num">1</span>
          <span class="rin-text" data-size="sm">{{ t("plugin.mailbox.setupStep1") }}</span>
        </div>
        <div class="mailbox-setup-step">
          <span class="mailbox-setup-num">2</span>
          <RinRow :gap="1" align="center" wrap>
            <span class="rin-text" data-size="sm">{{ t("plugin.mailbox.setupStep2") }}</span>
            <RinCode code="Send to a Worker" variant="chip" />
          </RinRow>
        </div>
        <div class="mailbox-setup-step">
          <span class="mailbox-setup-num">3</span>
          <span class="rin-text" data-size="sm">{{ t("plugin.mailbox.setupStep3") }}</span>
        </div>
      </div>

      <RinRow justify="end">
        <RinButton type="button" size="sm" variant="secondary" @click="emit('update:open', false)">
          {{ t("plugin.mailbox.close") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
