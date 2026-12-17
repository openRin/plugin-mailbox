<script setup lang="ts">
import { RinButton, RinCallout, RinCode, RinColumn, RinDialog, RinRow } from "@openrin/ui";
import { Info } from "lucide-vue-next";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const { t } = useMailboxI18n();
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('setupTitle')"
    @update:open="emit('update:open', $event)"
  >
    <RinColumn :gap="3">
      <RinCallout tone="info" compact :description="t('setupTip')">
        <template #icon>
          <Info :size="15" />
        </template>
      </RinCallout>

      <div class="mailbox-setup-steps">
        <div class="mailbox-setup-step">
          <span class="mailbox-setup-num">1</span>
          <span class="rin-text" data-size="sm">{{ t("setupStep1") }}</span>
        </div>
        <div class="mailbox-setup-step">
          <span class="mailbox-setup-num">2</span>
          <RinRow :gap="1" align="center" wrap>
            <span class="rin-text" data-size="sm">{{ t("setupStep2") }}</span>
            <RinCode code="Send to a Worker" variant="chip" />
          </RinRow>
        </div>
        <div class="mailbox-setup-step">
          <span class="mailbox-setup-num">3</span>
          <span class="rin-text" data-size="sm">{{ t("setupStep3") }}</span>
        </div>
      </div>

      <RinRow justify="end">
        <RinButton type="button" size="sm" variant="secondary" @click="emit('update:open', false)">
          {{ t("close") }}
        </RinButton>
      </RinRow>
    </RinColumn>
  </RinDialog>
</template>
