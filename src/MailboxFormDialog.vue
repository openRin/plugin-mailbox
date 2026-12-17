<script setup lang="ts">
import { RinButton, RinCheckbox, RinColumn, RinDialog, RinInput, RinRow, toast } from "@openrin/ui";
import { computed, ref, watch } from "vue";
import { mailboxApi } from "./api.ts";
import type { MailboxSummaryDTO } from "./types.ts";
import { useMailboxI18n } from "./use-mailbox-i18n.ts";

const props = defineProps<{
  open: boolean;
  editing: MailboxSummaryDTO | null;
  suggestedDomain: string | null;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  saved: [mailbox: MailboxSummaryDTO];
}>();

const { t } = useMailboxI18n();
const address = ref("");
const label = ref("");
const enabled = ref(true);
const saving = ref(false);

const isEdit = computed(() => props.editing !== null);
const dialogTitle = computed(() => (isEdit.value ? t("editMailbox") : t("newMailbox")));
const addressPlaceholder = computed(() =>
  props.suggestedDomain ? `contact@${props.suggestedDomain}` : t("addressPlaceholder"),
);

watch(
  () => [props.open, props.editing] as const,
  ([isOpen, editing]) => {
    if (!isOpen) return;
    address.value = editing?.address ?? "";
    label.value = editing?.label ?? "";
    enabled.value = editing ? editing.enabled : true;
  },
  { immediate: true },
);

function applyDomainSuggestion() {
  if (!props.suggestedDomain || isEdit.value) return;
  const local = address.value.trim().split("@")[0] || "contact";
  address.value = `${local}@${props.suggestedDomain}`;
}

async function submit() {
  if (saving.value || (!isEdit.value && !address.value.trim())) return;
  saving.value = true;
  try {
    const res = isEdit.value
      ? await mailboxApi.updateMailbox(props.editing!.id, {
          label: label.value.trim(),
          enabled: enabled.value,
        })
      : await mailboxApi.createMailbox({
          address: address.value.trim(),
          label: label.value.trim(),
          enabled: enabled.value,
        });
    toast.success(t("saved"));
    emit("saved", res.item);
    emit("update:open", false);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : "Failed");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="dialogTitle"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="submit">
      <RinColumn :gap="3">
        <RinColumn :gap="1">
          <RinInput
            v-model="address"
            type="email"
            :label="t('addressLabel')"
            :placeholder="addressPlaceholder"
            :disabled="isEdit"
          />
          <div class="mailbox-domain-hint">
            <span class="rin-text" data-size="xs" data-tone="muted">{{ t("addressHint") }}</span>
            <RinButton
              v-if="!isEdit && props.suggestedDomain && !address.includes('@')"
              type="button"
              size="sm"
              variant="ghost"
              @click="applyDomainSuggestion"
            >
              @{{ props.suggestedDomain }}
            </RinButton>
          </div>
        </RinColumn>

        <RinInput
          v-model="label"
          :label="t('labelField')"
          :placeholder="t('labelPlaceholder')"
        />

        <RinCheckbox v-model="enabled" :label="t('enabledField')" />

        <RinRow justify="end" :gap="2">
          <RinButton type="button" variant="secondary" @click="emit('update:open', false)">
            {{ t("cancel") }}
          </RinButton>
          <RinButton
            type="submit"
            variant="primary"
            :loading="saving"
            :disabled="saving || (!isEdit && !address.trim())"
          >
            {{ t("save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
